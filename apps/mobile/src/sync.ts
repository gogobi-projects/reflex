import type { SQLiteDatabase } from 'expo-sqlite';
import {
  decide as engineDecide,
  ingest as engineIngest,
  snapshot as engineSnapshot,
} from './engine';
import { isRecord, validateBatch } from './engine/validation';
import type { Batch, Review, Snapshot, StudyCard } from './types';

export const SYNC_DB_NAME = 'sync.sqlite';
export const SYNC_PATH = '/v1/sync';
export const HAS_MORE_HEADER = 'X-Sync-Has-More';
export const MAX_EVENTS_PER_REQUEST = 100;
export const MAX_PULL_PAGES = 100;
export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 5_000;

export type SyncRequestBody = {
  cursor: number;
  reviews: Review[];
};

export type SyncResponse = {
  cursor: number;
  batches: Batch[];
  accepted: string[];
  removed: string[];
  hasMore?: boolean;
};

export type SyncServerState = {
  serverKey: string;
  cursor: number;
  acceptedIds: Set<string>;
  lastSyncAt: number | null;
};

export type SavedSyncServer = {
  serverKey: string;
  cursor: number;
  acceptedCount: number;
  lastSyncAt: number | null;
};

export type RemovedSourceGroup = {
  source: string;
  cards: StudyCard[];
};

export type SyncResult = {
  serverKey: string;
  cursor: number;
  requestsSent: number;
  reviewsSent: number;
  reviewsAccepted: number;
  batchesReceived: number;
  cardsChanged: number;
  removedSources: string[];
  removedGroups: RemovedSourceGroup[];
  syncedAt: number;
};

export type SyncFetchResponse = {
  ok: boolean;
  status: number;
  statusText?: string;
  redirected?: boolean;
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
  text?(): Promise<string>;
};

export type SyncFetchInit = {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  redirect: 'error';
  signal?: AbortSignal;
};

export type SyncFetch = (url: string, init: SyncFetchInit) => Promise<SyncFetchResponse>;

export type SyncEngine = {
  snapshot: () => Snapshot;
  ingest: (batch: Batch) => number;
  decide: (id: string, decision: 'archive') => void;
};

export type SyncErrorCode =
  | 'INVALID_URL'
  | 'INVALID_TOKEN'
  | 'INVALID_RESPONSE'
  | 'REDIRECT_BLOCKED'
  | 'AUTH_FAILED'
  | 'TLS_ERROR'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'HTTP_ERROR'
  | 'NETWORK_ERROR';

export class SyncError extends Error {
  readonly code: SyncErrorCode;
  readonly retryable: boolean;
  readonly status?: number;
  readonly partial?: Partial<SyncResult>;

