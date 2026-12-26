# Testing and Verification

Verified on Windows PowerShell 5.1 with Node `v26.13.1` and Python `3.14.7` (`pytest 9.2.0` in `apps/companion/.venv`) on `2026-12-26`.

## Commands

Run from the repository root:

```powershell
# Full verification without iOS bundle export
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/check.ps1

# Full verification including iOS production Hermes export (writes apps/mobile/dist)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/check.ps1 -IosExport

# Optional custom export directory (relative to apps/mobile, or absolute)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/check.ps1 -IosExport -OutputDir dist

# Parser/generation development benchmark
apps\mobile\node_modules\.bin\tsx.cmd scripts/benchmark.ts
```

[check.ps1](../scripts/check.ps1) uses `npm.cmd`, `npx.cmd`, the local `apps/mobile/node_modules/.bin/tsx.cmd`, and `apps/companion/.venv/Scripts/python.exe -m pytest`. It avoids network fetches, runs every enabled check even if an earlier check fails, prints a summary table, and exits non-zero on any failure. With `-IosExport`, it also verifies that `metadata.json` and at least one `*.hbc` Hermes bundle were produced.

## Latest Results

### `scripts/check.ps1 -IosExport` (exit `0`)

| Check | Status | ExitCode | Seconds | Actual Counts / Output |
|---|---:|---:|---:|---|
| Mobile typecheck | PASS | 0 | 3.56 | `tsc --noEmit` in `apps/mobile` |
| Mobile Jest | PASS | 0 | 3.57 | 2 suites, **32/32** tests passed (`2.841s` Jest runtime: `Feed` 26, `Home` 6) |
| Root tsx tests | PASS | 0 | 1.73 | **14/14** tests passed (`1596.9455ms`) |
| Mobile tsx tests | PASS | 0 | 0.50 | 5 describe suites across 4 files, **46/46** tests passed (`380.3118ms`: `engine` 15, `parse` 11, `quizletLink` 5, `sync` 15) |
| Companion pytest | PASS | 0 | 1.67 | **22/22** tests passed (`1.20s`) |
| iOS Expo export | PASS | 0 | 12.66 | `1836` modules (`10628ms`), `_expo/static/js/ios/entry-b238ec2c2e86b7905942c5fc7516aff1.hbc` (`5MB`), `42` assets, `metadata.json` (`2.8KB`) |

Total automated tests passing: **114 / 114** (0 failures, 0 stale failures).

### `scripts/benchmark.ts` (exit `0`)

| Subject | Emitted | Useful | Duplicates | Expected |
|---|---:|---:|---:|---:|
| Organic chemistry | 6 | 6 | 0 | 6 |
| Calculus | 6 | 6 | 0 | 6 |
| Biology | 6 | 6 | 0 | 6 |
| Geology | 6 | 6 | 0 | 6 |
| Spanish | 6 | 6 | 0 | 6 |

Summary: `Useful 30 / 30 100.0% | Duplicates 0 / 30 0.0% | Coverage 30 / 30 100.0%`

## Test Inventory (13 files)

All test files below are picked up automatically by [check.ps1](../scripts/check.ps1):

- **Mobile Jest (`**/*.test.tsx` in `apps/mobile`)**
  - `apps/mobile/src/__tests__/Feed.test.tsx` (26 tests, incl. 3 `FullCardModal` reader tests)
  - `apps/mobile/src/__tests__/Home.test.tsx` (6 tests, incl. companion Batch v1 JSON import regression, Quizlet link-assisted import with mocked `ClipboardPasteButton`, explicit canonical `Linking.openURL`, zero silent clipboard reads across launch/foreground/link paste, SQLite dedup across tracking/slug/locale changes, unavailable paste button hiding, and preservation of Batch v1 JSON and picked files)
- **Root tsx (`tests/**/*.test.ts`)**
  - `tests/fixtures.test.ts` (3 tests)
  - `tests/import.test.ts` (4 tests)
  - `tests/lan.test.ts` (1 test: real Python `pair.py` HTTPS server + TS `syncNow` interoperability)
  - `tests/portable.test.ts` (4 tests: Batch v1 schema & Python companion ↔ mobile cross-runtime checks)
  - `tests/study.test.ts` (2 tests: end-to-end Quizlet → SQLite disk reopen → edit revision → backup)
- **Mobile tsx (`apps/mobile/src/**/*.test.ts`)**
  - `apps/mobile/src/engine/__tests__/engine.test.ts` (15 tests, incl. v3 NUL-free JSON tuple `qa_key` migration)
  - `apps/mobile/src/parse.test.ts` (11 tests, incl. `analyzeImport` preserving embedded Batch JSON source/subject)
  - `apps/mobile/src/quizletLink.test.ts` (5 tests: strict Quizlet URL validation, tracking/slug/locale/www stripping, stable `quizlet-<id>` source identity, single-URL routing isolation, and `analyzeImport` integration)
  - `apps/mobile/src/sync.test.ts` (15 tests, incl. regression check stripping wire `complete` so sync always merges without archiving missing cards)
