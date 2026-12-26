"""Run with uv run python companion.py --help."""

import argparse
import json
import os
import secrets
import sqlite3
import threading
import time
from contextlib import closing
from dataclasses import asdict
from pathlib import Path

import uvicorn
from fastapi import Depends, FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from watchdog.events import FileSystemEventHandler
from watchdog.observers import Observer

from adapters import ADAPTERS, VERSION, Rules, fingerprint, generate

DEFAULT_RULES = Rules()
SCHEMA = """
CREATE TABLE IF NOT EXISTS revision(
 revision INTEGER PRIMARY KEY, source TEXT NOT NULL, fingerprint TEXT NOT NULL,
 batch TEXT NOT NULL, warnings TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS by_source ON revision(source,revision DESC);
PRAGMA user_version=1;
"""


class Library:
    def __init__(
        self, source: Path, state: Path, rules=DEFAULT_RULES, exclude=(), subject=None
    ):
        self.source = source.resolve(strict=True)
        self.state = state.resolve()
        self.single = self.source.is_file()
        if self.single and self.source.suffix.lower() not in ADAPTERS:
            raise ValueError("Choose Markdown, PDF, CSV, TSV or plain text.")
        if self.state.is_relative_to(self.source):
            raise ValueError("Choose a separate state directory outside your notes.")
        self.state.mkdir(exist_ok=True, parents=True)
        self.db = self.state / "library.sqlite"
        self.rules = rules
        self.exclude = set(exclude) | {
            ".git",
            ".obsidian",
            ".trash",
            "node_modules",
            ".venv",
        }
        self.subject = subject
        self.namespace = fingerprint(os.fsencode(self.source))[:12]
        self.lock = threading.Lock()
        with closing(sqlite3.connect(self.db)) as conn:
            if conn.execute("PRAGMA user_version").fetchone()[0] > 1:
                raise ValueError("This library requires a newer companion.")
            conn.executescript(SCHEMA)

    def files(self):
        if self.single:
            if self.source.is_file() and not self.source.is_symlink():
                yield self.source
            return
        if (
            not self.source.is_dir()
            or self.source.is_symlink()
            or self.source.is_junction()
        ):
            raise ValueError(
                "The selected directory is unavailable. Re-select the source."
            )

        def fail(exc):
            # Never treat a failed directory listing as a mass deletion.
            raise exc

        for root, dirs, files in self.source.walk(on_error=fail):
            dirs[:] = [
                d
                for d in dirs
                if d not in self.exclude
                and not (root / d).is_symlink()
                and not (root / d).is_junction()
            ]
            for name in files:
                p = root / name
                if (
                    p.suffix.lower() in ADAPTERS
                    and not p.is_symlink()
                    and p.is_file()
                    and p.resolve().is_relative_to(self.source)
                ):
                    yield p

    def scan(self):
        report = {
            "updated": [],
            "unchanged": 0,
            "warnings": {},
            "errors": {},
            "missing": [],
        }
        with self.lock, closing(sqlite3.connect(self.db)) as conn, conn:
            previous = {
                s: (h, subject, w)
                for s, h, subject, w in conn.execute(
                    "SELECT source,fingerprint,json_extract(batch,'$.subject'),warnings FROM revision WHERE revision IN (SELECT MAX(revision) FROM revision WHERE source LIKE ? GROUP BY source)",
                    (self.namespace + "/%",),
                )
            }
            for path in self.files():
                rel = (
                    path.name
                    if self.single
                    else path.relative_to(self.source).as_posix()
                )
                source = f"{self.namespace}/{rel}"
                old = previous.pop(source, None)
                try:
                    subject = self.subject or (
                        path.stem
                        if self.single or path.parent == self.source
                        else path.parent.name
                    )
                    raw = path.read_bytes()
                    digest = fingerprint(
                        json.dumps(
                            [VERSION, asdict(self.rules), subject], sort_keys=True
                        ).encode()
                        + raw
                    )
                    if old and digest == old[0]:
                        report["unchanged"] += 1
                        warnings = json.loads(old[2])
                    else:
                        doc = ADAPTERS[path.suffix.lower()](raw, self.rules)
                        cards = list(generate(doc, self.rules))
                        warnings = doc.warnings
                        if not cards:
                            warnings.append(
                                "No supported facts found. Check formatting or OCR."
                            )
                        payload = {
                            "version": 1,
                            "source": source,
                            "subject": subject,
                            "cards": cards,
                        }
                        conn.execute(
                            "INSERT INTO revision(source,fingerprint,batch,warnings,created) VALUES(?,?,?,?,?)",
                            (
                                source,
                                digest,
                                json.dumps(payload, ensure_ascii=False),
                                json.dumps(warnings),
                                int(time.time()),
                            ),
                        )
                        report["updated"].append(source)
                    if warnings:
                        report["warnings"][source] = warnings
                except Exception as exc:  # noqa: BLE001 - isolate a malformed source from the rest of the vault
                    report["errors"][source] = f"{type(exc).__name__}: {exc}"
            for source, old in previous.items():
                if old[0] != "missing":
                    payload = {
                        "version": 1,
                        "source": source,
                        "subject": old[1],
                        "cards": [],
                    }
                    conn.execute(
                        "INSERT INTO revision(source,fingerprint,batch,warnings,created) VALUES(?,?,?,?,?)",
                        (
                            source,
                            "missing",
                            json.dumps(payload),
                            "[]",
                            int(time.time()),
                        ),
                    )
                    report["missing"].append(source)
        return report

    def changes(self, after=0):
        with closing(sqlite3.connect(self.db)) as conn:
            return [
                {
                    "revision": r,
                    "missing": h == "missing",
                    "batch": json.loads(b),
                    "warnings": json.loads(w),
                }
                for r, h, b, w in conn.execute(
                    "SELECT revision,fingerprint,batch,warnings FROM revision WHERE revision>? AND revision IN (SELECT MAX(revision) FROM revision WHERE source LIKE ? GROUP BY source) ORDER BY revision",
                    (after, self.namespace + "/%"),
                )
            ]

    def export(self):
        folder = self.state / "exports" / self.namespace
        folder.mkdir(exist_ok=True, parents=True)
        for change in self.changes():
            batch = change["batch"]
            name = (
                Path(batch["source"]).stem[:80]
                + "-"
                + fingerprint(batch["source"].encode())[:12]
                + ".json"
            )
            target = folder / name
            if not batch["cards"]:
                target.unlink(missing_ok=True)
                continue
            content = json.dumps(batch, ensure_ascii=False, indent=2)
            if not target.exists() or target.read_text(encoding="utf-8") != content:
                tmp = target.with_suffix(".tmp")
                tmp.write_text(content, encoding="utf-8")
                tmp.replace(target)
        return folder