  constructor(
    code: SyncErrorCode,
    message: string,
    options?: { retryable?: boolean; status?: number; partial?: Partial<SyncResult>; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'SyncError';
    this.code = code;
    this.retryable = options?.retryable ?? false;
    this.status = options?.status;
    this.partial = options?.partial;
  }
}

export type SyncOptions = {
  serverUrl: string;
  token: string;
  db?: SQLiteDatabase;
  engine?: SyncEngine;
  fetchFn?: SyncFetch;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  maxPullPages?: number;
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
};

const defaultEngine: SyncEngine = {
  snapshot: () => engineSnapshot(),
  ingest: (batch) => engineIngest(batch),
  decide: (id, decision) => engineDecide(id, decision),
};

let cachedSyncDb: SQLiteDatabase | null = null;

export function getDefaultSyncDb(): SQLiteDatabase {
  if (!cachedSyncDb) {
    // Lazy require keeps this module importable in Node tests without native Expo modules.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sqlite = require('expo-sqlite') as { openDatabaseSync: (name: string) => SQLiteDatabase };
    cachedSyncDb = sqlite.openDatabaseSync(SYNC_DB_NAME);
    initSyncDb(cachedSyncDb);
  }
  return cachedSyncDb;
}

function getDefaultFetch(): SyncFetch {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const expoFetch = require('expo/fetch') as { fetch: SyncFetch };
  return expoFetch.fetch;
}

export function initSyncDb(db: SQLiteDatabase): void {
  db.withTransactionSync(() => {
    db.execSync(`
      CREATE TABLE IF NOT EXISTS sync_servers (
        server_key TEXT PRIMARY KEY,
        cursor INTEGER NOT NULL DEFAULT 0,
        last_sync_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS sync_accepted_reviews (
        server_key TEXT NOT NULL,
        review_id TEXT NOT NULL,
        accepted_at INTEGER NOT NULL,
        PRIMARY KEY (server_key, review_id)
      );

      CREATE INDEX IF NOT EXISTS idx_sync_accepted_server
        ON sync_accepted_reviews(server_key);
    `);
  });
}

export function getServerState(db: SQLiteDatabase, serverKey: string): SyncServerState {
  const row = db.getFirstSync<{ cursor: number; last_sync_at: number | null }>(
    'SELECT cursor, last_sync_at FROM sync_servers WHERE server_key = ?',
    [serverKey],
  );
  const acceptedRows = db.getAllSync<{ review_id: string }>(
    'SELECT review_id FROM sync_accepted_reviews WHERE server_key = ?',
    [serverKey],
  );
  return {
    serverKey,
    cursor: row ? Number(row.cursor) : 0,
    acceptedIds: new Set(acceptedRows.map((r) => r.review_id)),
    lastSyncAt: row && row.last_sync_at !== null ? Number(row.last_sync_at) : null,
  };
}

export function listSavedServers(db: SQLiteDatabase): SavedSyncServer[] {
  const rows = db.getAllSync<{
    server_key: string;
    cursor: number;
    last_sync_at: number | null;
    accepted_count: number;
  }>(
    `SELECT
       s.server_key,
       s.cursor,
       s.last_sync_at,
       COUNT(a.review_id) AS accepted_count
     FROM sync_servers s
     LEFT JOIN sync_accepted_reviews a ON a.server_key = s.server_key
     GROUP BY s.server_key
     ORDER BY COALESCE(s.last_sync_at, 0) DESC, s.server_key ASC`,
    [],
  );
  return rows.map((r) => ({
    serverKey: r.server_key,
    cursor: Number(r.cursor),
    acceptedCount: Number(r.accepted_count),
    lastSyncAt: r.last_sync_at !== null ? Number(r.last_sync_at) : null,
  }));
}

export function saveServerProgress(
  db: SQLiteDatabase,
  serverKey: string,
  cursor: number,
  newAcceptedIds: string[],
  syncedAt: number,
): void {
  if (!Number.isSafeInteger(cursor) || cursor < 0) {
    throw new SyncError('INVALID_RESPONSE', 'Server returned an invalid sync cursor.');
  }
  db.withTransactionSync(() => {
    db.runSync(
      `INSERT INTO sync_servers (server_key, cursor, last_sync_at)
       VALUES (?, ?, ?)
       ON CONFLICT(server_key) DO UPDATE SET
         cursor = MAX(sync_servers.cursor, excluded.cursor),
         last_sync_at = excluded.last_sync_at`,
      [serverKey, cursor, syncedAt],
    );
    for (const reviewId of newAcceptedIds) {
      db.runSync(
        `INSERT OR IGNORE INTO sync_accepted_reviews (server_key, review_id, accepted_at)
         VALUES (?, ?, ?)`,
        [serverKey, reviewId, syncedAt],
      );
    }
  });
}

function isStrictPrivateIpv4(rawHost: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(rawHost);
  if (!match) return false;
  const parts = match.slice(1).map((octet) => {
    if (octet.length > 1 && octet.startsWith('0')) return -1;
    return Number(octet);
  });
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  // RFC 1918 private LAN space only: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isStrictPrivateIpv6(rawBracketedHost: string, canonicalHostname: string): boolean {
  if (!rawBracketedHost.startsWith('[') || !rawBracketedHost.endsWith(']')) return false;
  const rawInner = rawBracketedHost.slice(1, -1);
  // Reject zone IDs, embedded IPv4 (e.g. ::ffff:192.168.1.1), and non-hex characters.
  if (!rawInner || !/^[0-9a-fA-F:]+$/.test(rawInner)) return false;
  const normalized = canonicalHostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!normalized || normalized.includes('.') || normalized === '::' || normalized === '::1') {
    return false;
  }
  const firstGroup = normalized.split(':')[0];
  if (!firstGroup) return false;
  const value = Number.parseInt(firstGroup, 16);
  // RFC 4193 Unique Local Addresses: fc00::/7 (fc00..fdff)
  return Number.isFinite(value) && value >= 0xfc00 && value <= 0xfdff;
}

