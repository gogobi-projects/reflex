import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { decide, ingest, init, act, snapshot } from './engine';
import { createSqliteAdapter, type TestSqliteAdapter } from './engine/__tests__/sqlite-adapter';
import {
  MAX_EVENTS_PER_REQUEST,
  SyncError,
  archiveRemovedSources,
  findRemovableCards,
  getServerState,
  initSyncDb,
  listSavedServers,
  syncNow,
  validateBearerToken,
  validateSyncResponse,
  validateSyncUrl,
  type SyncFetchInit,
  type SyncFetchResponse,
} from './sync';
import type { Batch, Draft } from './types';

const BASE_TIME = Date.parse('2026-06-15T10:00:00.000Z');
const TEST_TOKEN = 'secret-session-bearer-token-1234567890';
const SERVER_A = 'https://192.168.1.10:8443';
const SERVER_B = 'https://10.0.0.25:9443';

const originalDateNow = Date.now;
let fakeNow = BASE_TIME;
let studyAdapter: TestSqliteAdapter;
let syncAdapter: TestSqliteAdapter;

function setNow(ms: number): void {
  fakeNow = ms;
  Date.now = () => fakeNow;
}

function makeDraft(index: number, overrides?: Partial<Draft>): Draft {
  return {
    key: `card-${index}`,
    question: `Question ${index}?`,
    answer: `Answer ${index}`,
    excerpt: `Excerpt for card ${index}.`,
    location: `page:${index}`,
    generator: 'test-gen',
    confidence: 0.9,
    ...overrides,
  };
}

function makeBatch(source: string, subject: string, cards: Draft[]): Batch {
  return { version: 1, source, subject, cards };
}