def api(library, token):
    if len(token) < 32 or not token.isascii():
        raise ValueError(
            "Set REFLEX_TOKEN to a random ASCII token of at least 32 characters."
        )

    bearer = Depends(HTTPBearer())

    def auth(credentials: HTTPAuthorizationCredentials = bearer):
        if not secrets.compare_digest(credentials.credentials.encode(), token.encode()):
            raise HTTPException(401, "Invalid token")

    app = FastAPI(
        docs_url=None, redoc_url=None, openapi_url=None, dependencies=[Depends(auth)]
    )

    @app.get("/v1/changes")
    def changes(after: int = 0):
        return library.changes(after)

    @app.post("/v1/rescan")
    def rescan():
        return library.scan()

    return app


class Handler(FileSystemEventHandler):
    def __init__(self, library):
        self.library = library
        self.dirty = threading.Event()

    def on_any_event(self, event):
        if event.event_type not in {"created", "deleted", "modified", "moved"}:
            return
        if self.library.single and str(self.library.source) not in (
            event.src_path,
            event.dest_path,
        ):
            return
        self.dirty.set()


def run_scan(library):
    try:
        report = library.scan()
    except (ValueError, OSError, sqlite3.Error) as exc:
        print(f"Scan interrupted. Last saved revision preserved. {exc}", flush=True)
        return 1
    print(json.dumps(report, indent=2), flush=True)
    print(f"Portable files: {library.export()}", flush=True)
    return int(bool(report["errors"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["scan", "watch", "serve"])
    parser.add_argument("source", type=Path)
    parser.add_argument("--state", type=Path, default=Path.home() / ".reflex")
    parser.add_argument("--exclude", action="append", default=[])
    parser.add_argument("--subject")
    parser.add_argument("--reverse", action="store_true")
    parser.add_argument("--ocr", action="store_true")
    parser.add_argument("--ignore", default="#ignore")
    parser.add_argument("--delimiter", default="::")
    parser.add_argument("--no-bold", action="store_true")
    parser.add_argument("--no-highlight", action="store_true")
    parser.add_argument("--cert")
    parser.add_argument("--key")
    args = parser.parse_args()
    rules = Rules(
        args.delimiter,
        args.ignore,
        args.reverse,
        args.ocr,
        not args.no_bold,
        not args.no_highlight,
    )
    lib = Library(args.source, args.state, rules, args.exclude, args.subject)
    if args.mode == "scan":
        return run_scan(lib)
    if args.mode == "serve":
        if not args.cert or not args.key:
            parser.error("TLS requires --cert and --key")
        app = api(lib, os.environ.get("REFLEX_TOKEN", ""))
        run_scan(lib)
        uvicorn.run(
            app,
            host="127.0.0.1",
            port=8765,
            ssl_certfile=args.cert,
            ssl_keyfile=args.key,
            access_log=False,
        )
        return
    if lib.single:
        parser.error("Select a folder for watch mode.")
    observer = Observer()
    handler = Handler(lib)
    observer.schedule(handler, str(lib.source), recursive=True)
    observer.start()
    try:
        run_scan(lib)
        while True:
            handler.dirty.wait()
            while handler.dirty.is_set():
                handler.dirty.clear()
                time.sleep(0.5)
            run_scan(lib)
    except KeyboardInterrupt:
        pass
    finally:
        observer.stop()
        observer.join()


if __name__ == "__main__":
    raise SystemExit(main())