function extractRawAuthorityHost(trimmedUrl: string): string | null {
  const afterScheme = /^https:\/\/([^/?#]*)/i.exec(trimmedUrl);
  if (!afterScheme) return null;
  const authority = afterScheme[1];
  if (!authority) return null;
  if (authority.includes('@')) return null;
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx === -1) return null;
    const rest = authority.slice(closeIdx + 1);
    if (rest && !/^:\d+$/.test(rest)) return null;
    return authority.slice(0, closeIdx + 1);
  }
  const colonIdx = authority.indexOf(':');
  if (colonIdx === -1) return authority;
  if (authority.indexOf(':', colonIdx + 1) !== -1) return null;
  const port = authority.slice(colonIdx + 1);
  if (!/^\d+$/.test(port)) return null;
  return authority.slice(0, colonIdx);
}

/**
 * Validates and normalizes a LAN sync server origin.
 * Only HTTPS with a literal private LAN IP (RFC 1918 IPv4 or RFC 4193 IPv6 ULA) is permitted.
 */
export function validateSyncUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new SyncError('INVALID_URL', 'Enter your sync server HTTPS address.');
  }
  if (!/^https:\/\//i.test(trimmed)) {
    throw new SyncError('INVALID_URL', 'Sync server must use https://.');
  }
  const rawHost = extractRawAuthorityHost(trimmed);
  if (!rawHost) {
    throw new SyncError('INVALID_URL', 'Use an HTTPS address without credentials (e.g. https://192.168.1.10:8443).');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SyncError('INVALID_URL', 'Enter a valid HTTPS LAN IP address.');
  }

  if (parsed.protocol !== 'https:') {
    throw new SyncError('INVALID_URL', 'Sync server must use https://.');
  }
  if (parsed.username || parsed.password) {
    throw new SyncError('INVALID_URL', 'Do not include credentials in the server URL.');
  }
  if (parsed.search || parsed.hash) {
    throw new SyncError('INVALID_URL', 'Remove query parameters and fragments from the server URL.');
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new SyncError('INVALID_URL', 'Enter only the server origin (no path), e.g. https://192.168.1.10:8443.');
  }
  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new SyncError('INVALID_URL', 'Server port must be between 1 and 65535.');
    }
  }

  const isPrivateV4 = isStrictPrivateIpv4(rawHost) && isStrictPrivateIpv4(parsed.hostname);
  const isPrivateV6 = isStrictPrivateIpv6(rawHost, parsed.hostname);
  if (!isPrivateV4 && !isPrivateV6) {
    throw new SyncError(
      'INVALID_URL',
      'Only private LAN IP addresses are allowed (10.x.x.x, 172.16–31.x.x, 192.168.x.x, or fc00::/7).',
    );
  }

  return parsed.origin;
}

export function validateBearerToken(rawToken: string): string {
  const token = rawToken.trim();
  if (!token) {
    throw new SyncError('INVALID_TOKEN', 'Enter your session bearer token.');
  }
  if (!/^[\x21-\x7e]+$/.test(token)) {
    throw new SyncError('INVALID_TOKEN', 'Bearer token cannot contain spaces or control characters.');
  }
  return token;
}

function sanitizeMessage(message: string, secret: string): string {
  if (!secret) return message;
  return message.split(secret).join('[redacted]');
}

function validateStrictBatch(raw: unknown): Batch {
  const normalized = validateBatch(raw as Batch);
  for (let i = 0; i < normalized.cards.length; i += 1) {
    const mask = normalized.cards[i].mask;
    if (
      mask &&
      (mask.x < 0 ||
        mask.y < 0 ||
        mask.width <= 0 ||
        mask.height <= 0 ||
        mask.x + mask.width > 1.001 ||
        mask.y + mask.height > 1.001)
    ) {
      throw new SyncError(
        'INVALID_RESPONSE',
        `Batch "${normalized.source}" card ${i + 1} has out-of-bounds mask coordinates.`,
      );
    }
  }
  // Always strip `complete` so remote sync merges and never archives missing cards without UI consent.
  return {
    version: 1,
    source: normalized.source,
    subject: normalized.subject,
    cards: normalized.cards,
  };
}

function validateStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    throw new SyncError('INVALID_RESPONSE', `Invalid sync response: "${field}" must be an array.`);
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new SyncError(
        'INVALID_RESPONSE',
        `Invalid sync response: "${field}" entries must be non-empty strings.`,
      );
    }
    const clean = item.trim();
    if (!seen.has(clean)) {
      seen.add(clean);
      result.push(clean);
    }
  }
  return result;
}

function parseHasMore(rawHasMore: unknown, headerValue: string | null | undefined): boolean {
  if (rawHasMore !== undefined) {
    if (typeof rawHasMore !== 'boolean') {
      throw new SyncError('INVALID_RESPONSE', 'Invalid sync response: "hasMore" must be a boolean.');
    }
    return rawHasMore;
  }
  if (headerValue === null || headerValue === undefined) {
    return false;
  }
  const normalized = headerValue.trim().toLowerCase();
  if (!normalized || normalized === 'false') return false;
  if (normalized === 'true') return true;
  throw new SyncError(
    'INVALID_RESPONSE',
    `Invalid ${HAS_MORE_HEADER} header value: expected "true" or "false".`,
  );
}

export function validateSyncResponse(
  raw: unknown,
  currentCursor: number,
  headerHasMore?: string | null,
): SyncResponse {
  if (!isRecord(raw)) {
    throw new SyncError('INVALID_RESPONSE', 'Invalid sync response: expected a JSON object.');
  }
  const { cursor, batches, accepted, removed, hasMore } = raw;
  if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 0) {
    throw new SyncError('INVALID_RESPONSE', 'Invalid sync response: "cursor" must be a non-negative integer.');
  }
  if (cursor < currentCursor) {
    throw new SyncError(
      'INVALID_RESPONSE',
      'Server returned an older sync cursor than this device already has.',
    );
  }
  if (!Array.isArray(batches)) {
    throw new SyncError('INVALID_RESPONSE', 'Invalid sync response: "batches" must be an array.');
  }

  let validatedBatches: Batch[];
  try {
    validatedBatches = batches.map((b) => validateStrictBatch(b));
  } catch (e) {
    if (e instanceof SyncError) throw e;
    const msg = e instanceof Error ? e.message : 'Batch failed validation.';
    throw new SyncError('INVALID_RESPONSE', `Invalid batch in sync response: ${msg}`, { cause: e });
  }

  return {
    cursor,
    batches: validatedBatches,
    accepted: validateStringArray(accepted, 'accepted'),
    removed: validateStringArray(removed, 'removed'),
    hasMore: parseHasMore(hasMore, headerHasMore),
  };
}

export function findRemovableCards(
  snap: Snapshot,
  removedSources: string[],
): RemovedSourceGroup[] {
  if (removedSources.length === 0) return [];
  const targets = new Set(removedSources.map((s) => s.trim()).filter(Boolean));
  const grouped = new Map<string, StudyCard[]>();
  const allCandidates = [...snap.cards, ...snap.pending];
  for (const card of allCandidates) {
    const src = card.source.trim();
    if (!targets.has(src)) continue;
    const list = grouped.get(src);
    if (list) list.push(card);
    else grouped.set(src, [card]);
  }
  const groups: RemovedSourceGroup[] = [];
  for (const [source, cards] of grouped) {
    if (cards.length > 0) {
      groups.push({ source, cards });
    }
  }
  return groups.sort((a, b) => a.source.localeCompare(b.source));
}

/**
 * Archives active and pending cards belonging to the confirmed removed sources.
 * Uses engine.decide(id, 'archive') so actions are reversible and reviews are never deleted.
 */
