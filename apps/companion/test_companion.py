import io
import json
import secrets
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from watchdog.observers import Observer

from adapters import Rules, generate, markdown, pdf_notes, quizlet
from companion import Handler, Library, api


@pytest.fixture
def vault(tmp_path):
    root = tmp_path / "course"
    root.mkdir()
    return Library(root, tmp_path / "state", exclude=["excluded"])


def test_sources_and_revisions(vault):
    source = vault.source / "Verbs.tsv"
    source.write_text("".join(f"verb {n}\ttranslation {n}\n" for n in range(100)))
    assert len(vault.scan()["updated"]) == 1
    target = next(vault.export().glob("*.json"))
    batch = json.loads(target.read_text(encoding="utf-8"))
    assert len(batch["cards"]) == 100
    assert batch["version"] == 1
    assert not vault.changes(1)
    assert Library(vault.source, vault.state).scan()["unchanged"] == 1
    source.write_text(source.read_text().replace("translation 7\n", "corrected\n"))
    vault.scan()
    assert vault.changes(1)[0]["batch"]["cards"][7]["key"] == batch["cards"][7]["key"]
    assert vault.changes(1)[0]["batch"]["cards"][7]["answer"] == "corrected"
    source.write_text("no columns")
    assert "Expected term" in str(vault.scan()["errors"])
    assert not vault.changes(2)
    source.unlink()
    assert vault.scan()["missing"]
    assert vault.changes(2)[0]["missing"]
    vault.export()
    assert not target.exists()


def test_restricted_folders(vault):
    for d in (".git", ".obsidian", "excluded"):
        (vault.source / d).mkdir()
        (vault.source / d / "secret.md").write_text("Private: ignored")
    assert not vault.scan()["updated"]
    with pytest.raises(ValueError, match="separate state"):
        Library(vault.source, vault.source / "out")
    with pytest.raises(ValueError, match="Choose Markdown"):
        Library(Path(__file__), vault.state)


def test_hierarchy():
    raw = b"""# Biology
- Eukaryotes
  - **Nucleus**: Stores genetic material.
  - Plants use ==chlorophyll== to absorb light.
## Private #ignore
Secret: omitted
### Nested
Hidden: omitted
# Chemistry
|Compound|Group|
|---|---|
|Ethanol|Hydroxyl|

It is defined as ambiguous.
A::B
A::B
F = ma
"""
    cards = list(generate(markdown(raw, Rules()), Rules()))
    assert len(cards) == 5
    assert "Eukaryotes" in cards[0]["question"]
    assert cards[0]["location"] == "Line 3"
    assert [c["answer"] for c in cards] == [
        "Stores genetic material.",
        "chlorophyll",
        "Hydroxyl",
        "B",
        "ma",
    ]


def test_quoted_csv():
    rules = Rules(reverse=True)
    cards = list(
        generate(
            quizlet(b'term,definition\nrosa,"rose, pink"\nuno,one\nun,one', rules),
            rules,
        )
    )
    assert len(cards) == 4
    assert cards[-1]["question"] == "rose, pink"


def test_searchable_pdf():
    raw = b"""%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 120] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj
4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
5 0 obj << /Length 60 >>
stream
BT /F1 12 Tf 20 50 Td (Basalt: extrusive rock) Tj ET
endstream
endobj
trailer << /Root 1 0 R /Size 6 >>
%%EOF"""
    cards = list(generate(pdf_notes(raw, Rules()), Rules()))
    assert cards[0]["answer"] == "extrusive rock"
    assert "Page 1, line 1" in cards[0]["location"]
    assert "PDF box" in cards[0]["location"]
    assert cards[0]["image"].startswith("data:image/jpeg;base64,")


def test_image_pdf(monkeypatch):
    data = io.BytesIO()
    Image.new("RGB", (200, 200), "white").save(data, "PDF")
    doc = pdf_notes(data.getvalue(), Rules())
    assert not doc.blocks and doc.warnings
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda *args, **kw: subprocess.CompletedProcess(args, 0, b"Quartz: mineral"),
    )
    rules = Rules(ocr=True)
    doc = pdf_notes(data.getvalue(), rules)
    assert next(iter(generate(doc, rules)))["confidence"] < 0.5


