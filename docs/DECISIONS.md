# Decisions · 2026-12-26

- Use Expo SDK 58 and the matching React Native packages for development on Windows. Expo Go loads a local bundle. A distributable application needs a separate signed build.
- Keep branding in app.json and user-facing names. Preserve database names and portable format identifiers when changing the display name.
- Keep scheduling on mobile. FSRS supplies intervals, and the feed chooses among due and new items. No engagement metric can promote a future review.
- Start with one labeled sample so an empty install teaches the gestures. Use the same storage and actions as imported cards.
- Require explicit approval below 0.85 confidence. The switch in Settings can route every new suggestion through the Inbox. A complete snapshot is a local user choice. Never accept an archive instruction from a JSON document or remote server.
- Store source metadata on cards and document revisions in the desktop database. A separate normalized mobile document and block history and import ledger remain open.
- Keep pairing optional with HTTPS, a manually transferred token and no stored bearer secret. No listener starts on phone launch. Use file import for environments without a trusted LAN certificate.
- The supported import formats are user exports. No scraping or private app access. Never ask an inference service to process notes.
- A Quizlet share link identifies a set and opens its website. Reflex creates cards from the user's pasted export. The set ID is the default source so sharing parameters and title changes do not change the local identity.
- Leave upstream audit advisories visible in [dependency notes](DEPENDENCIES.md). Recheck when compatible fixes ship. Avoid forcing incompatible Expo downgrades.
