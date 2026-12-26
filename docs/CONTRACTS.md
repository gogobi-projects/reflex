# Portable Contracts (`Batch` v1)

Canonical mobile TypeScript interfaces live in [types.ts](../apps/mobile/src/types.ts).
The formal portable Batch v1 contract is defined in:
- [batch.v1.schema.json](../packages/contracts/batch.v1.schema.json)
- [batch.v1.ts](../packages/contracts/batch.v1.ts)

## 1. Version 1 `Batch` & `Draft` Schema

### `Batch` (Portable Wire Schema)
| Field | Type | Required | Constraints |
| --- | --- | --- | --- |
| `version` | `1` | Yes | Exact integer literal `1` |
| `source` | `string` | Yes | Non-empty string (`\S`); stable identifier for the note/deck |
| `subject` | `string` | Yes | Non-empty string (`\S`); deck/subject label |
| `cards` | `Draft[]` | Yes | Array of `Draft` objects (may be empty in `/v1/changes` or deleted-source tombstones) |

Additional properties on `Batch`, `Draft`, and `Mask` are disallowed (`additionalProperties: false`).

> **Exclusion of `Batch.complete`:** [types.ts](../apps/mobile/src/types.ts) declares `complete?: boolean` on `Batch` as an **internal explicit UI option** set only by [ImportScreen.tsx](../apps/mobile/src/ImportScreen.tsx) when the user opts to archive cards missing from a named snapshot. It is **excluded from the Batch v1 portable schema** and is never trusted from wire or file payloads: `parseBatchJson` in [parse.ts](../apps/mobile/src/parse.ts) omits `complete`, and `validateStrictBatch` in [sync.ts](../apps/mobile/src/sync.ts) explicitly strips `complete` before passing batches to [engine.ts](../apps/mobile/src/engine.ts) (see [Section 4](#4-mobile-engine--import-guarantees)).

### `Draft`
| Field | Type | Required | Constraints |
| --- | --- | --- | --- |
| `question` | `string` | Yes | Non-empty prompt string (`\S`) |
| `answer` | `string` | Yes | Non-empty answer string (`\S`) |
| `excerpt` | `string` | Yes | Verbatim source snippet (empty string permitted by `types.ts` / `validation.ts`, non-empty from companion) |
| `location` | `string` | Yes | Non-empty provenance locator (`Line N`, `Row N`, `Page P, line L`, etc.) |
| `generator` | `string` | Yes | Non-empty generator identifier (`definition`, `equation`, `cloze`, `table`, `export`, `reverse`, `explicit`, `batch-v1`, etc.) |
| `confidence` | `number` | Yes | Finite number in `[0, 1]` |
| `key` | `string` | Yes | Non-empty deterministic identity key (`\S`) |
| `explanation` | `string` | No | Optional supplementary note (omit rather than `null`) |
| `image` | `string` | No | Optional offline base64 data URI matching `^data:image/(?:png\|jpeg\|webp);base64,[A-Za-z0-9+/]+={0,2}$` (case-insensitive media prefix) |
| `mask` | `Mask` | No | Optional `{ x, y, width, height }` in normalized `[0, 1]` coordinates with `width > 0`, `height > 0`, `x + width <= 1`, `y + height <= 1` |

## 2. Companion Export & HTTP Envelopes

In [companion.py](../apps/companion/companion.py):
- **Portable file export (`Library.export()`)**: writes standalone `Batch` v1 JSON files to `<state>/exports/<namespace>/<stem>-<hash12>.json` for sources with non-empty `cards` (and deletes the export file when a source has `cards: []` or becomes missing).
- **Changes feed (`GET /v1/changes?after=<rev>`)**: returns an array of change records:
  `{ "revision": number, "missing": boolean, "batch": Batch, "warnings": string[] }`.
- **Rescan (`POST /v1/rescan`)**: returns `{ "updated": string[], "unchanged": number, "warnings": Record<string, string[]>, "errors": Record<string, string>, "missing": string[] }`.

## 3. Page Provenance & PDF Compatibility

In [adapters.py](../apps/companion/adapters.py) (`pdf_notes` + `generate`):
- `location` is formatted as `"Page <1-based-page>, line <1-based-line>"`, and when embedded PDF text bounds are present (`tp.count_rects(...) > 0` without OCR), appends `" · PDF box <x0>, <y0>, <x1>, <y1>"`.
- `image` is rendered locally as a JPEG thumbnail and encoded as `"data:image/jpeg;base64,..."`.
- `mask` is emitted as `{"x": 0, "y": 0, "width": 1, "height": 1}` (full-page occlusion).

In mobile ([parse.ts](../apps/mobile/src/parse.ts), [theme.ts](../apps/mobile/src/feed/theme.ts), [FeedCard.tsx](../apps/mobile/src/feed/FeedCard.tsx), [OcclusionImage.tsx](../apps/mobile/src/feed/OcclusionImage.tsx), [SourceModal.tsx](../apps/mobile/src/feed/SourceModal.tsx)):
- `parseBatchJson` preserves `"Page ... · PDF box ..."`, validates `data:image/jpeg;base64,...` via `isAllowedImageDataUri`, and accepts `mask: { x: 0, y: 0, width: 1, height: 1 }`.
- `isPdfPageLocation(location)` matches `/^\s*page\b/i`, returning `true` for companion PDF locations.
- `isValidDataImageUri(card.image)` accepts companion's JPEG data URI with zero network calls.
- `shouldHideImageBeforeReveal(location, mask)` returns `isPdfPageLocation(location) && clampMask(mask) === null`. Because companion emits a full-page mask `{ x: 0, y: 0, width: 1, height: 1 }`, `clampMask(mask)` is non-null, so `shouldHideImageBeforeReveal` evaluates to `false`: `FeedCard` renders `<OcclusionImage>` (covering 100% of the page with the opaque occlusion cover until reveal) rather than the `"Source page hidden until reveal"` placeholder, and `SourceModal` shows the snapshot on demand.

## 4. Mobile Engine & Import Guarantees

- **Schema v3 & JSON tuple `qa_key` ([validation.ts](../apps/mobile/src/engine/validation.ts), [db.ts](../apps/mobile/src/engine/db.ts))**: `ENGINE_SCHEMA_VERSION = 3`. `normalizeQaKey(subject, question, answer)` encodes semantic identity as a JSON tuple `JSON.stringify([normalizeSubjectKey(subject), normalizeText(question), normalizeText(answer)])` rather than embedded NUL delimiters, and `migrateDatabase` performs a one-time v<3 migration recomputing `qa_key` across stored `cards` so iOS SQLite C-string bindings never truncate at NUL bytes.
- **NUL byte safety ([validation.ts](../apps/mobile/src/engine/validation.ts))**: `assertNoNul` rejects `'\0'` in `batch.source`, `batch.subject`, all `draft` string fields (`question`, `answer`, `excerpt`, `location`, `generator`, `key`, `explanation`), and `preferences.examSubject` / `examDate` (while `validateImageUri` rejects non-data-URI images).
- **JSON embedded `source` / `subject` preservation ([parse.ts](../apps/mobile/src/parse.ts), [ImportScreen.tsx](../apps/mobile/src/ImportScreen.tsx))**: `analyzeImport` accepts `options?: { fallbackSource?: string; fallbackSubject?: string }`. For `batch-json`, `parseBatchJson` applies `source` / `subject` overrides only when explicitly non-empty (`sourceEdited` / `subjectEdited` in `ImportScreen.tsx`), preserving the JSON payload's embedded `source` and `subject` rather than overwriting them with a picked filename, `paste-<hash>`, or `'General'`.
- **Wire `complete` stripping ([sync.ts](../apps/mobile/src/sync.ts), [engine.ts](../apps/mobile/src/engine.ts))**: `validateStrictBatch` validates incoming sync batches and explicitly strips `complete` before returning `{ version: 1, source, subject, cards }` to `engine.ingest`, ensuring remote `/v1/sync` responses can never archive absent cards without explicit UI confirmation.
- **Card identity & confidence gating ([engine.ts](../apps/mobile/src/engine.ts))**: `normalizeDedupKey` scopes card dedup keys by `(subject, source, key)`, and newly ingested cards with `confidence < AUTO_APPROVE_CONFIDENCE` (`0.85`) route to `'pending'` (Inbox) even when `prefs.autoApprove` is `true` (so companion's low-confidence fallback cards at `<= 0.4` always await review).

## 5. Observed Discrepancies (Do-Not-Edit Audit)

The following divergences exist across current production files:

1. **Required vs. defaulted `Draft` properties ([types.ts](../apps/mobile/src/types.ts) vs [parse.ts](../apps/mobile/src/parse.ts) vs [validation.ts](../apps/mobile/src/engine/validation.ts))**:
   - `types.ts` requires `excerpt`, `location`, `generator`, `confidence`, and `key` on every `Draft`.
   - `parseBatchJson` in `parse.ts` treats all five as optional on input (defaulting to `${q} — ${a}`, `card:${i + 1}`, `batch-v1`, `0.9`, and `makeCardKey(...)`).
   - `normalizeDraft` in `engine/validation.ts` treats `excerpt`, `location`, `generator`, and `key` as optional (defaulting to `""` and `qa_<hash>`).

2. **`null` handling & NUL-byte checking ([parse.ts](../apps/mobile/src/parse.ts) vs [validation.ts](../apps/mobile/src/engine/validation.ts))**:
   - `parseBatchJson` rejects `null` for `explanation`, `image`, and `mask`, whereas `normalizeDraft` in `engine/validation.ts` accepts `null` for those optional fields (treating `null` identically to `undefined`). Producers should omit unset optional fields instead of emitting `null`.
   - `normalizeDraft` / `validateBatch` enforce `assertNoNul` across all string fields, whereas `parseBatchJson` does not check for `'\0'` itself (leaving NUL rejection to downstream `engine.ingest` / `validateBatch`).

3. **Quality filtering & punctuation-insensitive deduplication in `parseBatchJson` ([adapters.py](../apps/companion/adapters.py) vs [parse.ts](../apps/mobile/src/parse.ts) vs [validation.ts](../apps/mobile/src/engine/validation.ts))**:
   - `adapters.py` allows any non-empty `q`/`a` up to length limits (`len(q) <= 300`, `len(a) <= 500`) where `q.casefold() != a.casefold()`, and deduplicates by `(q.casefold(), a.casefold())`.
   - `parseBatchJson` applies `passesQuality` and deduplicates by `(normalizeKeyText(q), normalizeKeyText(a))`. Consequently, `parseBatchJson` silently drops valid Batch v1 cards whose `question` or `answer` equals a `NOISE_VALUES` token (e.g. `none`, `null`, `na`, `tbd`, `todo`, `---`), whose normalized text becomes empty (symbol-only expressions), or whose `question` and `answer` differ only by punctuation (e.g. `CO2` vs `CO2!`). It also merges cards that differ only in punctuation/formatting.
   - `validateBatch` in `engine/validation.ts` performs neither `NOISE_VALUES` filtering nor in-batch deduplication.

4. **Image URI validation details ([parse.ts](../apps/mobile/src/parse.ts), [validation.ts](../apps/mobile/src/engine/validation.ts), [theme.ts](../apps/mobile/src/feed/theme.ts), [ImportScreen.tsx](../apps/mobile/src/ImportScreen.tsx) vs [Library.tsx](../apps/mobile/src/Library.tsx))**:
   - `parseBatchJson`, `engine/validation.ts` (`validateImageUri`), `ImportScreen.tsx` (`readPickedImageDataUri`), and `Feed` (`isValidDataImageUri`) all restrict `Draft.image` to base64 `data:image/(png|jpeg|webp);base64,...` URIs, with slight regex strictness differences: `engine/validation.ts` requires valid 4-character base64 group padding (`(?:[A-Za-z0-9+/]{4})*(?:...==|...=)?$`), `parse.ts` checks `[A-Za-z0-9+/]+={0,2}$`, and `theme.ts` checks `[A-Za-z0-9+/]+=*$`.
   - [Library.tsx](../apps/mobile/src/Library.tsx) still includes `file:///` in its display regex (`/^(?:data:image\/(?:png|jpe?g|webp);base64,|file:\/\/\/)/i`), even though `parse.ts`, `engine/validation.ts`, `ImportScreen.tsx`, and `Feed` reject `file:///` URIs.

5. **Mask bounds normalization vs. raw preservation ([parse.ts](../apps/mobile/src/parse.ts) vs [validation.ts](../apps/mobile/src/engine/validation.ts) vs [theme.ts](../apps/mobile/src/feed/theme.ts))**:
   - Both `parseBatchJson` and `engine/validation.ts` (`validateMask`) enforce `x >= 0`, `y >= 0`, `width > 0`, `height > 0`, `x + width <= 1.001`, and `y + height <= 1.001`.
   - `parseBatchJson` clamps `x`/`y` to `[0, 1]` and `width`/`height` to `[0.001, 1 - clamped]`, whereas `engine/validation.ts` returns the raw coordinates un-clamped (e.g. `x + width = 1.0005` passes through `engine/validation.ts` as-is) and `theme.ts` (`clampMask`) clamps to `[0, 1]` and returns `null` when `width <= 0.001 || height <= 0.001`.

6. **PDF `mask` vs `shouldHideImageBeforeReveal` and `location` truncation ([adapters.py](../apps/companion/adapters.py) vs [FeedCard.tsx](../apps/mobile/src/feed/FeedCard.tsx))**:
   - `adapters.py` sets `mask: { x: 0, y: 0, width: 1, height: 1 }` on every PDF card and places PDF point coordinates in `location` (`PDF box ...`) using `tp.get_rect(0)`.
   - Because `mask` is non-null, `shouldHideImageBeforeReveal(location, mask)` returns `false` for companion PDF cards (the page is hidden behind `<OcclusionImage>`'s 100% mask cover instead of `feed-hidden-pdf-page`, and `queue[2]` is eligible for local decode preloading).
   - `FeedCard.tsx` truncates `location` at `maxWidth: 88` (`numberOfLines={1}`), so `"Page 1, line 1 · PDF box ..."` is clipped in the card header pill (full text remains visible in `SourceModal.tsx` and `Library.tsx`).

7. **Whitespace & length normalization ([companion.py](../apps/companion/companion.py), [adapters.py](../apps/companion/adapters.py) vs [parse.ts](../apps/mobile/src/parse.ts))**:
   - `parseBatchJson` normalizes `source`/`subject` via NFC + whitespace collapsing, normalizes `question`/`answer` via `cleanText`, trims `location`/`generator`/`explanation`/`key`/`image`, leaves `excerpt` uncleaned/untrimmed, and drops whitespace-only `explanation` or `image`.
   - `adapters.py` checks `len(q) > 300` *before* prepending `block.context + " · "` to `question`, so cards under deep headings can exceed 300 characters (accepted by `parse.ts` and `types.ts`, which impose no length limit).

## 6. Cross-Runtime Verification

Run from the repository root with [portable.test.ts](../tests/portable.test.ts):

```powershell
.\apps\mobile\node_modules\.bin\tsx.cmd --test tests\portable.test.ts
```
