import base64
import hashlib
import json
import sqlite3
import ssl
from contextlib import closing

import pytest
import uvicorn
from fastapi.testclient import TestClient

from companion import Library
from pair import (
    DEFAULT_PORT,
    MAX_PAGE_LIMIT,
    MAX_REQUEST_BYTES,
    SYNC_DB_NAME,
    TOKEN_ENV,
    compute_cert_fingerprint,
    create_pair_app,
    generate_token,
    load_or_create_token,
    main,
    validate_tls_files,
    validate_token,
)


def _review(
    event_id="rev-1",
    *,
    card_id="card-1",
    at=1_700_000_000_000,
    good=True,
    ms=2400,
    subject="Geology",
    source="ns/notes.md",
):
    return {
        "id": event_id,
        "cardId": card_id,
        "at": at,
        "good": good,
        "ms": ms,
        "subject": subject,
        "source": source,
    }


def _auth_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def vault(tmp_path):
    root = tmp_path / "notes"
    root.mkdir()
    return Library(root, tmp_path / "state")


@pytest.fixture
def token():
    return generate_token()


def test_token_generation_and_validation(tmp_path):
    tok = generate_token()
    assert len(tok) >= 32
    assert validate_token(tok) == tok
    for bad in ("", "short", "a" * 31, "a" * 32 + " ", "a" * 32 + "\n", "é" * 40):
        with pytest.raises(ValueError):
            validate_token(bad)

    source = tmp_path / "notes"
    source.mkdir()
    with pytest.raises(ValueError, match="outside the scan directory"):
        load_or_create_token(token_file=source / "tok.txt", source=source)

    tok_file = tmp_path / "state" / "pair.token"
    created, was_generated = load_or_create_token(token_file=tok_file, source=source)
    assert was_generated
    reloaded, was_generated_again = load_or_create_token(
        token_file=tok_file, source=source
    )
    assert not was_generated_again
    assert reloaded == created


def test_token_env_and_conflict(tmp_path, monkeypatch):
    env_tok = generate_token()
    monkeypatch.setenv(TOKEN_ENV, env_tok)
    loaded, generated = load_or_create_token()
    assert loaded == env_tok
    assert not generated
    with pytest.raises(ValueError, match="either"):
        load_or_create_token(token_file=tmp_path / "tok.txt")


def test_no_unauthenticated_routes_or_docs(vault, token):
    client = TestClient(create_pair_app(vault, token))
    for method, path in (
        ("POST", "/v1/sync"),
        ("GET", "/v1/sync"),
        ("GET", "/docs"),
        ("GET", "/redoc"),
        ("GET", "/openapi.json"),
        ("GET", "/"),
        ("GET", "/health"),
    ):
        resp = client.request(method, path)
        assert resp.status_code == 401
        assert resp.headers.get("www-authenticate") == "Bearer"
        assert resp.headers.get("cache-control") == "no-store"
        assert resp.headers.get("x-content-type-options") == "nosniff"

    # Bad tokens, wrong scheme, and extra whitespace are rejected.
    for bad_header in (
        f"Bearer {generate_token()}",
        f"Basic {token}",
        f"Bearer  {token}",
        f"Bearer {token} extra",
        token,
    ):
        resp = client.post(
            "/v1/sync",
            headers={"Authorization": bad_header},
            json={"cursor": 0, "reviews": []},
        )
        assert resp.status_code == 401

    # Docs do not exist even when authenticated.
    auth = _auth_headers(token)
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path, headers=auth).status_code == 404
    assert client.get("/v1/sync", headers=auth).status_code == 405


def test_sync_rejects_client_paths_and_invalid_payloads(vault, token):
    client = TestClient(create_pair_app(vault, token))
    auth = _auth_headers(token)

    # Reject extra path-like fields at top level and inside reviews.
    assert (
        client.post(
            "/v1/sync",
            headers=auth,
            json={"cursor": 0, "reviews": [], "path": "C:/Windows"},
        ).status_code
        == 422
    )
    bad_rev = _review()
    bad_rev["filePath"] = "/etc/passwd"
    assert (
        client.post(
            "/v1/sync",
            headers=auth,
            json={"cursor": 0, "reviews": [bad_rev]},
        ).status_code
        == 422
    )

    # Reject negative/boolean/float cursor and invalid review types.
    for bad_cursor in (-1, True, 1.5, "0"):
        assert (
            client.post(
                "/v1/sync",
                headers=auth,
                json={"cursor": bad_cursor, "reviews": []},
            ).status_code
            == 422
        )
    for bad_patch in (
        {"good": 1},
        {"ms": True},
        {"at": -5},
        {"id": "   "},
        {"cardId": "a\x00b"},
    ):
        rev = _review()
        rev.update(bad_patch)
        assert (
            client.post(
                "/v1/sync",
                headers=auth,
                json={"cursor": 0, "reviews": [rev]},
            ).status_code
            == 422
        )

    # Missing required fields.
    assert (
        client.post("/v1/sync", headers=auth, json={"reviews": []}).status_code == 422
    )


