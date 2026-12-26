# Delivery ledger

Evidence refers to [automated verification](TESTING.md) unless another file is linked. AG denotes an Antigravity worker and CX denotes Codex.

| ID | Owner | State | Needs | Acceptance | Evidence |
|---|---|---|---|---|---|
| 01 | CX commander | Done | — | Initialize repository, shared interfaces and Expo shell | app/index.tsx, types.ts, strict check |
| 02 | AG feed | Done on host | 01 | Reveal, directional grading, skip, undo, source, bookmark, full card reader and accessible alternatives | 26 Feed tests (incl. 3 FullCardModal tests) |
| 03 | AG engine | Done on host | 01 | FSRS, atomic reviews, limits, reversible archival, migrations and recovery | 15 engine tests (incl. v3 NUL-free qa_key migration) plus disk reopen in study.test.ts |
| 04 | AG import | Done on host | 01 | Preview TSV, CSV, notes, masks and portable JSON. Stable keys on edits | 11 parser tests, Home suite (incl. companion Batch JSON regression) |
| 05 | CX library | Done on host | 01 | Search, edit, approve, archive, display activity and workload | strict check and Home navigation |
| 06 | CX fixtures | Done | 03,04 | 100 entries, zero new on repeat, five-subject quality baseline | [Benchmark](BENCHMARK.md), study.test.ts |
| 07 | CX companion | Done on host | 01 | Authorized watch, PDF text and page evidence, changes and export | 12 companion tests. OCR subprocess mocked |
| 08 | AG contract | Done | 04,07 | Parse a real generated document across runtimes | portable.test.ts, [contract](CONTRACTS.md) |
| 09 | AG dependencies | Partial | 01 | Review licenses and compatible packages, clear advisories | Doctor 20/20. [Upstream findings remain](DEPENDENCIES.md) |
| 10 | AG application QA | Done on host | 02–05 | Navigate and import through the app shell | 4 Home tests |
| 11 | AG pairing server | Done on host | 07 | Authenticate, paginate and deduplicate review receipts | 10 pair tests |
| 12 | AG mobile sync | Done on host | 03,11 | Retry safely and require confirmation for archive | 15 sync tests, lan.test.ts with TLS |
| 13 | AG build and launch | Done on host | 02–12 | Hermes export, LAN manifest and QR | [Tests](TESTING.md), Metro iOS bundle response |
| 14 | CX release lead | Pending device | 13 | Warm launch under 2 seconds, responsive gestures, VoiceOver, offline restart and real iPhone TLS | [Device checklist](TESTING.md), unmeasured |
| 15 | AG content lead | Pending | 07,08 | Benchmark real handwriting, improve equation typography, automatic occlusion and page deltas | No device or handwriting evidence yet |
| 16 | AG storage lead | Pending | 03,12 | Normalize mobile source blocks, retain import logs, propagate undo to previously sent receipts and profile large decks | Existing backup covers cards, revisions, preferences, events and undo |
| 17 | CX release lead | Deferred | 14, Apple permissions | Signed builds, native extensions isolated from Expo Go | No signing, entitlements or distribution attempted |
| 18 | AG import and application QA | Done on host | 04,10 | Open a pasted Quizlet set link and preview an authorized export under a stable source | 5 URL and 2 Home tests, iOS bundle and SQLite verification. Native paste and browser handoff remain open on iPhone |
