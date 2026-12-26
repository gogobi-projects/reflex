import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { act, decide, init, snapshot } from '../apps/mobile/src/engine';
import { createSqliteAdapter } from '../apps/mobile/src/engine/__tests__/sqlite-adapter';
import {
  SyncError,
  archiveRemovedSources,
  getServerState,
  initSyncDb,
  syncNow,
  type SyncFetch,
} from '../apps/mobile/src/sync';

const REPO_ROOT = resolve(__dirname, '..');
const COMPANION_DIR = resolve(REPO_ROOT, 'apps/companion');
const PAIR_SCRIPT = resolve(COMPANION_DIR, 'pair.py');
const COMPANION_SCRIPT = resolve(COMPANION_DIR, 'companion.py');

function findPython(): string {
  const winVenv = resolve(COMPANION_DIR, '.venv/Scripts/python.exe');
  if (existsSync(winVenv)) return winVenv;
  const posixVenv = resolve(COMPANION_DIR, '.venv/bin/python');
  if (existsSync(posixVenv)) return posixVenv;
  return 'python';
}

function findOpenSsl(): string {
  const candidates = [
    'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
    'openssl',
  ];
  for (const candidate of candidates) {
    if (candidate === 'openssl' || existsSync(candidate)) return candidate;
  }
  return 'openssl';
}

function generateLocalhostTls(dir: string): {
  caCertPem: Buffer;
  serverCertPath: string;
  serverKeyPath: string;
} {
  const openssl = findOpenSsl();
  const caKeyPath = join(dir, 'ca.key');
  const caCertPath = join(dir, 'ca.pem');
  const serverKeyPath = join(dir, 'server.key');
  const serverCsrPath = join(dir, 'server.csr');
  const serverCertPath = join(dir, 'server.pem');
  const extPath = join(dir, 'server.ext');

  writeFileSync(
    extPath,
    [
      'basicConstraints=CA:FALSE',
      'keyUsage=digitalSignature,keyEncipherment',
      'extendedKeyUsage=serverAuth',
      'subjectAltName=IP:127.0.0.1,DNS:localhost',
    ].join('\n') + '\n',
    'utf8',
  );

  execFileSync(
    openssl,
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      caKeyPath,
      '-out',
      caCertPath,
      '-days',
      '1',
      '-subj',
      '/CN=Reflex Test Root CA',
    ],
    { stdio: 'pipe' },
  );
  execFileSync(
    openssl,
    [
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      serverKeyPath,
      '-out',
      serverCsrPath,
      '-subj',
      '/CN=127.0.0.1',
    ],
    { stdio: 'pipe' },
  );
  execFileSync(
    openssl,
    [
      'x509',
      '-req',
      '-in',
      serverCsrPath,
      '-CA',
      caCertPath,
      '-CAkey',
      caKeyPath,
      '-CAcreateserial',
      '-out',
      serverCertPath,
      '-days',
      '1',
      '-extfile',
      extPath,
    ],
    { stdio: 'pipe' },
  );

  return {
    caCertPem: readFileSync(caCertPath),
    serverCertPath,
    serverKeyPath,
  };
}

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close();
        reject(new Error('Failed to bind ephemeral port'));
        return;
      }
      const { port } = addr;
      server.close(() => resolvePort(port));
    });
    server.on('error', reject);
  });
}

function waitForPort(port: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolveReady, reject) => {
    const tryConnect = () => {
      const socket = net.connect({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolveReady();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() > deadline) {
          reject(new Error(`Timed out waiting for 127.0.0.1:${port}`));
        } else {
          setTimeout(tryConnect, 100);
        }
      });
    };
    tryConnect();
  });
}

type CapturedExchange = {
  requestBody: unknown;
  responseStatus: number;
  responseHeaders: Record<string, string>;
  responseBody: unknown;
};

/**
 * Injected HTTPS transport that maps the strict private-LAN URL used by sync.ts
 * to the temporary localhost pair.py HTTPS server while KEEPING full TLS
 * certificate verification enabled (rejectUnauthorized: true).
 */
