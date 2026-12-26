"""Optional HTTPS LAN sync server. Run with uv run python pair.py --help."""

from __future__ import annotations

import argparse
import base64
import hashlib
import ipaddress
import json
import math
import os
import re
import secrets
import sqlite3
import ssl
import sys
import threading
import time
from collections.abc import Awaitable, Callable, Sequence
from contextlib import closing
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import FastAPI, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator

from adapters import Rules
from companion import Library, run_scan

SCHEMA_VERSION = 1
SYNC_DB_NAME = "sync.sqlite"
TOKEN_ENV = "REFLEX_PAIR_TOKEN"
MIN_TOKEN_LENGTH = 32
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8766
DEFAULT_PAGE_LIMIT = 50
MAX_PAGE_LIMIT = 200
DEFAULT_MAX_PAGE_BYTES = 2 * 1024 * 1024
MAX_REVIEWS_PER_REQUEST = 500
MAX_REQUEST_BYTES = 1 * 1024 * 1024
MAX_SAFE_JS_INT = (1 << 53) - 1
MAX_SQLITE_INT = (1 << 63) - 1
_SQLITE_IN_CHUNK = 200
_PEM_CERT_RE = re.compile(
    rb"-----BEGIN CERTIFICATE-----\s+([A-Za-z0-9+/=\s]+?)\s+-----END CERTIFICATE-----"
)

SCHEMA = f"""
CREATE TABLE IF NOT EXISTS review_event (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    reviewed_at NUMERIC NOT NULL,
    good INTEGER NOT NULL CHECK (good IN (0, 1)),
    ms NUMERIC NOT NULL,
    subject TEXT NOT NULL,
    source TEXT NOT NULL,
    payload TEXT NOT NULL,
    received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS review_event_card ON review_event(card_id, reviewed_at);
PRAGMA user_version={SCHEMA_VERSION};
"""


class ReviewConflictError(Exception):
    """Raised when one or more review event IDs conflict with existing payloads."""

    def __init__(self, ids: list[str]):
        super().__init__(f"Conflicting review event id(s): {', '.join(ids)}")
        self.ids = ids


def generate_token() -> str:
    """Generate a CSPRNG URL-safe ASCII bearer token (256 bits of entropy)."""
    return secrets.token_urlsafe(32)


def validate_token(token: str) -> str:
    """Validate that a bearer token is printable non-whitespace ASCII >= 32 chars."""
    if (
        not isinstance(token, str)
        or len(token) < MIN_TOKEN_LENGTH
        or not all(33 <= ord(ch) <= 126 for ch in token)
    ):
        raise ValueError(
            f"Bearer token must be at least {MIN_TOKEN_LENGTH} printable ASCII characters without spaces."
        )
    return token