def test_request_body_size_limit(vault, token):
    client = TestClient(create_pair_app(vault, token, max_request_bytes=128))
    auth = _auth_headers(token)
    oversized = json.dumps({"cursor": 0, "reviews": [_review(card_id="x" * 200)]})
    assert len(oversized) > 128
    resp = client.post(
        "/v1/sync",
        headers={**auth, "Content-Type": "application/json"},
        content=oversized,
    )
    assert resp.status_code == 413

    # Unauthenticated oversized request gets 401 before buffering body.
    resp_unauth = client.post(
        "/v1/sync",
        headers={"Content-Type": "application/json"},
        content="x" * (MAX_REQUEST_BYTES + 10),
    )
    assert resp_unauth.status_code == 401


def test_sync_pagination_and_removed_source_names(vault, token):
    for i in range(5):
        (vault.source / f"topic_{i}.md").write_text(f"Term {i}: Definition {i}\n")
    vault.scan()

    # Delete topic_1.md so its latest revision is marked missing.
    (vault.source / "topic_1.md").unlink()
    vault.scan()

    client = TestClient(create_pair_app(vault, token, page_limit=2))
    auth = _auth_headers(token)

    seen_batches = []
    seen_removed = []
    cursor = 0
    pages = 0
    while True:
        resp = client.post(
            "/v1/sync",
            headers=auth,
            json={"cursor": cursor, "reviews": []},
        )
        assert resp.status_code == 200
        data = resp.json()
        assert set(data.keys()) == {"cursor", "batches", "accepted", "removed"}
        assert data["accepted"] == []
        seen_batches.extend(data["batches"])
        seen_removed.extend(data["removed"])
        pages += 1
        assert data["cursor"] >= cursor
        cursor = data["cursor"]
        if resp.headers.get("x-sync-has-more") == "false":
            break
        assert pages < 10

    assert pages == 3
    assert len(seen_batches) == 4
    assert all(b["version"] == 1 and b["cards"] for b in seen_batches)
    assert seen_removed == [f"{vault.namespace}/topic_1.md"]

    # Retry with the final cursor returns empty delta and never regresses cursor.
    tail = client.post("/v1/sync", headers=auth, json={"cursor": cursor, "reviews": []})
    assert tail.status_code == 200
    assert tail.json() == {
        "cursor": cursor,
        "batches": [],
        "accepted": [],
        "removed": [],
    }
    assert tail.headers.get("x-sync-has-more") == "false"

    # Larger cursor than server head is preserved without regression.
    ahead = client.post(
        "/v1/sync", headers=auth, json={"cursor": cursor + 50, "reviews": []}
    )
    assert ahead.json()["cursor"] == cursor + 50

    # Query limit narrows page size but cannot exceed server cap.
    first_narrow = client.post(
        "/v1/sync?limit=1", headers=auth, json={"cursor": 0, "reviews": []}
    )
    assert first_narrow.status_code == 200
    assert (
        len(first_narrow.json()["batches"]) + len(first_narrow.json()["removed"]) == 1
    )
    assert first_narrow.headers.get("x-sync-has-more") == "true"

    # Retry with cursor=0 replays the exact same page deterministically.
    retry_narrow = client.post(
        "/v1/sync?limit=1", headers=auth, json={"cursor": 0, "reviews": []}
    )
    assert retry_narrow.json() == first_narrow.json()

    assert (
        client.post(
            f"/v1/sync?limit={MAX_PAGE_LIMIT + 1}",
            headers=auth,
            json={"cursor": 0, "reviews": []},
        ).status_code
        == 422
    )


def test_sync_byte_budget_still_makes_progress(vault, token):
    (vault.source / "a.md").write_text("Alpha: First definition here\n")
    (vault.source / "b.md").write_text("Beta: Second definition here\n")
    vault.scan()

    # Tiny byte cap still delivers 1 batch per page so sync never stalls.
    client = TestClient(create_pair_app(vault, token, page_limit=10, max_page_bytes=10))
    auth = _auth_headers(token)
    p1 = client.post("/v1/sync", headers=auth, json={"cursor": 0, "reviews": []})
    assert p1.status_code == 200
    assert len(p1.json()["batches"]) == 1
    assert p1.headers["x-sync-has-more"] == "true"
    p2 = client.post(
        "/v1/sync", headers=auth, json={"cursor": p1.json()["cursor"], "reviews": []}
    )
    assert len(p2.json()["batches"]) == 1
    assert p2.headers["x-sync-has-more"] == "false"