export function archiveRemovedSources(
  sources: string[],
  engine: SyncEngine = defaultEngine,
): { archivedCount: number; archivedIds: string[] } {
  const groups = findRemovableCards(engine.snapshot(), sources);
  const archivedIds: string[] = [];
  for (const group of groups) {
    for (const card of group.cards) {
      engine.decide(card.id, 'archive');
      archivedIds.push(card.id);
    }
  }
  return { archivedCount: archivedIds.length, archivedIds };
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new SyncError('ABORTED', 'Sync canceled.'));
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new SyncError('ABORTED', 'Sync canceled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function classifyFetchError(error: unknown, timedOut: boolean, externalAborted: boolean, secret: string): SyncError {
  if (error instanceof SyncError) return error;
  if (externalAborted) {
    return new SyncError('ABORTED', 'Sync canceled.', { retryable: false, cause: error });
  }
  if (timedOut) {
    return new SyncError('TIMEOUT', 'Sync request timed out.', { retryable: true, cause: error });
  }
  const rawMessage = error instanceof Error ? error.message : String(error);
  const message = sanitizeMessage(rawMessage, secret);
  const lower = message.toLowerCase();
  const name = error instanceof Error ? error.name.toLowerCase() : '';

  if (lower.includes('redirect')) {
    return new SyncError(
      'REDIRECT_BLOCKED',
      'Server tried to redirect the sync request. Redirects are blocked for security.',
      { retryable: false, cause: error },
    );
  }
  if (
    lower.includes('certificate') ||
    lower.includes('cert_') ||
    lower.includes('ssl') ||
    lower.includes('tls') ||
    lower.includes('handshake') ||
    lower.includes('trust') ||
    lower.includes('pkix')
  ) {
    return new SyncError(
      'TLS_ERROR',
      'Could not verify the server HTTPS certificate. Use a trusted certificate.',
      { retryable: false, cause: error },
    );
  }
  if (name === 'aborterror' || lower.includes('timed out') || lower.includes('timeout')) {
    return new SyncError('TIMEOUT', 'Sync request timed out.', { retryable: true, cause: error });
  }
  return new SyncError(
    'NETWORK_ERROR',
    `Could not reach the sync server (${message || 'network error'}).`,
    { retryable: true, cause: error },
  );
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function postSyncChunkWithRetry(
  endpoint: string,
  token: string,
  body: SyncRequestBody,
  config: {
    fetchFn: SyncFetch;
    timeoutMs: number;
    maxRetries: number;
    retryDelayMs: number;
    signal?: AbortSignal;
    sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  },
): Promise<SyncResponse> {
  const payload = JSON.stringify(body);
  let lastError: SyncError | null = null;

  for (let attempt = 0; attempt <= config.maxRetries; attempt += 1) {
    if (config.signal?.aborted) {
      throw new SyncError('ABORTED', 'Sync canceled.');
    }

    const controller = new AbortController();
    let timedOut = false;
    let externalAborted = false;

    const onExternalAbort = () => {
      externalAborted = true;
      controller.abort();
    };
    if (config.signal) {
      config.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, config.timeoutMs);

    try {
      const response = await config.fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: payload,
        redirect: 'error',
        signal: controller.signal,
      });

      if (response.redirected === true || (response.status >= 300 && response.status < 400)) {
        throw new SyncError(
          'REDIRECT_BLOCKED',
          'Server tried to redirect the sync request. Redirects are blocked for security.',
          { retryable: false, status: response.status },
        );
      }

      if (response.status === 401 || response.status === 403) {
        throw new SyncError(
          'AUTH_FAILED',
          'Authentication failed. Check your session bearer token.',
          { retryable: false, status: response.status },
        );
      }

      if (!response.ok) {
        const retryable = isRetryableStatus(response.status);
        throw new SyncError(
          'HTTP_ERROR',
          `Sync server returned HTTP ${response.status}.`,
          { retryable, status: response.status },
        );
      }

      let rawJson: unknown;
      try {
        rawJson = await response.json();
      } catch (e) {
        if (timedOut || externalAborted) {
          throw classifyFetchError(e, timedOut, externalAborted, token);
        }
        throw new SyncError(
          'INVALID_RESPONSE',
          'Sync server returned invalid JSON.',
          { retryable: false, cause: e },
        );
      }

      const headerHasMore = response.headers?.get(HAS_MORE_HEADER.toLowerCase()) ?? response.headers?.get(HAS_MORE_HEADER) ?? null;
      return validateSyncResponse(rawJson, body.cursor, headerHasMore);
    } catch (err) {
      const classified = classifyFetchError(err, timedOut, externalAborted, token);
      lastError = classified;
      if (!classified.retryable || attempt >= config.maxRetries) {
        throw classified;
      }
    } finally {
      clearTimeout(timer);
      if (config.signal) {
        config.signal.removeEventListener('abort', onExternalAbort);
      }
    }

    const delay = Math.min(config.retryDelayMs * Math.pow(2, attempt), MAX_RETRY_DELAY_MS);
    if (delay > 0) {
      await config.sleep(delay, config.signal);
    }
  }

  throw lastError ?? new SyncError('NETWORK_ERROR', 'Sync failed.');
}