def load_or_create_token(
    *,
    env_var: str = TOKEN_ENV,
    token_file: Path | None = None,
    source: Path | None = None,
) -> tuple[str, bool]:
    """Load a token from env or file, or generate a fresh one.

    Returns (token, generated). Never allows token_file inside the scan source.
    """
    env_value = os.environ.get(env_var)
    if env_value is not None and token_file is not None:
        raise ValueError(f"Use either {env_var} or --token-file, not both.")
    if token_file is not None:
        resolved = token_file.resolve()
        if source is not None and resolved.is_relative_to(source.resolve()):
            raise ValueError("Choose a token file outside the scan directory.")
        if resolved.exists():
            if not resolved.is_file():
                raise ValueError("Token path must be a regular file.")
            return validate_token(resolved.read_text(encoding="utf-8").strip()), False
        resolved.parent.mkdir(parents=True, exist_ok=True)
        token = generate_token()
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
        fd = os.open(resolved, flags, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(token + "\n")
        except Exception:
            resolved.unlink(missing_ok=True)
            raise
        try:
            os.chmod(resolved, 0o600)
        except OSError:
            pass
        return token, True
    if env_value is not None:
        return validate_token(env_value), False
    return generate_token(), True


def compute_cert_fingerprint(cert_pem: bytes) -> str:
    """Compute the colon-separated uppercase SHA-256 fingerprint of the leaf PEM cert."""
    match = _PEM_CERT_RE.search(cert_pem)
    if not match:
        raise ValueError("Certificate file does not contain a PEM certificate block.")
    der = base64.b64decode(b"".join(match.group(1).split()), validate=True)
    digest = hashlib.sha256(der).hexdigest().upper()
    return ":".join(digest[i : i + 2] for i in range(0, len(digest), 2))


def validate_tls_files(cert: Path, key: Path) -> str:
    """Validate TLS certificate and key files and return the leaf SHA-256 fingerprint."""
    if not cert.is_file():
        raise ValueError(f"TLS certificate file not found: {cert}")
    if not key.is_file():
        raise ValueError(f"TLS private key file not found: {key}")
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    try:
        ctx.load_cert_chain(certfile=str(cert), keyfile=str(key))
    except (ssl.SSLError, OSError) as exc:
        raise ValueError(f"Invalid TLS certificate or key: {exc}") from exc
    return compute_cert_fingerprint(cert.read_bytes())


def _normalize_number(value: float) -> int | float:
    return int(value) if isinstance(value, float) and value.is_integer() else value


def _reject_null_bytes(value: str) -> str:
    if "\x00" in value:
        raise ValueError("Null bytes are not allowed.")
    return value


class ReviewPayload(BaseModel):
    """Strict mirror of Review in apps/mobile/src/types.ts."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=200)
    cardId: str = Field(min_length=1, max_length=512)
    at: int | float
    good: StrictBool
    ms: int | float
    subject: str = Field(max_length=200)
    source: str = Field(max_length=1024)

    @field_validator("id", "cardId")
    @classmethod
    def _non_blank_id(cls, value: str) -> str:
        _reject_null_bytes(value)
        if not value.strip():
            raise ValueError("Identifier must not be blank.")
        return value

    @field_validator("subject", "source")
    @classmethod
    def _safe_text(cls, value: str) -> str:
        return _reject_null_bytes(value)

    @field_validator("at", "ms", mode="before")
    @classmethod
    def _finite_non_negative_number(cls, value: Any) -> int | float:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError("Expected a finite non-negative number.")  # noqa: TRY004
        if not math.isfinite(value) or value < 0 or value > MAX_SAFE_JS_INT:
            raise ValueError("Number must be finite and within safe range.")
        return _normalize_number(value)


class SyncRequest(BaseModel):
    """Strict request body for POST /v1/sync."""

    model_config = ConfigDict(extra="forbid")

    cursor: int = Field(ge=0, le=MAX_SQLITE_INT)
    reviews: list[ReviewPayload] = Field(max_length=MAX_REVIEWS_PER_REQUEST)

    @field_validator("cursor", mode="before")
    @classmethod
    def _strict_cursor_int(cls, value: Any) -> int:
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError("Cursor must be a non-negative integer.")  # noqa: TRY004
        return value


def _canonical_review(review: ReviewPayload) -> tuple[dict[str, Any], str]:
    data = {
        "id": review.id,
        "cardId": review.cardId,
        "at": _normalize_number(review.at),
        "good": review.good,
        "ms": _normalize_number(review.ms),
        "subject": review.subject,
        "source": review.source,
    }
    encoded = json.dumps(
        data, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    )
    return data, encoded


class SyncStore:
    """SQLite idempotent receipt store for mobile review events.

    Deliberately keeps only immutable review event receipts and never computes
    schedules or mutates Library card revisions.
    """

    def __init__(self, state_dir: Path):
        self.state_dir = state_dir.resolve()
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.db = self.state_dir / SYNC_DB_NAME
        self._lock = threading.Lock()
        with closing(sqlite3.connect(self.db, timeout=10.0)) as conn:
            version = conn.execute("PRAGMA user_version").fetchone()[0]
            if version > SCHEMA_VERSION:
                raise ValueError("This sync store requires a newer companion.")
            conn.executescript(SCHEMA)

    def record_reviews(self, reviews: Sequence[ReviewPayload]) -> list[str]:
        """Atomically record reviews idempotently.

        Raises ReviewConflictError without writing anything if any id appears
        with a conflicting payload (either within this request or against an
        already-stored event).
        """
        if not reviews:
            return []

        deduped: dict[str, tuple[dict[str, Any], str]] = {}
        order: list[str] = []
        intra_conflicts: set[str] = set()
        for review in reviews:
            data, encoded = _canonical_review(review)
            existing = deduped.get(review.id)
            if existing is None:
                deduped[review.id] = (data, encoded)
                order.append(review.id)
            elif existing[1] != encoded:
                intra_conflicts.add(review.id)

        if intra_conflicts:
            raise ReviewConflictError(sorted(intra_conflicts))

        now = int(time.time())
        with (
            self._lock,
            closing(
                sqlite3.connect(self.db, timeout=10.0, isolation_level=None)
            ) as conn,
        ):
            conn.execute("BEGIN IMMEDIATE")
            try:
                stored: dict[str, str] = {}
                for start in range(0, len(order), _SQLITE_IN_CHUNK):
                    chunk = order[start : start + _SQLITE_IN_CHUNK]
                    placeholders = ",".join("?" for _ in chunk)
                    rows = conn.execute(
                        f"SELECT id, payload FROM review_event WHERE id IN ({placeholders})",
                        chunk,
                    )
                    for event_id, payload in rows:
                        stored[event_id] = payload

                conflicts = sorted(
                    event_id
                    for event_id in order
                    if event_id in stored and stored[event_id] != deduped[event_id][1]
                )
                if conflicts:
                    conn.execute("ROLLBACK")
                    raise ReviewConflictError(conflicts)

                to_insert = []
                for event_id in order:
                    if event_id not in stored:
                        data, encoded = deduped[event_id]
                        to_insert.append(
                            (
                                data["id"],
                                data["cardId"],
                                data["at"],
                                int(data["good"]),
                                data["ms"],
                                data["subject"],
                                data["source"],
                                encoded,
                                now,
                            )
                        )
                if to_insert:
                    conn.executemany(
                        """
                        INSERT INTO review_event(
                            id, card_id, reviewed_at, good, ms, subject, source, payload, received_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        to_insert,
                    )
                conn.execute("COMMIT")
            except Exception:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise

        return order


def paginate_changes(
    changes: Sequence[dict[str, Any]],
    after: int,
    page_limit: int,
    max_page_bytes: int,
) -> tuple[int, list[dict[str, Any]], list[str], bool]:
    """Select a bounded page of Library changes without regressing the cursor."""
    page: list[dict[str, Any]] = []
    batches: list[dict[str, Any]] = []
    removed: list[str] = []
    total_bytes = 0

    for change in changes:
        if len(page) >= page_limit:
            break
        item: Any = change["batch"]["source"] if change["missing"] else change["batch"]
        item_bytes = len(
            json.dumps(item, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        )
        if page and total_bytes + item_bytes > max_page_bytes:
            break
        page.append(change)
        total_bytes += item_bytes
        if change["missing"]:
            removed.append(item)
        else:
            batches.append(item)

    next_cursor = int(page[-1]["revision"]) if page else after
    has_more = len(changes) > len(page)
    return next_cursor, batches, removed, has_more


def _parse_bearer_token(headers: Sequence[tuple[bytes, bytes]]) -> str | None:
    auth_values = [v for k, v in headers if k.lower() == b"authorization"]
    if len(auth_values) != 1:
        return None
    try:
        header = auth_values[0].decode("ascii")
    except UnicodeDecodeError:
        return None
    parts = header.split(" ")
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1]:
        return None
    return parts[1]


class _SecurityMiddleware:
    """ASGI gate requiring bearer auth on every path and bounding request bodies."""

    def __init__(self, app: Any, token: str, max_request_bytes: int):
        self.app = app
        self._token_bytes = token.encode("ascii")
        self.max_request_bytes = max_request_bytes

    async def _send_json(
        self,
        send: Callable[[dict[str, Any]], Awaitable[None]],
        status: int,
        payload: dict[str, Any],
        extra_headers: Sequence[tuple[bytes, bytes]] = (),
    ) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        headers = [
            (b"content-type", b"application/json"),
            (b"content-length", str(len(body)).encode("ascii")),
            (b"cache-control", b"no-store"),
            (b"x-content-type-options", b"nosniff"),
            *extra_headers,
        ]
        await send(
            {"type": "http.response.start", "status": status, "headers": headers}
        )
        await send({"type": "http.response.body", "body": body})

    async def __call__(
        self,
        scope: dict[str, Any],
        receive: Callable[[], Awaitable[dict[str, Any]]],
        send: Callable[[dict[str, Any]], Awaitable[None]],
    ) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers: list[tuple[bytes, bytes]] = scope.get("headers", [])
        presented = _parse_bearer_token(headers)
        if presented is None or not secrets.compare_digest(
            presented.encode("ascii"), self._token_bytes
        ):
            await self._send_json(
                send,
                401,
                {"detail": "Invalid or missing bearer token."},
                extra_headers=[(b"www-authenticate", b"Bearer")],
            )
            return

        content_lengths = [v for k, v in headers if k.lower() == b"content-length"]
        if len(content_lengths) > 1:
            await self._send_json(
                send, 400, {"detail": "Invalid Content-Length header."}
            )
            return
        if content_lengths:
            try:
                declared = int(content_lengths[0].decode("ascii"))
            except (UnicodeDecodeError, ValueError):
                await self._send_json(
                    send, 400, {"detail": "Invalid Content-Length header."}
                )
                return
            if declared < 0:
                await self._send_json(
                    send, 400, {"detail": "Invalid Content-Length header."}
                )
                return
            if declared > self.max_request_bytes:
                await self._send_json(send, 413, {"detail": "Request body too large."})
                return

        app_receive = receive
        if scope.get("method") in {"POST", "PUT", "PATCH"}:
            buf = bytearray()
            while True:
                message = await receive()
                if message["type"] == "http.disconnect":
                    return
                chunk = message.get("body", b"")
                if len(buf) + len(chunk) > self.max_request_bytes:
                    await self._send_json(
                        send, 413, {"detail": "Request body too large."}
                    )
                    return
                buf.extend(chunk)
                if not message.get("more_body", False):
                    break

            replayed = False

            async def replay_receive() -> dict[str, Any]:
                nonlocal replayed
                if not replayed:
                    replayed = True
                    return {
                        "type": "http.request",
                        "body": bytes(buf),
                        "more_body": False,
                    }
                return await receive()

            app_receive = replay_receive

        async def send_with_headers(message: dict[str, Any]) -> None:
            if message["type"] == "http.response.start":
                raw_headers = list(message.get("headers", []))
                present = {k.lower() for k, _ in raw_headers}
                if b"cache-control" not in present:
                    raw_headers.append((b"cache-control", b"no-store"))
                if b"x-content-type-options" not in present:
                    raw_headers.append((b"x-content-type-options", b"nosniff"))
                message = {**message, "headers": raw_headers}
            await send(message)

        await self.app(scope, app_receive, send_with_headers)


def create_pair_app(
    library: Library,
    token: str,
    *,
    page_limit: int = DEFAULT_PAGE_LIMIT,
    max_page_bytes: int = DEFAULT_MAX_PAGE_BYTES,
    max_request_bytes: int = MAX_REQUEST_BYTES,
) -> FastAPI:
    """Create the authenticated LAN sync FastAPI app using Library.changes()."""
    validated_token = validate_token(token)
    if not (1 <= page_limit <= MAX_PAGE_LIMIT):
        raise ValueError(f"page_limit must be between 1 and {MAX_PAGE_LIMIT}.")
    if max_page_bytes < 1:
        raise ValueError("max_page_bytes must be positive.")
    if max_request_bytes < 1:
        raise ValueError("max_request_bytes must be positive.")

    store = SyncStore(library.state)
    app = FastAPI(
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        debug=False,
    )
    app.add_middleware(
        _SecurityMiddleware,
        token=validated_token,
        max_request_bytes=max_request_bytes,
    )

    @app.post("/v1/sync")
    def sync(
        body: SyncRequest,
        response: Response,
        limit: int | None = Query(default=None, ge=1, le=MAX_PAGE_LIMIT),
    ) -> dict[str, Any]:
        try:
            accepted = store.record_reviews(body.reviews)
        except ReviewConflictError as exc:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "review_conflict",
                    "message": "Review event id conflicts with an existing record.",
                    "ids": exc.ids,
                },
            ) from None

        effective_limit = page_limit if limit is None else min(limit, page_limit)
        changes = library.changes(body.cursor)
        next_cursor, batches, removed, has_more = paginate_changes(
            changes, body.cursor, effective_limit, max_page_bytes
        )
        response.headers["X-Sync-Has-More"] = "true" if has_more else "false"
        return {
            "cursor": next_cursor,
            "batches": batches,
            "accepted": accepted,
            "removed": removed,
        }

    return app