function createLoopbackHttpsTransport(
  lanOrigin: string,
  port: number,
  options: { ca?: Buffer; exchanges?: CapturedExchange[] },
): SyncFetch {
  return (url, init) =>
    new Promise((resolveRes, rejectRes) => {
      assert.ok(url.startsWith(`${lanOrigin}/`), `Unexpected target URL: ${url}`);
      assert.equal(init.redirect, 'error', 'Transport must forbid redirects');
      const parsed = new URL(url);

      const req = https.request(
        {
          hostname: '127.0.0.1',
          port,
          path: parsed.pathname + parsed.search,
          method: init.method,
          headers: {
            ...init.headers,
            Host: `127.0.0.1:${port}`,
            'Content-Length': String(Buffer.byteLength(init.body, 'utf8')),
          },
          ...(options.ca ? { ca: options.ca } : {}),
          rejectUnauthorized: true,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
          res.on('end', () => {
            const rawText = Buffer.concat(chunks).toString('utf8');
            const headerMap: Record<string, string> = {};
            for (const [k, v] of Object.entries(res.headers)) {
              if (typeof v === 'string') headerMap[k.toLowerCase()] = v;
              else if (Array.isArray(v)) headerMap[k.toLowerCase()] = v.join(', ');
            }
            const status = res.statusCode ?? 0;
            let parsedBody: unknown;
            const parseJson = async () => {
              if (parsedBody === undefined) {
                parsedBody = JSON.parse(rawText);
              }
              return parsedBody;
            };
            if (options.exchanges) {
              try {
                options.exchanges.push({
                  requestBody: JSON.parse(init.body),
                  responseStatus: status,
                  responseHeaders: headerMap,
                  responseBody: JSON.parse(rawText),
                });
              } catch {
                // Non-JSON response ignored in capture
              }
            }
            resolveRes({
              ok: status >= 200 && status < 300,
              status,
              statusText: res.statusMessage,
              redirected: false,
              headers: {
                get: (name: string) => headerMap[name.toLowerCase()] ?? null,
              },
              json: parseJson,
              text: async () => rawText,
            });
          });
        },
      );

      const onAbort = () => {
        req.destroy(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
      };
      if (init.signal) {
        if (init.signal.aborted) {
          onAbort();
          return;
        }
        init.signal.addEventListener('abort', onAbort, { once: true });
      }
      req.on('close', () => {
        init.signal?.removeEventListener('abort', onAbort);
      });
      req.on('error', rejectRes);
      req.write(init.body);
      req.end();
    });
}

async function stopServer(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null) return;
  proc.kill();
  await new Promise<void>((resolveExit) => {
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      resolveExit();
    }, 3_000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolveExit();
    });
  });
}

