# Optional LAN Sync & Manual Pairing

`apps/companion/pair.py` provides an **optional** HTTPS LAN sync server for Reflex. Offline file export/import remains the default; nothing starts a LAN listener unless you explicitly run `pair.py` with a scan directory and TLS certificate/key pair.

## Security Model

- **Explicit scan directory only:** The server only reads changes produced by `companion.Library` for the directory passed on the command line. Clients cannot supply file paths, choose directories, or trigger filesystem reads/writes.
- **TLS required:** `--cert` and `--key` are mandatory and validated before startup (`ssl.PROTOCOL_TLS_SERVER`). The server prints the leaf certificate's SHA-256 fingerprint so you can verify a self-signed LAN certificate before trusting it on mobile.
- **Strong bearer secret, manual pairing:** By default the CLI generates a 256-bit CSPRNG token (`secrets.token_urlsafe(32)`) and prints it once for manual entry on the phone. Tokens are never accepted as CLI arguments (to avoid shell-history/process-list leaks). You can also supply `REFLEX_PAIR_TOKEN` or `--token-file` (must be outside the scan directory; created with `0600` permissions when supported).
- **No unauthenticated routes or docs:** Every HTTP request—including unknown paths and `/docs`, `/redoc`, `/openapi.json`—must present a valid `Authorization: Bearer <token>` header (constant-time comparison). OpenAPI/Swagger/ReDoc routes are disabled (`404` even when authenticated).
- **Hardened defaults:** `access_log=False`, `proxy_headers=False`, `server_header=False`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, strict request body limits (`1 MiB`), and loopback binding (`127.0.0.1:8766`) unless you explicitly pass a LAN address with `--host`.
- **No desktop scheduling:** Incoming reviews are recorded as immutable, idempotent receipts in `<state>/sync.sqlite` (table `review_event`), separate from `<state>/library.sqlite`. The desktop companion never computes intervals, due dates, or card states.

## Generate a Local TLS Certificate

Keep the certificate and private key **outside** your notes directory and never commit them.

With OpenSSL (for example Git Bash / WSL / macOS / Linux):

```sh
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout "$HOME/.reflex/lan-key.pem" \
  -out "$HOME/.reflex/lan-cert.pem" \
  -subj "/CN=reflex-lan" \
  -addext "subjectAltName=IP:192.168.1.10"
```

Replace `192.168.1.10` with your computer's LAN IP (or use `mkcert` if you already manage a local dev CA).

## Start the Server

From `apps/companion`:

```sh
# Loopback test (default bind: 127.0.0.1:8766)
uv run python pair.py /path/to/notes \
  --state "$HOME/.reflex" \
  --cert "$HOME/.reflex/lan-cert.pem" \
  --key "$HOME/.reflex/lan-key.pem"

# Explicit LAN interface bind (trusted private Wi-Fi only)
uv run python pair.py /path/to/notes \
  --state "$HOME/.reflex" \
  --cert "$HOME/.reflex/lan-cert.pem" \
  --key "$HOME/.reflex/lan-key.pem" \
  --host 192.168.1.10 \
  --port 8766 \
  --token-file "$HOME/.reflex/pair.token"
```

On Windows PowerShell, pass paths such as `C:\Users\<you>\notes` and `$env:USERPROFILE\.reflex\lan-cert.pem`.

Startup scans the directory once via `companion.run_scan(lib)`, then prints:

1. `LAN sync URL: https://<host>:<port>/v1/sync`
2. `TLS cert SHA-256: <AA:BB:...>` — compare this fingerprint before trusting the certificate on your phone.
3. `Bearer token (pair manually, shown once): <generated-token>` — enter this secret manually into the mobile client. If loaded from `REFLEX_PAIR_TOKEN` or an existing `--token-file`, the secret is not re-printed.

To pick up later edits to your notes while `pair.py` is running, run `companion.py scan` or `companion.py watch` against the same `--state` directory; `POST /v1/sync` reads the latest revisions from `library.sqlite` via `Library.changes(cursor)`.