function jsonResponse(
  body: unknown,
  init?: { status?: number; redirected?: boolean; ok?: boolean },
): SyncFetchResponse {
  const status = init?.status ?? 200;
  return {
    ok: init?.ok ?? (status >= 200 && status < 300),
    status,
    redirected: init?.redirected ?? false,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function seedReviews(count: number, source = 'seed.md', subject = 'Biology'): void {
  const cards = Array.from({ length: count }, (_, i) => makeDraft(i + 1));
  ingest(makeBatch(source, subject, cards));
  const snap = snapshot();
  for (const card of snap.cards) {
    setNow(fakeNow + 1000);
    act(card.id, 'good', 850);
  }
}

beforeEach(() => {
  setNow(BASE_TIME);
  studyAdapter = createSqliteAdapter(':memory:');
  syncAdapter = createSqliteAdapter(':memory:');
  init(studyAdapter.db);
  initSyncDb(syncAdapter.db);
});

afterEach(() => {
  Date.now = originalDateNow;
  studyAdapter.close();
  syncAdapter.close();
});

describe('LAN sync URL and token validation', () => {
  it('accepts HTTPS private LAN IPv4 (RFC 1918) and IPv6 ULA (RFC 4193) origins', () => {
    assert.equal(validateSyncUrl('https://10.0.0.5'), 'https://10.0.0.5');
    assert.equal(validateSyncUrl('https://10.255.255.1:8443/'), 'https://10.255.255.1:8443');
    assert.equal(validateSyncUrl('https://172.16.0.1:443'), 'https://172.16.0.1');
    assert.equal(validateSyncUrl('https://172.31.255.254:9443'), 'https://172.31.255.254:9443');
    assert.equal(validateSyncUrl('https://192.168.1.42:8443/'), 'https://192.168.1.42:8443');
    assert.equal(validateSyncUrl('https://[FD00::1]:8443'), 'https://[fd00::1]:8443');
    assert.equal(validateSyncUrl('https://[fc00::abcd]'), 'https://[fc00::abcd]');
  });

  it('rejects non-HTTPS, public IPs, loopback, link-local, hostnames, paths, creds, and odd encodings', () => {
    const rejected = [
      '',
      '   ',
      'http://192.168.1.10:8443',
      'ws://192.168.1.10:8443',
      'https://8.8.8.8:8443',
      'https://1.1.1.1',
      'https://172.15.255.255:8443',
      'https://172.32.0.1:8443',
      'https://192.169.0.1:8443',
      'https://100.64.0.1:8443',
      'https://127.0.0.1:8443',
      'https://[::1]:8443',
      'https://169.254.169.254',
      'https://[fe80::1]:8443',
      'https://0.0.0.0:8443',
      'https://[::ffff:192.168.1.1]:8443',
      'https://[::ffff:8.8.8.8]:8443',
      'https://[fd00::1%25eth0]:8443',
      'https://localhost:8443',
      'https://desktop.local:8443',
      'https://example.com',
      'https://user:pass@192.168.1.10:8443',
      'https://192.168.1.10:8443/v1/sync',
      'https://192.168.1.10:8443?foo=bar',
      'https://192.168.1.10:8443#frag',
      'https://192.168.1.10:0',
      'https://192.168.1.10:99999',
      'https://0xc0a8010a:8443',
      'https://3232235786:8443',
      'https://192.168.01.10:8443',
    ];
    for (const url of rejected) {
      assert.throws(
        () => validateSyncUrl(url),
        (err: unknown) => err instanceof SyncError && err.code === 'INVALID_URL',
        `expected rejection for ${JSON.stringify(url)}`,
      );
    }
  });

  it('validates session bearer tokens without accepting whitespace or control chars', () => {
    assert.equal(validateBearerToken(`  ${TEST_TOKEN}  `), TEST_TOKEN);
    for (const bad of ['', '   ', 'has space', 'line\nbreak', 'tab\there', 'non-ascii-é']) {
      assert.throws(
        () => validateBearerToken(bad),
        (err: unknown) => err instanceof SyncError && err.code === 'INVALID_TOKEN',
        `expected rejection for token ${JSON.stringify(bad)}`,
      );
    }
  });
});

describe('sync security, redirects, timeouts, and retries', () => {
  it('passes redirect:error and blocks 3xx / redirected responses without retrying', async () => {
    const calls: SyncFetchInit[] = [];
    await assert.rejects(
      () =>
        syncNow({
          serverUrl: SERVER_A,
          token: TEST_TOKEN,
          db: syncAdapter.db,
          retryDelayMs: 0,
          sleep: async () => {},
          fetchFn: async (_url, init) => {
            calls.push(init);
            return jsonResponse({}, { status: 302 });
          },
        }),
      (err: unknown) => err instanceof SyncError && err.code === 'REDIRECT_BLOCKED',
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].redirect, 'error');

    let redirectedCalls = 0;
    await assert.rejects(
      () =>
        syncNow({
          serverUrl: SERVER_A,
          token: TEST_TOKEN,
          db: syncAdapter.db,
          retryDelayMs: 0,
          sleep: async () => {},
          fetchFn: async () => {
            redirectedCalls += 1;
            return jsonResponse({ cursor: 0, batches: [], accepted: [], removed: [] }, { redirected: true });
          },
        }),
      (err: unknown) => err instanceof SyncError && err.code === 'REDIRECT_BLOCKED',
    );
    assert.equal(redirectedCalls, 1);

    let thrownRedirectCalls = 0;
    await assert.rejects(
      () =>
        syncNow({
          serverUrl: SERVER_A,
          token: TEST_TOKEN,
          db: syncAdapter.db,
          retryDelayMs: 0,
          sleep: async () => {},
          fetchFn: async () => {
            thrownRedirectCalls += 1;
            throw new TypeError('Request failed: redirect mode is set to error');
          },
        }),
      (err: unknown) => err instanceof SyncError && err.code === 'REDIRECT_BLOCKED',
    );
    assert.equal(thrownRedirectCalls, 1);
  });

  it('retries transient HTTP and network failures with exponential backoff and succeeds', async () => {
    const delays: number[] = [];
    let attempt = 0;
    const result = await syncNow({
      serverUrl: SERVER_A,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      maxRetries: 2,
      retryDelayMs: 100,
      sleep: async (ms) => {
        delays.push(ms);
      },
      fetchFn: async () => {
        attempt += 1;
        if (attempt === 1) return jsonResponse({ error: 'busy' }, { status: 503 });
        if (attempt === 2) throw new Error('temporary disconnect');
        return jsonResponse({ cursor: 3, batches: [], accepted: [], removed: [] });
      },
    });
    assert.equal(attempt, 3);
    assert.deepEqual(delays, [100, 200]);
    assert.equal(result.cursor, 3);
  });

  it('does not retry auth failures, TLS errors, or client errors, and never leaks the token', async () => {
    let authCalls = 0;
    await assert.rejects(
      () =>
        syncNow({
          serverUrl: SERVER_A,
          token: TEST_TOKEN,
          db: syncAdapter.db,
          sleep: async () => {},
          fetchFn: async () => {
            authCalls += 1;
            return jsonResponse({ error: TEST_TOKEN }, { status: 401 });
          },
        }),
      (err: unknown) =>
        err instanceof SyncError &&
        err.code === 'AUTH_FAILED' &&
        !err.message.includes(TEST_TOKEN),
    );
    assert.equal(authCalls, 1);

    let tlsCalls = 0;
    await assert.rejects(
      () =>
        syncNow({
          serverUrl: SERVER_A,
          token: TEST_TOKEN,
          db: syncAdapter.db,
          sleep: async () => {},
          fetchFn: async () => {
            tlsCalls += 1;
            throw new Error(`SSL certificate untrusted for ${TEST_TOKEN}`);
          },
        }),
      (err: unknown) =>
        err instanceof SyncError &&
        err.code === 'TLS_ERROR' &&
        !err.message.includes(TEST_TOKEN),
    );
    assert.equal(tlsCalls, 1);
  });

  it('aborts slow requests on timeout and respects external abort signal without retrying', async () => {
    let timeoutAttempts = 0;
    await assert.rejects(
      () =>
        syncNow({
          serverUrl: SERVER_A,
          token: TEST_TOKEN,
          db: syncAdapter.db,
          timeoutMs: 25,
          maxRetries: 1,
          retryDelayMs: 0,
          sleep: async () => {},
          fetchFn: async (_url, init) => {
            timeoutAttempts += 1;
            return new Promise<SyncFetchResponse>((_resolve, reject) => {
              init.signal?.addEventListener('abort', () => {
                reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
              });
            });
          },
        }),
      (err: unknown) => err instanceof SyncError && err.code === 'TIMEOUT',
    );
    assert.equal(timeoutAttempts, 2);

    const external = new AbortController();
    let abortAttempts = 0;
    await assert.rejects(
      () =>
        syncNow({
          serverUrl: SERVER_A,
          token: TEST_TOKEN,
          db: syncAdapter.db,
          timeoutMs: 5_000,
          maxRetries: 2,
          signal: external.signal,
          sleep: async () => {},
          fetchFn: async (_url, init) => {
            abortAttempts += 1;
            return new Promise<SyncFetchResponse>((_resolve, reject) => {
              init.signal?.addEventListener('abort', () => {
                reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
              });
              setTimeout(() => external.abort(), 10);
            });
          },
        }),
      (err: unknown) => err instanceof SyncError && err.code === 'ABORTED',
    );
    assert.equal(abortAttempts, 1);
  });

  it('never persists bearer credentials anywhere in sync.sqlite', async () => {
    seedReviews(2);
    await syncNow({
      serverUrl: SERVER_A,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body) as { cursor: number; reviews: Array<{ id: string }> };
        return jsonResponse({
          cursor: 1,
          batches: [],
          accepted: body.reviews.map((r) => r.id),
          removed: [],
        });
      },
    });

    const servers = syncAdapter.raw.prepare('SELECT * FROM sync_servers').all();
    const accepted = syncAdapter.raw.prepare('SELECT * FROM sync_accepted_reviews').all();
    const serialized = JSON.stringify({ servers, accepted });
    assert.ok(!serialized.includes(TEST_TOKEN));
    assert.ok(!serialized.toLowerCase().includes('bearer'));
    const columns = syncAdapter.raw
      .prepare('PRAGMA table_info(sync_servers)')
      .all()
      .map((c) => String((c as { name: string }).name));
    assert.deepEqual(columns, ['server_key', 'cursor', 'last_sync_at']);
  });
});