def test_idempotent_reviews_conflicts_and_no_desktop_scheduling(vault, token):
    (vault.source / "notes.md").write_text("Quartz: crystalline silica\n")
    vault.scan()
    library_before = vault.db.read_bytes()

    client = TestClient(create_pair_app(vault, token))
    auth = _auth_headers(token)

    r1 = _review("r1", source="../not-touched/by-server.md")
    r2 = _review("r2", card_id="card-2", good=False, ms=1200)

    # First submission (with exact duplicate r1 inside same request) succeeds and deduplicates accepted.
    resp1 = client.post(
        "/v1/sync",
        headers=auth,
        json={"cursor": 0, "reviews": [r1, r1, r2]},
    )
    assert resp1.status_code == 200
    assert resp1.json()["accepted"] == ["r1", "r2"]

    # Retry with exact same payloads (and integer-equivalent float timestamp) is idempotent.
    r1_retry = {**r1, "at": float(r1["at"])}
    resp2 = client.post(
        "/v1/sync",
        headers=auth,
        json={"cursor": 0, "reviews": [r1_retry, r2]},
    )
    assert resp2.status_code == 200
    assert resp2.json()["accepted"] == ["r1", "r2"]
    assert resp2.json()["batches"] == resp1.json()["batches"]

    # Conflict with stored event rolls back entire batch (r3 must NOT be persisted).
    r3 = _review("r3", card_id="card-3")
    r1_conflict = {**r1, "good": False}
    conflict_resp = client.post(
        "/v1/sync",
        headers=auth,
        json={"cursor": 0, "reviews": [r3, r1_conflict]},
    )
    assert conflict_resp.status_code == 409
    assert conflict_resp.json()["detail"]["code"] == "review_conflict"
    assert conflict_resp.json()["detail"]["ids"] == ["r1"]
    assert "r3" not in conflict_resp.text

    # Intra-batch conflict rolls back without touching DB (r4 must NOT be persisted).
    r4 = _review("r4", card_id="card-4")
    intra_conflict = client.post(
        "/v1/sync",
        headers=auth,
        json={"cursor": 0, "reviews": [r4, r4, {**r4, "ms": 9999}]},
    )
    assert intra_conflict.status_code == 409
    assert intra_conflict.json()["detail"]["ids"] == ["r4"]

    # Verify SQLite state: only r1 and r2 exist, no scheduling tables, library.sqlite untouched.
    sync_db = vault.state / SYNC_DB_NAME
    with closing(sqlite3.connect(sync_db)) as conn:
        tables = {
            row[0]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        assert tables == {"review_event"}
        rows = conn.execute(
            "SELECT id, good, source FROM review_event ORDER BY id"
        ).fetchall()
        assert rows == [
            ("r1", 1, "../not-touched/by-server.md"),
            ("r2", 0, "ns/notes.md"),
        ]

    assert vault.db.read_bytes() == library_before


def test_cert_fingerprint_and_tls_validation(tmp_path):
    raw_der = b"reflex-test-cert-der-bytes"
    pem = (
        b"-----BEGIN CERTIFICATE-----\n"
        + base64.encodebytes(raw_der)
        + b"-----END CERTIFICATE-----\n"
    )
    expected = ":".join(f"{b:02X}" for b in hashlib.sha256(raw_der).digest())
    assert compute_cert_fingerprint(pem) == expected

    with pytest.raises(ValueError, match="PEM"):
        compute_cert_fingerprint(b"not a cert")

    cert = tmp_path / "cert.pem"
    key = tmp_path / "key.pem"
    with pytest.raises(ValueError, match="certificate file"):
        validate_tls_files(cert, key)
    cert.write_bytes(pem)
    with pytest.raises(ValueError, match="key file"):
        validate_tls_files(cert, key)
    key.write_text("not a key", encoding="utf-8")
    with pytest.raises(ValueError, match="Invalid TLS"):
        validate_tls_files(cert, key)


def test_cli_explicit_dir_tls_and_uvicorn_config(tmp_path, monkeypatch, capsys):
    source = tmp_path / "notes"
    source.mkdir()
    (source / "cards.md").write_text("Fault: fracture with displacement\n")
    state = tmp_path / "state"
    cert = tmp_path / "cert.pem"
    key = tmp_path / "key.pem"
    cert.write_text("placeholder", encoding="utf-8")
    key.write_text("placeholder", encoding="utf-8")

    # Reject missing --cert/--key and single-file source.
    with pytest.raises(SystemExit):
        main([str(source)])
    with pytest.raises(SystemExit):
        main([str(source / "cards.md"), "--cert", str(cert), "--key", str(key)])

    monkeypatch.delenv(TOKEN_ENV, raising=False)
    monkeypatch.setattr("pair.validate_tls_files", lambda c, k: "AA:BB:CC")
    captured = {}

    def fake_run(app, **kwargs):
        captured["app"] = app
        captured["kwargs"] = kwargs

    monkeypatch.setattr(uvicorn, "run", fake_run)

    rc = main(
        [
            str(source),
            "--state",
            str(state),
            "--cert",
            str(cert),
            "--key",
            str(key),
            "--host",
            "0.0.0.0",
        ]
    )
    assert rc == 0
    assert captured["kwargs"] == {
        "host": "0.0.0.0",
        "port": DEFAULT_PORT,
        "ssl_certfile": str(cert),
        "ssl_keyfile": str(key),
        "ssl_version": ssl.PROTOCOL_TLS_SERVER,
        "access_log": False,
        "proxy_headers": False,
        "server_header": False,
    }
    out = capsys.readouterr()
    assert "TLS cert SHA-256: AA:BB:CC" in out.out
    assert "Bearer token (pair manually, shown once):" in out.out
    assert "non-loopback" in out.err