- **Companion pytest (`apps/companion`)**
  - `apps/companion/test_companion.py` (12 tests)
  - `apps/companion/test_pair.py` (10 tests)

## Physical iPhone QA Checklist

Run on a real iPhone before release or pilot distribution (record device model and iOS version):

- [ ] **Stopwatch timing:** Measure with a stopwatch — (a) cold launch (app killed → interactive Feed or empty state), (b) warm launch (backgrounded → foregrounded), (c) tap-to-reveal latency, and (d) swipe/grade-to-next-card settle time. Confirm no visible frame drops or stuck cards.
- [ ] **Offline after load:** Load the app, enable Airplane Mode, then import pasted TSV/Markdown and a local file, reveal and grade cards (`Good` / `Again` / `Skip` / `Undo`), toggle Bookmark, open `Source`, inspect `Insights`, and export a backup JSON. Confirm zero network errors or hangs.
- [ ] **Restart & persistence:** Grade several cards, bookmark one, edit a preference and exam date, and leave at least one card in Inbox/Archive. Force-quit from the iOS App Switcher, relaunch, and verify due dates, review counts, bookmarks, settings, exam boost, Inbox/Archive items, and undo history match pre-quit state.
- [ ] **VoiceOver:** Enable iOS VoiceOver (`Settings → Accessibility → VoiceOver`). Confirm every tab, top-bar action, Reveal button, Good/Again/Skip/Undo/Source button, and modal close control has a clear label and role, that grading is blocked/announced before reveal, that every swipe/long-press gesture has an accessible button equivalent, and that focus returns cleanly after closing the Source modal.
- [ ] **Occlusion, Reduced Motion & LAN sync (if used):** Verify image occlusion mask alignment on portrait/landscape images, confirm unmasked PDF page images stay hidden until reveal or Source modal, test with `Reduce Motion` enabled, and confirm LAN sync enforces trusted HTTPS and never deletes cards/reviews without confirmation.
- [ ] **Quizlet link-assisted import & `UIPasteControl`:** Paste a valid set link (with tracking params/slug), verify no browser launch or clipboard permission prompt occurs on launch, foreground, or link paste, tap **Open in browser** and confirm it opens the canonical `https://quizlet.com/<id>/` page in Safari, copy an authorized creator export, return to Reflex, tap the system **Paste** button (`ClipboardPasteButton` / `UIPasteControl`) and confirm no iOS paste-permission prompt appears and cards import under `quizlet-<id>` (and confirm manual paste works when `UIPasteControl` is unavailable). Re-import via a renamed/tracked link and verify zero duplicate cards after force-quit/relaunch.

## Limitations

- **No physical device / native runtime verification:** Jest and `tsx` run on Node using mocks and `node:sqlite`. They do not verify Expo's native `expo-sqlite` bridge, Expo Go / dev-client startup, physical app restarts, warm-launch latency, real gesture-handler/Reanimated frame pacing, haptics, or VoiceOver/Dynamic Type layout on iOS.
- **Quizlet link-assisted import mocked on host:** `Home.test.tsx` mocks `Linking.openURL` and `expo-clipboard`'s `ClipboardPasteButton` using synthetic URLs and TSV fixtures with zero live Quizlet network accesses. On-device iOS checks remain unmeasured for native `UIPasteControl` rendering/availability (`isPasteButtonAvailable`), iOS paste-permission suppression, real `ClipboardPasteButton` tap payload delivery in Expo Go / dev builds, and actual `Linking.openURL` handoff to Safari.
- **No iOS native build / simulator run:** `-IosExport` verifies Metro bundling, assets, and Hermes bytecode compilation (`*.hbc`), not Xcode compilation, native plugin linking, Info.plist/ATS behavior, or on-device TLS certificate trust for LAN pairing.
- **Benchmark corpus scope:** [BENCHMARK.md](BENCHMARK.md) uses a 30-label structured development fixture across 5 subjects (`packages/fixtures/generation.json`). It does not measure OCR quality, arbitrary prose, complex PDF layouts, or generalization to unseen courses.
- **Windows-only script:** [check.ps1](../scripts/check.ps1) targets Windows PowerShell 5.1 (`.cmd` shims and `.venv\Scripts\python.exe`). macOS/Linux verification requires invoking the underlying commands directly.
- **No `ruff` / formatting gate in `check.ps1`:** Companion linting (`ruff`) and mobile formatting (`prettier`) are not currently run by `scripts/check.ps1`.
- **Standalone `dist/` output:** `apps/mobile/dist/` is gitignored and overwritten on each `-IosExport` run.
