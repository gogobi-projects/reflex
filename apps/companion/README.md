# Optional desktop ingestion

The phone works without this service. From the repository root in PowerShell, use Python 3.12–3.14 and uv. Replace the example paths with a vault, a local Goodnotes PDF backup, or a folder of exports you have permission to read.

```powershell
Set-Location apps/companion
uv sync --locked
uv run python companion.py scan "C:\Notes" --exclude Personal
uv run python companion.py scan "C:\Exports\Biology.pdf" --subject Biology
uv run python companion.py watch "C:\Notes" --exclude Personal
```

Scan runs once. Watch processes the initial folder, then rescans on filesystem events after a 500 ms quiet period. Press Ctrl+C to stop. Use the same path and flags when rescanning. No application storage permissions or cloud connection are needed. Avoid choosing a folder whose files are online-only if you want to stay offline.

The command prints the export directory. Each nonempty document produces one UTF-8 Batch v1 JSON file under `~/.reflex/exports/<root-id>/`. Transfer only the intended files to the phone using a method you trust, open Import, and select a JSON file. Keep the source label unchanged for later revisions. Check the preview before committing. No automatic phone connection is required. A deleted source disappears from the companion export folder. The phone must separately archive that source. This flow transfers cards, not the phone's review history.

## Supported inputs

- UTF-8 Markdown and text support headings, nested list context, definitions, Markdown tables, explicit equations, bold and highlighted clozes, and some quantities. Use `Term :: Answer` for an explicit pair. `#ignore` excludes the line and its nested list, or the section when placed in a heading. `#exam` and `#flashcard` markers are stripped from prompts. Exam dates are set on the phone.
- UTF-8, two-column CSV, TSV and semicolon exports support quoting. Use `--reverse` for unambiguous reverse pairs. Exact duplicates within a document are removed. Invalid rows report their position and keep the last good revision.
- PDFium extracts embedded text and page locations. A generated PDF card includes a JPEG page preview, initially masked, and the first matching rectangle in PDF page coordinates when available. Full pages may contain unrelated private information. Review exports before sharing them. Large documents may yield large JSON files because page previews are embedded in each card.
- Image-only pages produce a warning. Install Tesseract with English language data separately, make `tesseract` available on PATH, then add `--ocr` to process those pages locally. OCR proposals always receive low confidence. Check them against the page image. Handwriting accuracy is not guaranteed. No external OCR service is used.

Other options include `--delimiter "=>"`, `--ignore "#private"`, `--no-bold`, `--no-highlight` and repeated `--exclude DIRECTORY_NAME`. Select only material appropriate to import. Exclusion operates on directory names, not glob patterns. The scanner skips directory symlinks, junctions, .git, .obsidian, .trash, .venv and node_modules. Do not place the state directory inside the selected source.

## History and local access

`--state PATH` selects a private storage directory. The default `~/.reflex/library.sqlite` retains prior generated batches and deletion records. Files are read and hashed each scan. Only changed files or changed generation settings are parsed. Modified PDFs are reprocessed at file granularity. IDs depend on the selected root, relative path, normalized prompt and occurrence. Answer edits keep IDs. File moves, prompt rewrites and changing from a folder to a single-file scan can yield new IDs. Source files are never rewritten. The database and exported files contain plaintext study content. Use an access-restricted directory on an encrypted volume, and back it up while the companion is stopped.

For integration development only, an optional FastAPI service listens on HTTPS loopback port 8765. Supply your own locally trusted certificate for 127.0.0.1 and private key. The token stays in this shell's environment.

```powershell
$env:REFLEX_TOKEN = uv run python -c "import secrets; print(secrets.token_urlsafe(32))"
uv run python companion.py serve "C:\Notes" --cert "C:\Private\local.pem" --key "C:\Private\local.key"
```

Send an Authorization bearer header on every request. POST /v1/rescan scans the configured source. GET /v1/changes?after=0 returns the latest revision of each changed source, including missing flags. Persist the highest revision only after a successful import. Repeating a request returns the same records until another scan commits. The API does not accept filesystem paths. It does not implement LAN pairing, review transfer or scheduling.

## Verification and dependencies

```powershell
uv run --locked pytest -q
uv run --locked ruff check .
uv run --locked ruff format --check .
```

The TypeScript round-trip test requires mobile dependencies and Node. It skips when unavailable. PDF extraction uses a real generated PDF. The OCR fallback test substitutes the Tesseract subprocess result. API tests use FastAPI's in-process client and, when OpenSSL is available, a real Uvicorn loopback connection with a temporary certificate.

Direct runtime dependency licenses checked in installed package metadata and license files include FastAPI and markdown-it-py (MIT), Uvicorn (BSD-3-Clause), Watchdog (Apache-2.0), Pillow (MIT-CMU), and pypdfium2 (BSD-3-Clause or Apache-2.0 with additional bundled PDFium dependency notices). Preserve the bundled license directory when distributing PDFium. Optional Tesseract is a separate executable. Test and lint dependencies include pytest and Ruff (MIT) and httpx2 (BSD-3-Clause). Exact resolved versions are in uv.lock.