describe('chunking, per-server cursors, validation, and ingestion', () => {
  it('sends at most 100 review events per POST /v1/sync request and tracks per-server state', async () => {
    seedReviews(235);
    const totalReviews = snapshot().reviews.length;
    assert.equal(totalReviews, 235);

    const requestSizes: number[] = [];
    const seenUrls: string[] = [];
    const seenCursors: number[] = [];
    const seenAuth: string[] = [];

    const first = await syncNow({
      serverUrl: `${SERVER_A}/`,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      fetchFn: async (url, init) => {
        seenUrls.push(url);
        seenAuth.push(init.headers.Authorization);
        assert.equal(init.method, 'POST');
        assert.equal(init.redirect, 'error');
        const body = JSON.parse(init.body) as { cursor: number; reviews: Array<{ id: string }> };
        requestSizes.push(body.reviews.length);
        seenCursors.push(body.cursor);
        assert.ok(body.reviews.length <= MAX_EVENTS_PER_REQUEST);
        return jsonResponse({
          cursor: body.cursor + 10,
          batches: [],
          accepted: body.reviews.map((r) => r.id),
          removed: [],
        });
      },
    });

    assert.deepEqual(requestSizes, [100, 100, 35]);
    assert.deepEqual(seenCursors, [0, 10, 20]);
    assert.ok(seenUrls.every((u) => u === `${SERVER_A}/v1/sync`));
    assert.ok(seenAuth.every((a) => a === `Bearer ${TEST_TOKEN}`));
    assert.equal(first.cursor, 30);
    assert.equal(first.reviewsSent, 235);
    assert.equal(first.reviewsAccepted, 235);

    // Subsequent sync sends 0 reviews to pull changes from cursor 30
    const pullSizes: number[] = [];
    await syncNow({
      serverUrl: SERVER_A,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body) as { cursor: number; reviews: Array<{ id: string }> };
        assert.equal(body.cursor, 30);
        pullSizes.push(body.reviews.length);
        return jsonResponse({ cursor: 30, batches: [], accepted: [], removed: [] });
      },
    });
    assert.deepEqual(pullSizes, [0]);

    // A second server maintains its own independent cursor and accepted review IDs
    const serverBSizes: number[] = [];
    await syncNow({
      serverUrl: SERVER_B,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body) as { cursor: number; reviews: Array<{ id: string }> };
        serverBSizes.push(body.reviews.length);
        return jsonResponse({
          cursor: body.cursor + 1,
          batches: [],
          accepted: body.reviews.map((r) => r.id),
          removed: [],
        });
      },
    });
    assert.deepEqual(serverBSizes, [100, 100, 35]);

    const saved = listSavedServers(syncAdapter.db);
    assert.equal(saved.length, 2);
    assert.equal(getServerState(syncAdapter.db, SERVER_A).cursor, 30);
    assert.equal(getServerState(syncAdapter.db, SERVER_B).cursor, 3);
  });

  it('tracks partial acceptance and ignores spoofed accepted ids', async () => {
    seedReviews(5);
    const first = await syncNow({
      serverUrl: SERVER_A,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body) as { cursor: number; reviews: Array<{ id: string }> };
        const subset = body.reviews.slice(0, 3).map((r) => r.id);
        return jsonResponse({
          cursor: 2,
          batches: [],
          accepted: [...subset, 'spoofed-id-not-sent'],
          removed: [],
        });
      },
    });
    assert.equal(first.reviewsAccepted, 3);
    assert.equal(getServerState(syncAdapter.db, SERVER_A).acceptedIds.size, 3);
    assert.ok(!getServerState(syncAdapter.db, SERVER_A).acceptedIds.has('spoofed-id-not-sent'));

    let resentCount = 0;
    const second = await syncNow({
      serverUrl: SERVER_A,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body) as { cursor: number; reviews: Array<{ id: string }> };
        resentCount = body.reviews.length;
        return jsonResponse({
          cursor: 3,
          batches: [],
          accepted: body.reviews.map((r) => r.id),
          removed: [],
        });
      },
    });
    assert.equal(resentCount, 2);
    assert.equal(second.reviewsAccepted, 2);
    assert.equal(getServerState(syncAdapter.db, SERVER_A).acceptedIds.size, 5);
  });

  it('preserves chunk 1 progress when chunk 2 fails and resumes cleanly on retry', async () => {
    seedReviews(120);
    let call = 0;
    await assert.rejects(
      () =>
        syncNow({
          serverUrl: SERVER_A,
          token: TEST_TOKEN,
          db: syncAdapter.db,
          maxRetries: 0,
          fetchFn: async (_url, init) => {
            call += 1;
            const body = JSON.parse(init.body) as { cursor: number; reviews: Array<{ id: string }> };
            if (call === 1) {
              return jsonResponse({
                cursor: 5,
                batches: [makeBatch('synced-ch1.md', 'Physics', [makeDraft(500)])],
                accepted: body.reviews.map((r) => r.id),
                removed: [],
              });
            }
            return jsonResponse({ error: 'down' }, { status: 500 });
          },
        }),
      (err: unknown) => err instanceof SyncError && err.partial?.reviewsAccepted === 100 && err.partial?.cursor === 5,
    );

    assert.equal(getServerState(syncAdapter.db, SERVER_A).cursor, 5);
    assert.equal(getServerState(syncAdapter.db, SERVER_A).acceptedIds.size, 100);
    assert.ok(snapshot().cards.some((c) => c.source === 'synced-ch1.md'));

    // Next sync resumes with the remaining 20 reviews from cursor 5
    const resumed = await syncNow({
      serverUrl: SERVER_A,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body) as { cursor: number; reviews: Array<{ id: string }> };
        assert.equal(body.cursor, 5);
        assert.equal(body.reviews.length, 20);
        return jsonResponse({
          cursor: 6,
          batches: [],
          accepted: body.reviews.map((r) => r.id),
          removed: [],
        });
      },
    });
    assert.equal(resumed.cursor, 6);
    assert.equal(resumed.reviewsAccepted, 20);
    assert.equal(getServerState(syncAdapter.db, SERVER_A).acceptedIds.size, 120);
  });

  it('supports paginated responses via X-Sync-Has-More header and body hasMore with loop guard', async () => {
    const seenCursors: number[] = [];
    const headerRes = await syncNow({
      serverUrl: SERVER_A,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body) as { cursor: number; reviews: unknown[] };
        seenCursors.push(body.cursor);
        if (body.cursor === 0) {
          return {
            ok: true,
            status: 200,
            headers: { get: (n) => (n.toLowerCase() === 'x-sync-has-more' ? 'true' : null) },
            json: async () => ({
              cursor: 2,
              batches: [makeBatch('page1.md', 'Biology', [makeDraft(901)])],
              accepted: [],
              removed: [],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: (n) => (n.toLowerCase() === 'x-sync-has-more' ? 'false' : null) },
          json: async () => ({
            cursor: 4,
            batches: [makeBatch('page2.md', 'Biology', [makeDraft(902)])],
            accepted: [],
            removed: [],
          }),
        };
      },
    });
    assert.deepEqual(seenCursors, [0, 2]);
    assert.equal(headerRes.requestsSent, 2);
    assert.equal(headerRes.batchesReceived, 2);
    assert.equal(headerRes.cursor, 4);
    assert.ok(snapshot().cards.some((c) => c.source === 'page1.md'));
    assert.ok(snapshot().cards.some((c) => c.source === 'page2.md'));

    // Body hasMore:true with non-advancing cursor stops cleanly instead of looping forever.
    let stalledCalls = 0;
    const stalledRes = await syncNow({
      serverUrl: SERVER_A,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      fetchFn: async () => {
        stalledCalls += 1;
        return jsonResponse({
          cursor: 4,
          batches: [],
          accepted: [],
          removed: [],
          hasMore: true,
        });
      },
    });
    assert.equal(stalledCalls, 2);
    assert.equal(stalledRes.cursor, 4);

    assert.throws(
      () => validateSyncResponse({ cursor: 4, batches: [], accepted: [], removed: [], hasMore: 'yes' }, 4),
      (err: unknown) => err instanceof SyncError && err.code === 'INVALID_RESPONSE',
    );
    assert.throws(
      () => validateSyncResponse({ cursor: 4, batches: [], accepted: [], removed: [] }, 4, 'maybe'),
      (err: unknown) => err instanceof SyncError && err.code === 'INVALID_RESPONSE',
    );
  });

  it('rejects malformed responses and cursor rollbacks without advancing state', async () => {
    assert.throws(
      () => validateSyncResponse({ cursor: 2, batches: [], accepted: [], removed: [] }, 5),
      (err: unknown) => err instanceof SyncError && err.code === 'INVALID_RESPONSE',
    );
    assert.throws(
      () =>
        validateSyncResponse(
          {
            cursor: 1,
            batches: [{ version: 2, source: 'x', subject: 'y', cards: [] }],
            accepted: [],
            removed: [],
          },
          0,
        ),
      (err: unknown) => err instanceof SyncError && err.code === 'INVALID_RESPONSE',
    );
    assert.throws(
      () =>
        validateSyncResponse(
          {
            cursor: 1,
            batches: [
              makeBatch('mask.md', 'Anatomy', [
                makeDraft(1, { image: 'data:image/png;base64,iVBORw0KGgo=', mask: { x: 0.9, y: 0.1, width: 0.5, height: 0.2 } }),
              ]),
            ],
            accepted: [],
            removed: [],
          },
          0,
        ),
      (err: unknown) => err instanceof SyncError && err.code === 'INVALID_RESPONSE',
    );
    assert.throws(
      () => validateSyncResponse({ cursor: 1, batches: [], accepted: [123], removed: [] }, 0),
      (err: unknown) => err instanceof SyncError && err.code === 'INVALID_RESPONSE',
    );

    await assert.rejects(
      () =>
        syncNow({
          serverUrl: SERVER_A,
          token: TEST_TOKEN,
          db: syncAdapter.db,
          fetchFn: async () => jsonResponse({ cursor: 1.5, batches: [], accepted: [], removed: [] }),
        }),
      (err: unknown) => err instanceof SyncError && err.code === 'INVALID_RESPONSE',
    );
    assert.equal(getServerState(syncAdapter.db, SERVER_A).cursor, 0);
  });
});