function buildReviewChunks(reviews: Review[], acceptedIds: Set<string>): Review[][] {
  const unsent = reviews
    .filter((r) => !acceptedIds.has(r.id))
    .slice()
    .sort((a, b) => (a.at !== b.at ? a.at - b.at : a.id.localeCompare(b.id)));

  if (unsent.length === 0) {
    return [[]];
  }
  const chunks: Review[][] = [];
  for (let i = 0; i < unsent.length; i += MAX_EVENTS_PER_REQUEST) {
    chunks.push(unsent.slice(i, i + MAX_EVENTS_PER_REQUEST));
  }
  return chunks;
}

export async function syncNow(options: SyncOptions): Promise<SyncResult> {
  const serverKey = validateSyncUrl(options.serverUrl);
  const token = validateBearerToken(options.token);
  const db = options.db ?? getDefaultSyncDb();
  const engine = options.engine ?? defaultEngine;
  const fetchFn = options.fetchFn ?? getDefaultFetch();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES));
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
  const maxPullPages = Math.max(0, Math.floor(options.maxPullPages ?? MAX_PULL_PAGES));
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;

  initSyncDb(db);

  const endpoint = `${serverKey}${SYNC_PATH}`;
  const state = getServerState(db, serverKey);
  const initialSnapshot = engine.snapshot();
  const chunks = buildReviewChunks(initialSnapshot.reviews, state.acceptedIds);

  let cursor = state.cursor;
  let requestsSent = 0;
  let reviewsSent = 0;
  let reviewsAccepted = 0;
  let batchesReceived = 0;
  let cardsChanged = 0;
  const removedSet = new Set<string>();
  let syncedAt = state.lastSyncAt ?? now();
  let hasMore = false;

  const sendAndApply = async (chunk: Review[]): Promise<SyncResponse> => {
    const sentIds = new Set(chunk.map((r) => r.id));
    let response: SyncResponse;
    try {
      response = await postSyncChunkWithRetry(
        endpoint,
        token,
        { cursor, reviews: chunk },
        {
          fetchFn,
          timeoutMs,
          maxRetries,
          retryDelayMs,
          signal: options.signal,
          sleep,
        },
      );
    } catch (err) {
      const partial: Partial<SyncResult> = {
        serverKey,
        cursor,
        requestsSent,
        reviewsSent,
        reviewsAccepted,
        batchesReceived,
        cardsChanged,
        removedSources: [...removedSet],
      };
      if (err instanceof SyncError) {
        throw new SyncError(err.code, sanitizeMessage(err.message, token), {
          retryable: err.retryable,
          status: err.status,
          partial,
          cause: err,
        });
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new SyncError('NETWORK_ERROR', sanitizeMessage(msg, token), { partial, cause: err });
    }

    requestsSent += 1;
    reviewsSent += chunk.length;

    const acceptedFromChunk = response.accepted.filter((id) => sentIds.has(id));
    for (const batch of response.batches) {
      cardsChanged += engine.ingest(batch);
    }
    batchesReceived += response.batches.length;

    for (const source of response.removed) {
      removedSet.add(source);
    }

    cursor = response.cursor;
    syncedAt = now();
    saveServerProgress(db, serverKey, cursor, acceptedFromChunk, syncedAt);
    reviewsAccepted += acceptedFromChunk.length;
    return response;
  };

  for (const chunk of chunks) {
    const response = await sendAndApply(chunk);
    hasMore = response.hasMore === true;
  }

  let pullPages = 0;
  while (hasMore && pullPages < maxPullPages) {
    const prevCursor = cursor;
    const response = await sendAndApply([]);
    pullPages += 1;
    hasMore = response.hasMore === true;
    if (cursor <= prevCursor) {
      break;
    }
  }

  const removedSources = [...removedSet];
  const latestSnapshot = engine.snapshot();
  const removedGroups = findRemovableCards(latestSnapshot, removedSources);

  return {
    serverKey,
    cursor,
    requestsSent,
    reviewsSent,
    reviewsAccepted,
    batchesReceived,
    cardsChanged,
    removedSources,
    removedGroups,
    syncedAt,
  };
}
