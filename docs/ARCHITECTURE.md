# Architecture

## Phone

Expo Router mounts the safe-area and gesture providers, then the study shell in app/index.tsx. Zustand holds the selected tab and a replaceable Snapshot. SQLite is authoritative. The first open seeds one sample with an idempotent key. No server is needed for import, scheduling or analytics.

ImportScreen previews parse.ts output, including source locations, confidence and original excerpts. The engine normalizes each draft and reconciles source identities, revisions and user decisions in a transaction. Snapshot reads active, pending and archived cards plus review history. The materialized arrays simplify small libraries. Profile complete snapshots and embedded page image duplication before supporting large vaults.

The scheduler wraps ts-fsrs with FSRS-6. A separate ranker orders eligible cards, applies the remaining local-day study budget and limits new cards. The phone records a review, card state and undo record atomically. Undo removes the local grade and restores its exact prior state. An already transmitted event receipt may remain on the desktop. Phone history remains authoritative.

## Desktop and transfer

Watchdog or manual scan → authorized source adapter → blocks with provenance → deterministic generation → SQLite document revisions → Batch v1 files. The mobile parser and desktop parser are separate implementations tested against shared transfers. See [contracts](CONTRACTS.md). Backups also include study history, preferences and undo state and use a different schema.

Pairing is opt-in. The phone contacts a selected private HTTPS endpoint, sends review receipts and applies incremental batches. A separate SQLite file stores cursors and acknowledged IDs. User confirmation is required to archive deleted sources. The server never chooses a schedule. Normal import remains available without configuring a certificate.

## Operational limits

PDF changes trigger whole-file extraction. PDF page images increase transfer and backup size. OCR depends on a locally installed binary. Portable transfer and direct pairing have separate tests. A Windows Hermes export is a packaging check only. Native iPhone behavior still requires device acceptance.