describe('ingesting batches and reversible removal confirmation', () => {
  it('strips wire complete flag so sync always merges and never archives missing cards without UI consent', async () => {
    seedReviews(2, 'bio.md', 'Biology');
    const initialCards = snapshot().cards.filter((c) => c.source === 'bio.md');
    const initialReviews = snapshot().reviews.map((r) => r.id);
    assert.equal(initialCards.length, 2);

    const validated = validateSyncResponse(
      {
        cursor: 1,
        batches: [
          {
            ...makeBatch('bio.md', 'Biology', [makeDraft(300)]),
            complete: true,
          },
        ],
        accepted: [],
        removed: [],
      },
      0,
    );
    assert.equal('complete' in validated.batches[0], false);

    // Sync with complete:true and a partial card list must merge card 300 and keep cards 1 & 2 active.
    const mergeResult = await syncNow({
      serverUrl: SERVER_A,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body) as { cursor: number; reviews: Array<{ id: string }> };
        return jsonResponse({
          cursor: 1,
          batches: [
            {
              ...makeBatch('bio.md', 'Biology', [makeDraft(300)]),
              complete: true,
            },
          ],
          accepted: body.reviews.map((r) => r.id),
          removed: [],
        });
      },
    });
    assert.equal(mergeResult.batchesReceived, 1);
    assert.equal(mergeResult.cardsChanged, 1);
    const afterMerge = snapshot();
    assert.equal(afterMerge.cards.filter((c) => c.source === 'bio.md').length, 3);
    assert.equal(afterMerge.archived.length, 0);
    assert.deepEqual(afterMerge.reviews.map((r) => r.id), initialReviews);

    // Sync with complete:true and empty cards must NOT archive existing cards either.
    await syncNow({
      serverUrl: SERVER_A,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      fetchFn: async () =>
        jsonResponse({
          cursor: 2,
          batches: [{ version: 1, source: 'bio.md', subject: 'Biology', cards: [], complete: true }],
          accepted: [],
          removed: [],
        }),
    });
    const afterEmpty = snapshot();
    assert.equal(afterEmpty.cards.filter((c) => c.source === 'bio.md').length, 3);
    assert.equal(afterEmpty.archived.length, 0);
    assert.deepEqual(afterEmpty.reviews.map((r) => r.id), initialReviews);
  });

  it('ingests valid batches, surfaces removed sources without auto-deleting, archives reversibly, and never deletes reviews', async () => {
    seedReviews(2, 'old-notes.md', 'Chemistry');
    const reviewsBefore = snapshot().reviews;
    assert.equal(reviewsBefore.length, 2);

    const incoming = makeBatch('new-notes.md', 'Biology', [
      makeDraft(10, { question: 'What powers ATP synthase?', answer: 'Proton gradient' }),
    ]);

    const result = await syncNow({
      serverUrl: SERVER_A,
      token: TEST_TOKEN,
      db: syncAdapter.db,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body) as { cursor: number; reviews: Array<{ id: string }> };
        return jsonResponse({
          cursor: 7,
          batches: [incoming],
          accepted: body.reviews.map((r) => r.id),
          removed: ['old-notes.md', 'nonexistent.md'],
        });
      },
    });

    assert.equal(result.batchesReceived, 1);
    assert.equal(result.cardsChanged, 1);
    assert.ok(snapshot().cards.some((c) => c.source === 'new-notes.md'));

    // Removed source is NOT auto-archived or deleted before user confirmation
    assert.equal(snapshot().cards.filter((c) => c.source === 'old-notes.md').length, 2);
    assert.equal(snapshot().archived.length, 0);
    assert.equal(result.removedGroups.length, 1);
    assert.equal(result.removedGroups[0].source, 'old-notes.md');
    assert.equal(result.removedGroups[0].cards.length, 2);
    assert.equal(findRemovableCards(snapshot(), ['old-notes.md']).length, 1);

    // User confirms archiving
    const archived = archiveRemovedSources(['old-notes.md']);
    assert.equal(archived.archivedCount, 2);
    assert.equal(snapshot().cards.filter((c) => c.source === 'old-notes.md').length, 0);
    assert.equal(snapshot().archived.filter((c) => c.source === 'old-notes.md').length, 2);

    // Reviews are NEVER deleted
    const reviewsAfterArchive = snapshot().reviews;
    assert.deepEqual(
      reviewsAfterArchive.map((r) => r.id),
      reviewsBefore.map((r) => r.id),
    );

    // Archiving is reversible via engine.decide(..., 'restore')
    for (const card of snapshot().archived) {
      decide(card.id, 'restore');
    }
    assert.equal(snapshot().archived.length, 0);
    assert.equal(snapshot().cards.filter((c) => c.source === 'old-notes.md').length, 2);
  });
});