test('real Python pair.py HTTPS server interoperates with TS syncNow (TLS validation, pagination, metadata keys, source changes)', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'reflex-lan-'));
  const tlsDir = join(workDir, 'tls');
  const notesDir = join(workDir, 'notes');
  const stateDir = join(workDir, 'state');
  mkdirSync(tlsDir, { recursive: true });
  mkdirSync(join(notesDir, 'biology'), { recursive: true });
  mkdirSync(join(notesDir, 'chemistry'), { recursive: true });
  mkdirSync(join(notesDir, 'physics'), { recursive: true });
  mkdirSync(join(notesDir, 'geology'), { recursive: true });
  mkdirSync(join(notesDir, 'history'), { recursive: true });
  mkdirSync(stateDir, { recursive: true });

  // Seed 5 Markdown note files so --page-limit 2 forces 3 paginated responses (2 + 2 + 1).
  writeFileSync(
    join(notesDir, 'biology/cells.md'),
    'Osmosis :: Net movement of water across a semipermeable membrane\n',
    'utf8',
  );
  writeFileSync(
    join(notesDir, 'chemistry/bonds.md'),
    'Covalent bond :: Chemical bond formed by sharing electron pairs\n',
    'utf8',
  );
  writeFileSync(
    join(notesDir, 'physics/waves.md'),
    'Wavelength :: Spatial period of a periodic wave\n',
    'utf8',
  );
  writeFileSync(
    join(notesDir, 'geology/faults.md'),
    'Normal fault :: Fracture where the hanging wall moves downward\n',
    'utf8',
  );
  writeFileSync(
    join(notesDir, 'history/printing.md'),
    'Movable type :: Printing system using rearrangeable characters\n',
    'utf8',
  );

  const tls = generateLocalhostTls(tlsDir);
  const port = await getFreePort();
  const lanOrigin = `https://192.168.1.10:${port}`;
  const token = randomBytes(32).toString('base64url');
  const python = findPython();

  const studyAdapter = createSqliteAdapter(':memory:');
  const syncAdapter = createSqliteAdapter(':memory:');
  init(studyAdapter.db);
  initSyncDb(syncAdapter.db);

  let stdout = '';
  let stderr = '';
  const serverProc = spawn(
    python,
    [
      PAIR_SCRIPT,
      notesDir,
      '--state',
      stateDir,
      '--cert',
      tls.serverCertPath,
      '--key',
      tls.serverKeyPath,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--page-limit',
      '2',
    ],
    {
      env: { ...process.env, REFLEX_PAIR_TOKEN: token },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  serverProc.stdout.on('data', (chunk) => {
    stdout += chunk.toString('utf8');
  });
  serverProc.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  try {
    // Wait until pair.py completes initial scan and binds the HTTPS socket.
    await new Promise<void>((resolveReady, rejectReady) => {
      const deadline = Date.now() + 15_000;
      const poll = () => {
        if (stdout.includes('LAN sync URL:')) {
          resolveReady();
          return;
        }
        if (serverProc.exitCode !== null) {
          rejectReady(new Error(`pair.py exited early (${serverProc.exitCode}): ${stderr || stdout}`));
          return;
        }
        if (Date.now() > deadline) {
          rejectReady(new Error(`Timed out starting pair.py: ${stderr || stdout}`));
          return;
        }
        setTimeout(poll, 100);
      };
      poll();
    });
    await waitForPort(port);

    // 1. Certificate validation is NOT bypassed: omitting the test CA must fail with TLS_ERROR.
    await assert.rejects(
      () =>
        syncNow({
          serverUrl: lanOrigin,
          token,
          db: syncAdapter.db,
          maxRetries: 0,
          fetchFn: createLoopbackHttpsTransport(lanOrigin, port, {}),
        }),
      (err: unknown) => err instanceof SyncError && err.code === 'TLS_ERROR',
    );

    // 2. Wrong bearer token fails with 401 AUTH_FAILED and does not leak the token.
    const wrongToken = 'wrong-' + randomBytes(24).toString('base64url');
    await assert.rejects(
      () =>
        syncNow({
          serverUrl: lanOrigin,
          token: wrongToken,
          db: syncAdapter.db,
          maxRetries: 0,
          fetchFn: createLoopbackHttpsTransport(lanOrigin, port, { ca: tls.caCertPem }),
        }),
      (err: unknown) =>
        err instanceof SyncError &&
        err.code === 'AUTH_FAILED' &&
        err.status === 401 &&
        !err.message.includes(wrongToken),
    );

    // 3. Initial paginated pull across 5 files with --page-limit 2 => 3 pages (true, true, false).
    const initialExchanges: CapturedExchange[] = [];
    const initialResult = await syncNow({
      serverUrl: lanOrigin,
      token,
      db: syncAdapter.db,
      fetchFn: createLoopbackHttpsTransport(lanOrigin, port, {
        ca: tls.caCertPem,
        exchanges: initialExchanges,
      }),
    });

    assert.equal(initialResult.requestsSent, 3);
    assert.equal(initialResult.batchesReceived, 5);
    assert.equal(initialResult.cardsChanged, 5);
    assert.equal(initialResult.cursor, 5);
    assert.deepEqual(
      initialExchanges.map((ex) => ex.responseHeaders['x-sync-has-more']),
      ['true', 'true', 'false'],
    );
    assert.deepEqual(
      initialExchanges.map((ex) => (ex.responseBody as { batches: unknown[] }).batches.length),
      [2, 2, 1],
    );

    // Verify strict JSON response key shape and batch/card metadata keys from pair.py.
    for (const ex of initialExchanges) {
      assert.deepEqual(Object.keys(ex.responseBody as Record<string, unknown>).sort(), [
        'accepted',
        'batches',
        'cursor',
        'removed',
      ]);
      const batches = (ex.responseBody as { batches: Array<Record<string, unknown>> }).batches;
      for (const batch of batches) {
        assert.deepEqual(Object.keys(batch).sort(), ['cards', 'source', 'subject', 'version']);
        assert.equal(batch.version, 1);
        assert.match(String(batch.source), /^[0-9a-f]{12}\/.+\.md$/);
        for (const card of batch.cards as Array<Record<string, unknown>>) {
          assert.deepEqual(Object.keys(card).sort(), [
            'answer',
            'confidence',
            'excerpt',
            'generator',
            'key',
            'location',
            'question',
          ]);
        }
      }
    }

    const snapAfterInitial = snapshot();
    assert.equal(snapAfterInitial.cards.length, 5);
    assert.ok(snapAfterInitial.cards.some((c) => c.source.endsWith('/biology/cells.md')));
    assert.ok(snapAfterInitial.cards.some((c) => c.source.endsWith('/geology/faults.md')));

    // Verify mobile sync.sqlite schema and zero credential persistence.
    const mobileTables = syncAdapter.raw
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r) => String((r as { name: string }).name));
    assert.deepEqual(mobileTables, ['sync_accepted_reviews', 'sync_servers']);
    const serverCols = syncAdapter.raw
      .prepare('PRAGMA table_info(sync_servers)')
      .all()
      .map((r) => String((r as { name: string }).name));
    assert.deepEqual(serverCols, ['server_key', 'cursor', 'last_sync_at']);
    const dumpMobile = JSON.stringify({
      servers: syncAdapter.raw.prepare('SELECT * FROM sync_servers').all(),
      accepted: syncAdapter.raw.prepare('SELECT * FROM sync_accepted_reviews').all(),
    });
    assert.ok(!dumpMobile.includes(token));

    // 4. Record 3 local reviews (including one on a file we will delete next) and sync them.
    const faultsCard = snapAfterInitial.cards.find((c) => c.source.endsWith('/geology/faults.md'))!;
    const cellsCard = snapAfterInitial.cards.find((c) => c.source.endsWith('/biology/cells.md'))!;
    const bondsCard = snapAfterInitial.cards.find((c) => c.source.endsWith('/chemistry/bonds.md'))!;
    act(faultsCard.id, 'good', 1200);
    act(cellsCard.id, 'again', 2100);
    act(bondsCard.id, 'good', 950);

    const reviewExchanges: CapturedExchange[] = [];
    const uploadResult = await syncNow({
      serverUrl: lanOrigin,
      token,
      db: syncAdapter.db,
      fetchFn: createLoopbackHttpsTransport(lanOrigin, port, {
        ca: tls.caCertPem,
        exchanges: reviewExchanges,
      }),
    });
    assert.equal(uploadResult.reviewsSent, 3);
    assert.equal(uploadResult.reviewsAccepted, 3);
    assert.equal(uploadResult.batchesReceived, 0);
    assert.equal(uploadResult.cursor, 5);
    assert.equal(getServerState(syncAdapter.db, lanOrigin).acceptedIds.size, 3);

    // Verify server sync.sqlite review_event table and canonical Review payload key shape.
    const serverSyncDb = new DatabaseSync(join(stateDir, 'sync.sqlite'));
    try {
      const rows = serverSyncDb
        .prepare('SELECT id, card_id, good, subject, source, payload FROM review_event ORDER BY id')
        .all() as Array<{
        id: string;
        card_id: string;
        good: number;
        subject: string;
        source: string;
        payload: string;
      }>;
      assert.equal(rows.length, 3);
      for (const row of rows) {
        const parsedPayload = JSON.parse(row.payload) as Record<string, unknown>;
        assert.deepEqual(Object.keys(parsedPayload).sort(), [
          'at',
          'cardId',
          'good',
          'id',
          'ms',
          'source',
          'subject',
        ]);
      }
    } finally {
      serverSyncDb.close();
    }

    // Re-syncing with 0 unsent reviews sends an empty reviews array and stays at cursor 5.
    const noopExchanges: CapturedExchange[] = [];
    const noopResult = await syncNow({
      serverUrl: lanOrigin,
      token,
      db: syncAdapter.db,
      fetchFn: createLoopbackHttpsTransport(lanOrigin, port, {
        ca: tls.caCertPem,
        exchanges: noopExchanges,
      }),
    });
    assert.equal(noopResult.requestsSent, 1);
    assert.equal(noopResult.reviewsSent, 0);
    assert.equal(noopResult.cursor, 5);
    assert.deepEqual((noopExchanges[0].requestBody as { reviews: unknown[] }).reviews, []);

    // 5. Mutate actual source files (add, edit, delete), run companion.py scan, and sync deltas.
    writeFileSync(
      join(notesDir, 'biology/cells.md'),
      'Osmosis :: Net movement of water driven by water potential across a semipermeable membrane\n',
      'utf8',
    );
    mkdirSync(join(notesDir, 'astronomy'), { recursive: true });
    writeFileSync(
      join(notesDir, 'astronomy/orbits.md'),
      'Perihelion :: Point in an orbit closest to the Sun\n',
      'utf8',
    );
    unlinkSync(join(notesDir, 'geology/faults.md'));

    execFileSync(python, [COMPANION_SCRIPT, 'scan', notesDir, '--state', stateDir], {
      stdio: 'pipe',
    });

    const deltaExchanges: CapturedExchange[] = [];
    const deltaResult = await syncNow({
      serverUrl: lanOrigin,
      token,
      db: syncAdapter.db,
      fetchFn: createLoopbackHttpsTransport(lanOrigin, port, {
        ca: tls.caCertPem,
        exchanges: deltaExchanges,
      }),
    });

    // 3 changed sources (edit cells.md, add orbits.md, delete faults.md) with page_limit 2 => 2 pages.
    assert.equal(deltaResult.requestsSent, 2);
    assert.deepEqual(
      deltaExchanges.map((ex) => ex.responseHeaders['x-sync-has-more']),
      ['true', 'false'],
    );
    assert.equal(deltaResult.batchesReceived, 2);
    assert.equal(deltaResult.removedSources.length, 1);
    assert.ok(deltaResult.removedSources[0].endsWith('/geology/faults.md'));
    assert.equal(deltaResult.removedGroups.length, 1);
    assert.equal(deltaResult.removedGroups[0].cards[0].id, faultsCard.id);

    const snapAfterDelta = snapshot();
    // Added file is active immediately.
    assert.ok(snapAfterDelta.cards.some((c) => c.source.endsWith('/astronomy/orbits.md')));
    // Edited card already had a review, so engine preserves history and stages update as pending.
    assert.ok(
      snapAfterDelta.pending.some(
        (c) =>
          c.source.endsWith('/biology/cells.md') &&
          c.answer.includes('water potential'),
      ),
    );
    // Deleted source is NOT auto-archived before user confirmation.
    assert.ok(snapAfterDelta.cards.some((c) => c.id === faultsCard.id));
    assert.equal(snapAfterDelta.archived.length, 0);

    // User confirms reversible archive; reviews remain 100% intact and card can be restored.
    const reviewsBeforeArchive = snapAfterDelta.reviews.map((r) => r.id);
    const archived = archiveRemovedSources(deltaResult.removedSources);
    assert.equal(archived.archivedCount, 1);
    assert.ok(snapshot().archived.some((c) => c.id === faultsCard.id));
    assert.deepEqual(
      snapshot().reviews.map((r) => r.id),
      reviewsBeforeArchive,
    );

    decide(faultsCard.id, 'restore');
    assert.ok(snapshot().cards.some((c) => c.id === faultsCard.id));
    assert.equal(snapshot().archived.length, 0);
  } finally {
    await stopServer(serverProc);
    studyAdapter.close();
    syncAdapter.close();
    rmSync(workDir, { recursive: true, force: true });
  }
});