## `POST /v1/sync` Contract

Authentication: `Authorization: Bearer <generated-token>`

Optional query parameter: `?limit=<1..200>` (capped at the server's `--page-limit`, default `50`).

Request body (strict — unknown keys are rejected with `422`):

```json
{
  "cursor": 0,
  "reviews": [
    {
      "id": "rev-1",
      "cardId": "card-1",
      "at": 1700000000000,
      "good": true,
      "ms": 2400,
      "subject": "Biology",
      "source": "abc123def456/cells.md"
    }
  ]
}
```

Field types match `apps/mobile/src/types.ts` (`Review` and `Batch`). `Review.source` is stored strictly as opaque metadata and is never interpreted as a filesystem path.

Response body:

```json
{
  "cursor": 12,
  "batches": [
    {
      "version": 1,
      "source": "abc123def456/cells.md",
      "subject": "Biology",
      "cards": []
    }
  ],
  "accepted": ["rev-1"],
  "removed": ["abc123def456/deleted.md"]
}
```

- `cursor`: Latest `Library` revision included in this page. Never regresses below the request cursor.
- `batches`: Non-missing `Batch` payloads from `Library.changes(cursor)`.
- `accepted`: Deduplicated list of review IDs durably recorded (newly inserted or idempotently matched).
- `removed`: Source names (not full batch objects) whose latest revision has `missing: true`.
- Response header `X-Sync-Has-More`: `"true"` if additional revisions remain after this page, `"false"` otherwise.

## Pagination & Retry Safety

1. Send `POST /v1/sync` with your last saved `cursor` and any unsent `reviews`.
2. Persist `accepted` acknowledgement and apply `batches` and `removed` locally, then save the returned `cursor`.
3. If `X-Sync-Has-More` is `"true"` (or if you prefer not to rely on headers, while `cursor` continues advancing), repeat with the new `cursor` and `reviews: []`.
4. If a request times out or drops, retry with the exact same `cursor` and `reviews`. Identical review IDs with identical payloads are accepted without duplicating rows, and the same change page is returned deterministically.

Pages are bounded by both item count (`--page-limit`, default `50`) and approximate serialized size (`2 MiB`), while always returning at least one item if any change exists so large batches never stall sync.

## Conflict Handling

Review receipt is atomic per request:

- Duplicate `id` with the **same** canonical payload (either within the same request or already in `sync.sqlite`) succeeds idempotently.
- Duplicate `id` with a **different** payload returns `409 Conflict` with:
  ```json
  {
    "detail": {
      "code": "review_conflict",
      "message": "Review event id conflicts with an existing record.",
      "ids": ["rev-1"]
    }
  }
  ```
- On `409`, the entire batch transaction is rolled back so no partial writes occur. Stored review payloads are never echoed back in error responses.

## HTTP Status Codes

| Status | Meaning |
| --- | --- |
| `200` | Reviews accepted (if any) and change page returned |
| `400` | Malformed `Content-Length` header |
| `401` | Missing, malformed, or invalid bearer token (all routes) |
| `404` | Route does not exist (authenticated requests only; docs disabled) |
| `405` | Method not allowed on `/v1/sync` (authenticated requests only) |
| `409` | Review event ID conflicts with existing or intra-batch payload |
| `413` | Request body exceeds `1 MiB` |
| `422` | Invalid payload, unknown field, negative/non-integer cursor, or bad `limit` |

## Contract Coordination Notes

- The JSON response intentionally matches `{cursor, batches, accepted, removed}` with no extra fields. Pagination continuation is signaled via `X-Sync-Has-More` (and clients may also loop until `cursor` stops advancing). If the mobile client prefers `hasMore: boolean` inside the JSON body, update both the contract in `apps/mobile/src/types.ts` and `pair.py` together.
- `removed` carries `source` name strings (`"<namespace>/<relative-path>"`), matching the pairing contract.
- `Review.source` is treated strictly as an opaque string label.
- `pair.py` does not modify `companion.py` or `library.sqlite`; review receipts live in `<state>/sync.sqlite`.