def test_api(vault):
    token = secrets.token_urlsafe(32)
    with pytest.raises(ValueError):
        api(vault, "")
    client = TestClient(api(vault, token))
    assert client.get("/v1/changes").status_code == 401
    assert (
        client.post("/v1/rescan", headers={"Authorization": "Bearer bad"}).status_code
        == 401
    )
    assert client.get("/docs").status_code == 404
    (vault.source / "course.md").write_text("Derivative: instantaneous rate of change")
    client.headers.update({"Authorization": "Bearer " + token})
    assert client.post("/v1/rescan").json()["updated"]
    assert len(client.get("/v1/changes").json()) == 1
    assert client.get("/v1/changes?after=1").json() == []


def test_watch(vault):
    observer = Observer()
    handler = Handler(vault)
    observer.schedule(handler, str(vault.source), recursive=True)
    observer.start()
    try:
        (vault.source / "notes.md").write_text("Aldehyde: terminal carbonyl")
        assert handler.dirty.wait(5)
    finally:
        observer.stop()
        observer.join()


def test_mobile_roundtrip(vault):
    import os
    import shutil

    mobile = Path(__file__).resolve().parents[1] / "mobile"
    node = shutil.which("node")
    if not node or not (mobile / "node_modules" / "tsx").exists():
        pytest.skip("Install the mobile dependencies to exercise the TypeScript parser")
    (vault.source / "course.md").write_text(
        "# Geology\nBasalt: extrusive volcanic rock\nGranite: intrusive igneous rock"
    )
    assert not vault.scan()["errors"]
    target = next(vault.export().glob("*.json"))
    script = """
const { parse }=require('./src/parse.ts');
const raw=require('node:fs').readFileSync(process.argv[1],'utf8');
const parsed=parse(raw,'','');
require('node:assert/strict').deepEqual(parsed,JSON.parse(raw))
"""
    subprocess.run(
        [node, "--import", "tsx", "-e", script, os.fspath(target)],
        cwd=mobile,
        check=True,
        timeout=20,
    )


def test_failed_listing_preserves_previous_revision(vault, monkeypatch):
    (vault.source / "notes.txt").write_text("Fault: a fracture with displacement")
    vault.scan()

    def failure(*args, **kwargs):
        raise PermissionError()

    monkeypatch.setattr(Path, "walk", failure)
    with pytest.raises(PermissionError):
        vault.scan()
    assert not vault.changes(1)


def test_custom_rules():
    rules = Rules(delimiter="=>", ignore="#skip")
    raw = b"""- #skip
  - Hidden: ignored
- Parallel => Equidistant
- This contains **bold** text
- This segment is 40 kg in mass
"""
    assert [c["answer"] for c in generate(markdown(raw, rules), rules)] == [
        "Equidistant",
        "bold",
        "40 kg",
    ]


def test_tls_loopback(vault, tmp_path):
    import http.client
    import shutil
    import socket
    import ssl
    import threading
    import time

    import uvicorn

    executable = shutil.which("openssl") or "C:/Program Files/Git/usr/bin/openssl.exe"
    if not Path(executable).is_file():
        pytest.skip("OpenSSL required for a temporary test certificate")
    cert = tmp_path / "local.crt"
    key = tmp_path / "local.key"
    subprocess.run(
        [
            executable,
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "1",
            "-keyout",
            str(key),
            "-out",
            str(cert),
            "-subj",
            "/CN=localhost",
            "-addext",
            "subjectAltName=IP:127.0.0.1",
        ],
        check=True,
        timeout=15,
    )
    token = secrets.token_urlsafe(32)
    config = uvicorn.Config(
        api(vault, token),
        ssl_certfile=str(cert),
        ssl_keyfile=str(key),
        log_level="error",
        ws="none",
    )
    server = uvicorn.Server(config)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        thread = threading.Thread(
            target=server.run, kwargs={"sockets": [sock]}, daemon=True
        )
        thread.start()
        try:
            for _ in range(150):
                if server.started:
                    break
                time.sleep(0.02)
            assert server.started
            context = ssl.create_default_context(cafile=str(cert))
            conn = http.client.HTTPSConnection(
                "127.0.0.1", port, timeout=3, context=context
            )
            conn.request(
                "GET", "/v1/changes", headers={"Authorization": "Bearer " + token}
            )
            result = conn.getresponse()
            assert result.status == 200
            assert json.loads(result.read()) == []
            conn.close()
        finally:
            server.should_exit = True
            thread.join(timeout=5)