def _is_loopback_host(host: str) -> bool:
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "source", type=Path, help="Explicit notes directory to scan and serve."
    )
    parser.add_argument(
        "--cert", type=Path, required=True, help="TLS certificate PEM file."
    )
    parser.add_argument(
        "--key", type=Path, required=True, help="TLS private key PEM file."
    )
    parser.add_argument("--state", type=Path, default=Path.home() / ".reflex")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--page-limit", type=int, default=DEFAULT_PAGE_LIMIT)
    parser.add_argument(
        "--token-file",
        type=Path,
        default=None,
        help="Optional file outside the scan directory to load or persist the bearer token.",
    )
    parser.add_argument("--exclude", action="append", default=[])
    parser.add_argument("--subject")
    parser.add_argument("--reverse", action="store_true")
    parser.add_argument("--ocr", action="store_true")
    parser.add_argument("--ignore", default="#ignore")
    parser.add_argument("--delimiter", default="::")
    parser.add_argument("--no-bold", action="store_true")
    parser.add_argument("--no-highlight", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not (1 <= args.port <= 65535):
        parser.error("--port must be between 1 and 65535")
    if not (1 <= args.page_limit <= MAX_PAGE_LIMIT):
        parser.error(f"--page-limit must be between 1 and {MAX_PAGE_LIMIT}")
    if not args.source.is_dir():
        parser.error("source must be an existing directory")

    try:
        fingerprint_hex = validate_tls_files(args.cert, args.key)
        rules = Rules(
            args.delimiter,
            args.ignore,
            args.reverse,
            args.ocr,
            not args.no_bold,
            not args.no_highlight,
        )
        lib = Library(args.source, args.state, rules, args.exclude, args.subject)
        token, generated = load_or_create_token(
            token_file=args.token_file, source=lib.source
        )
        app = create_pair_app(lib, token, page_limit=args.page_limit)
    except ValueError as exc:
        parser.error(str(exc))

    run_scan(lib)
    print(f"LAN sync URL: https://{args.host}:{args.port}/v1/sync", flush=True)
    print(f"TLS cert SHA-256: {fingerprint_hex}", flush=True)
    if generated:
        print(f"Bearer token (pair manually, shown once): {token}", flush=True)
    elif args.token_file is not None:
        print(f"Bearer token loaded from {args.token_file.resolve()}", flush=True)
    else:
        print(f"Bearer token loaded from {TOKEN_ENV}", flush=True)
    if not _is_loopback_host(args.host):
        print(
            "WARNING: Listening on a non-loopback address. Use only on a trusted private LAN.",
            file=sys.stderr,
            flush=True,
        )

    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        ssl_certfile=str(args.cert),
        ssl_keyfile=str(args.key),
        ssl_version=ssl.PROTOCOL_TLS_SERVER,
        access_log=False,
        proxy_headers=False,
        server_header=False,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
