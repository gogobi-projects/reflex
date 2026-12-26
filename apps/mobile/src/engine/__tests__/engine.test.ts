import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  act,
  backup,
  bookmark,
  configure,
  decide,
  ingest,
  init,
  recover,
  snapshot,
} from '../../engine';
import type { Batch, Draft, Preferences } from '../../types';
import { createSqliteAdapter, type TestSqliteAdapter } from './sqlite-adapter';

const DAY_MS = 86_400_000;
const BASE_TIME = Date.parse('2026-06-15T10:00:00.000Z');
const VALID_PNG_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const VALID_JPEG_URI =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
const VALID_WEBP_URI =
  'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';

function makeDraft(overrides: Partial<Draft> & Pick<Draft, 'key' | 'question' | 'answer'>): Draft {
  return {
    excerpt: 'Sample excerpt from notes.',
    location: 'p. 1',
    generator: 'test-gen',
    confidence: 0.9,
    ...overrides,
  };
}

function makeBatch(cards: Draft[], overrides?: Partial<Omit<Batch, 'cards'>>): Batch {
  return {
    version: 1,
    source: 'lecture-1.pdf',
    subject: 'Biology',
    cards,
    ...overrides,
  };
}

const originalDateNow = Date.now;
let fakeNow = BASE_TIME;
let adapter: TestSqliteAdapter;

function setNow(ms: number): void {
  fakeNow = ms;
  Date.now = () => fakeNow;
}

function advance(ms: number): void {
  setNow(fakeNow + ms);
}

beforeEach(() => {
  setNow(BASE_TIME);
  adapter = createSqliteAdapter(':memory:');
  init(adapter.db);
});

afterEach(() => {
  Date.now = originalDateNow;
  adapter.close();
});

describe('reflex mobile learning engine', () => {
  it('initializes empty with no starter cards and autoApprove enabled', () => {
    const snap = snapshot();
    assert.deepEqual(snap.cards, []);
    assert.deepEqual(snap.queue, []);
    assert.deepEqual(snap.pending, []);
    assert.deepEqual(snap.archived, []);
    assert.deepEqual(snap.reviews, []);
    assert.equal(snap.canUndo, false);
    assert.equal(snap.prefs.autoApprove, true);
    assert.equal(snap.prefs.retention, 0.9);
    assert.equal(snap.prefs.newLimit, 20);
    assert.equal(snap.prefs.minutes, 15);
    assert.equal(snap.prefs.theme, 'system');

    // Re-running init on the same database is idempotent
    init(adapter.db);
    assert.deepEqual(snapshot().cards, []);
  });

  it('enforces autoApprove confidence >= 0.85 on ingest, updates, and migration', () => {
    const batch = makeBatch([
      makeDraft({ key: 'hi', question: 'Exact 0.85?', answer: 'Yes', confidence: 0.85 }),
      makeDraft({ key: 'lo', question: 'Below 0.85?', answer: 'Pending', confidence: 0.84 }),
      makeDraft({ key: 'ocr', question: 'OCR uncertain?', answer: 'Verify', confidence: 0.4 }),
    ]);

    assert.equal(ingest(batch), 3);
    const snap1 = snapshot();
    assert.deepEqual(snap1.cards.map((c) => c.key), ['hi']);
    assert.deepEqual(snap1.pending.map((c) => c.key).sort(), ['lo', 'ocr']);

    // Lowering confidence on an unreviewed active card moves it back to pending
    assert.equal(
      ingest(
        makeBatch([
          makeDraft({ key: 'hi', question: 'Exact 0.85?', answer: 'Yes', confidence: 0.7 }),
        ]),
      ),
      1,
    );
    assert.equal(snapshot().cards.length, 0);
    assert.equal(snapshot().pending.length, 3);

    // Raising confidence to >= 0.85 when autoApprove is true approves unreviewed card
    assert.equal(
      ingest(
        makeBatch([
          makeDraft({ key: 'hi', question: 'Exact 0.85?', answer: 'Yes', confidence: 0.92 }),
        ]),
      ),
      1,
    );
    assert.equal(snapshot().cards.length, 1);

    // One-time v1 -> v2 migration demotes unreviewed active cards with confidence < 0.85 to pending
    adapter.raw.prepare('UPDATE cards SET confidence = 0.5 WHERE key = ?').run('hi');
    adapter.raw.prepare("UPDATE meta SET value = '1' WHERE key = 'schema_version'").run();
    init(adapter.db);
    assert.equal(snapshot().cards.length, 0);
    assert.ok(snapshot().pending.some((c) => c.key === 'hi'));

    // Manually approving a low-confidence card MUST survive reopen (init) AND backup/restore before first review
    const hiPending = snapshot().pending.find((c) => c.key === 'hi')!;
    decide(hiPending.id, 'approve');
    assert.equal(snapshot().cards.length, 1);
    assert.equal(snapshot().cards[0].reviews, 0);
    assert.equal(snapshot().cards[0].confidence, 0.5);

    init(adapter.db);
    assert.equal(snapshot().cards.length, 1, 'manual approval must survive init/reopen');
    assert.equal(snapshot().pending.find((c) => c.id === hiPending.id), undefined);

    const approvedBackup = backup();
    const freshRestore = createSqliteAdapter(':memory:');
    try {
      init(freshRestore.db);
      recover(approvedBackup);
      assert.equal(snapshot().cards.length, 1);
      // Re-init after restore also preserves manual approval
      init(freshRestore.db);
      assert.equal(snapshot().cards.length, 1, 'manual approval must survive restore + reopen');
      assert.equal(snapshot().cards[0].id, hiPending.id);
    } finally {
      freshRestore.close();
      init(adapter.db);
    }

    // With autoApprove false, even high-confidence cards go to inbox
    configure({ ...snapshot().prefs, autoApprove: false });
    assert.equal(
      ingest(makeBatch([makeDraft({ key: 'manual', question: 'Manual Q?', answer: 'Manual A', confidence: 0.99 })])),
      1,
    );
    assert.equal(snapshot().cards.length, 1); // hi stays manually approved
    assert.ok(snapshot().pending.some((c) => c.key === 'manual'));
  });

  it('rejects future schema versions before issuing any writes', () => {
    const future = createSqliteAdapter(':memory:');
    try {
      future.raw.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta (key, value) VALUES ('schema_version', '99');");
      let writes = 0;
      const guardedDb = {
        execSync: () => {
          writes += 1;
          throw new Error('unexpected write via execSync');
        },
        runSync: () => {
          writes += 1;
          throw new Error('unexpected write via runSync');
        },
        withTransactionSync: () => {
          writes += 1;
          throw new Error('unexpected write via withTransactionSync');
        },
        getFirstSync: future.db.getFirstSync.bind(future.db),
        getAllSync: future.db.getAllSync.bind(future.db),
      } as unknown as Parameters<typeof init>[0];

      assert.throws(() => init(guardedDb), /newer than supported version/i);
      assert.equal(writes, 0, 'future schema must be rejected before any writes');
      const tables = future.raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as Array<{ name: string }>;
      assert.deepEqual(tables.map((t) => t.name), ['meta']);
    } finally {
      future.close();
    }
  });

  it('uses NUL-free JSON tuple qa_key for iOS expo-sqlite safety, keeps same-question different-answer distinct, and migrates/restores legacy NUL keys', () => {
    const truncateAtNul = (value: unknown): unknown =>
      typeof value === 'string' && value.includes('\0') ? value.slice(0, value.indexOf('\0')) : value;

    const wrapIosCStringDb = (base: TestSqliteAdapter) =>
      ({
        execSync: base.db.execSync.bind(base.db),
        withTransactionSync: base.db.withTransactionSync.bind(base.db),
        runSync(sql: string, params: unknown[] = []) {
          return base.db.runSync(sql, params.map(truncateAtNul) as never);
        },
        getFirstSync<T>(sql: string, params: unknown[] = []): T | null {
          const row = base.db.getFirstSync<Record<string, unknown>>(sql, params.map(truncateAtNul) as never);
          if (!row) return null;
          return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, truncateAtNul(v)])) as T;
        },
        getAllSync<T>(sql: string, params: unknown[] = []): T[] {
          const rows = base.db.getAllSync<Record<string, unknown>>(sql, params.map(truncateAtNul) as never);
          return rows.map(
            (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, truncateAtNul(v)])) as T,
          );
        },
      }) as unknown as Parameters<typeof init>[0];

    const iosAdapter = createSqliteAdapter(':memory:');
    try {
      const iosDb = wrapIosCStringDb(iosAdapter);
      init(iosDb);

      // Same question with two distinct answers in the same batch & source must both persist cleanly
      assert.equal(
        ingest(
          makeBatch(
            [
              makeDraft({ key: 'k-alpha', question: 'Solve x^2 = 4', answer: '2', confidence: 0.95 }),
              makeDraft({ key: 'k-beta', question: 'Solve x^2 = 4', answer: '-2', confidence: 0.95 }),
            ],
            { subject: 'Math', source: 'algebra.tsv' },
          ),
        ),
        2,
      );
      assert.equal(snapshot().cards.length, 2);

      // Confirm stored qa_key is JSON tuple without embedded NUL, and dedup_key/question_key format stayed stable
      const rows = iosAdapter.raw
        .prepare('SELECT key, dedup_key, qa_key, question_key FROM cards ORDER BY key')
        .all() as Array<{ key: string; dedup_key: string; qa_key: string; question_key: string }>;
      assert.equal(rows[0].qa_key, JSON.stringify(['math', 'solve x^2 = 4', '2']));
      assert.equal(rows[1].qa_key, JSON.stringify(['math', 'solve x^2 = 4', '-2']));
      assert.equal(rows[0].dedup_key, 'math::algebra.tsv::k-alpha');
      assert.equal(rows[0].question_key, 'math::algebra.tsv::q::solve x^2 = 4');
      assert.ok(rows.every((r) => !r.qa_key.includes('\0')));

      // Reopen under iOS C-string semantics and re-ingest: exact duplicates return 0, distinct cards preserved
      init(iosDb);
      assert.equal(
        ingest(
          makeBatch(
            [
              makeDraft({ key: 'k-alpha', question: 'Solve x^2 = 4', answer: '2', confidence: 0.95 }),
              makeDraft({ key: 'k-beta', question: 'Solve x^2 = 4', answer: '-2', confidence: 0.95 }),
            ],
            { subject: 'Math', source: 'algebra.tsv' },
          ),
        ),
        0,
      );
      assert.equal(snapshot().cards.length, 2);

      // Different key with same Q & A still deduplicates properly
      assert.equal(
        ingest(
          makeBatch(
            [makeDraft({ key: 'k-dup', question: 'Solve x^2 = 4', answer: '-2', confidence: 0.95 })],
            { subject: 'Math', source: 'algebra.tsv' },
          ),
        ),
        0,
      );

      // Reject literal NUL bytes in input strings
      assert.throws(() =>
        ingest(makeBatch([makeDraft({ key: 'n1', question: 'Q\0x', answer: 'A' })])),
      );
      assert.throws(() =>
        ingest(makeBatch([makeDraft({ key: 'n2', question: 'Q', answer: 'A\0x' })])),
      );
      assert.throws(() =>
        ingest(makeBatch([makeDraft({ key: 'n3', question: 'Q', answer: 'A' })], { source: 's\0.md' })),
      );
      assert.throws(() =>
        ingest(makeBatch([makeDraft({ key: 'n4', question: 'Q', answer: 'A', explanation: 'e\0x' })])),
      );
      assert.throws(() =>
        configure({ ...snapshot().prefs, examSubject: 'Bio\0' }),
      );

      // Simulate v2 DB with legacy NUL-delimited qa_key + manually approved low-confidence card
      iosAdapter.raw
        .prepare("UPDATE cards SET qa_key = 'math::qa::solve x^2 = 4' || char(0) || '2', confidence = 0.4 WHERE key = 'k-alpha'")
        .run();
      iosAdapter.raw.prepare("UPDATE meta SET value = '2' WHERE key = 'schema_version'").run();
      init(iosDb);
      const migrated = iosAdapter.raw
        .prepare("SELECT status, qa_key FROM cards WHERE key = 'k-alpha'")
        .get() as { status: string; qa_key: string };
      assert.equal(migrated.qa_key, JSON.stringify(['math', 'solve x^2 = 4', '2']));
      assert.equal(migrated.status, 'active', 'v2 -> v3 migration must not demote manually approved low-confidence card');

      // Legacy backup with NUL-delimited qa_key recomputes qa_key on restore, while NUL in answer is rejected
      const legacyBackup = JSON.parse(backup());
      const alphaCard = legacyBackup.cards.find((c: { key: string }) => c.key === 'k-alpha');
      assert.ok(alphaCard);
      alphaCard.qa_key = 'math::qa::solve x^2 = 4\x002';
      const restoredDb = createSqliteAdapter(':memory:');
      try {
        init(restoredDb.db);
        recover(JSON.stringify(legacyBackup));
        const restoredRow = restoredDb.raw
          .prepare('SELECT qa_key FROM cards WHERE id = ?')
          .get(alphaCard.id) as { qa_key: string };
        assert.equal(restoredRow.qa_key, JSON.stringify(['math', 'solve x^2 = 4', '2']));

        const badNulBackup = JSON.parse(backup());
        badNulBackup.cards[0].answer = 'bad\0answer';
        assert.throws(() => recover(JSON.stringify(badNulBackup)));
      } finally {
        restoredDb.close();
      }
    } finally {
      iosAdapter.close();
      init(adapter.db);
    }
  });

  it('allows only embedded data:image png/jpeg/webp URIs across ingest, edit, migration, and restore', () => {
    // Companion page scan format (JPEG + full-page mask) and PNG/WEBP succeed
    assert.equal(
      ingest(
        makeBatch([
          makeDraft({
            key: 'scan-jpg',
            question: 'Companion JPEG scan?',
            answer: 'Allowed',
            image: VALID_JPEG_URI,
            mask: { x: 0, y: 0, width: 1, height: 1 },
          }),
          makeDraft({
            key: 'scan-png',
            question: 'Embedded PNG?',
            answer: 'Allowed',
            image: VALID_PNG_URI,
            mask: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
          }),
          makeDraft({
            key: 'scan-webp',
            question: 'Embedded WEBP?',
            answer: 'Allowed',
            image: VALID_WEBP_URI,
          }),
        ]),
      ),
      3,
    );
    assert.equal(snapshot().cards.length, 3);

    const blockedUris = [
      'https://example.com/img.png',
      'http://example.com/img.jpg',
      'file:///tmp/page.png',
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
      'data:image/png;base64,',
      'data:image/png;base64,not-valid-base64!!!',
      'javascript:alert(1)',
    ];

    for (const uri of blockedUris) {
      assert.throws(
        () =>
          ingest(
            makeBatch([
              makeDraft({ key: 'bad-img', question: 'Bad?', answer: 'Blocked', image: uri }),
            ]),
          ),
        `expected ingest to block image URI: ${uri}`,
      );
    }

    // Blocked on decide(..., edit)
    const card = snapshot().cards[0];
    assert.throws(() =>
      decide(card.id, 'approve', { ...card, image: 'https://evil.example/x.png' }),
    );

    // Blocked on restore (recover)
    const exported = backup();
    for (const uri of ['https://example.com/a.png', 'file:///etc/passwd', 'data:image/svg+xml;base64,PHN2Zz4=']) {
      const tampered = JSON.parse(exported);
      tampered.cards[0].image = uri;
      assert.throws(() => recover(JSON.stringify(tampered)), `expected recover to block: ${uri}`);
    }

    // One-time v1 -> v2 migration strips any disallowed image URI already sitting in SQLite
    adapter.raw.prepare('UPDATE cards SET image = ? WHERE id = ?').run('file:///legacy.png', card.id);
    adapter.raw.prepare("UPDATE meta SET value = '1' WHERE key = 'schema_version'").run();
    init(adapter.db);
    const rawImage = adapter.raw.prepare('SELECT image FROM cards WHERE id = ?').get(card.id) as { image: string | null };
    assert.equal(rawImage.image, null);
    assert.equal(snapshot().cards.find((c) => c.id === card.id)!.image, undefined);
  });

  it('scopes dedup keys by source for portable companion batches and never archives missing cards', () => {
    // Companion generates identical key for same prompt across different files in same subject
    assert.equal(
      ingest(
        makeBatch(
          [makeDraft({ key: 'same-key', question: 'Page 1 Q', answer: 'From lecture 1' })],
          { subject: 'Anatomy', source: 'ns/lecture-1.pdf' },
        ),
      ),
      1,
    );
    assert.equal(
      ingest(
        makeBatch(
          [makeDraft({ key: 'same-key', question: 'Page 1 Q (lecture 2)', answer: 'From lecture 2' })],
          { subject: 'Anatomy', source: 'ns/lecture-2.pdf' },
        ),
      ),
      1,
    );
    assert.equal(snapshot().cards.length, 2);

    // Partial paste from lecture-1 containing only a new card must NOT archive the existing card
    assert.equal(
      ingest(
        makeBatch(
          [makeDraft({ key: 'partial-2', question: 'Only new card?', answer: 'Keep old active' })],
          { subject: 'Anatomy', source: 'ns/lecture-1.pdf' },
        ),
      ),
      1,
    );
    assert.equal(snapshot().cards.length, 3);
    assert.equal(snapshot().archived.length, 0);

    // Intra-batch + semantic dedup within same subject
    assert.equal(
      ingest(
        makeBatch(
          [
            makeDraft({ key: 'dup-a', question: 'What is DNA?', answer: 'Genetic code' }),
            makeDraft({ key: 'dup-a', question: 'What is DNA?', answer: 'Genetic code' }),
            makeDraft({ key: 'dup-b', question: '  what is   dna? ', answer: 'genetic   code' }),
          ],
          { subject: 'Biology', source: 'bio.tsv' },
        ),
      ),
      1,
    );
    assert.equal(snapshot().cards.length, 4);
  });

  it('archives missing base cards reversibly on Batch.complete=true while preserving history, rejected, and unrelated sources', () => {
    const batch1: Batch & { complete?: boolean } = makeBatch(
      [
        makeDraft({ key: 'keep', question: 'Keep me?', answer: 'Yes', confidence: 0.95 }),
        makeDraft({ key: 'drop-active', question: 'Drop reviewed?', answer: 'Archive me', confidence: 0.95 }),
        makeDraft({ key: 'drop-pending', question: 'Drop pending?', answer: 'Archive pending', confidence: 0.6 }),
        makeDraft({ key: 'rej', question: 'Reject me?', answer: 'Stay rejected', confidence: 0.6 }),
        makeDraft({ key: 'drop-with-rev', question: 'Has pending rev?', answer: 'Orig', confidence: 0.95 }),
      ],
      { subject: 'Biology', source: 'ns/deck-a.md', complete: true },
    );
    assert.equal(ingest(batch1), 5);

    // Unrelated source and unrelated subject must never be touched
    assert.equal(
      ingest(
        makeBatch(
          [makeDraft({ key: 'other-src', question: 'Other source Q', answer: 'Stay active' })],
          { subject: 'Biology', source: 'ns/deck-b.md' },
        ),
      ),
      1,
    );
    assert.equal(
      ingest(
        makeBatch(
          [makeDraft({ key: 'other-subj', question: 'Other subject Q', answer: 'Stay active' })],
          { subject: 'History', source: 'ns/deck-a.md' },
        ),
      ),
      1,
    );

    const dropActive = snapshot().cards.find((c) => c.key === 'drop-active')!;
    const dropWithRev = snapshot().cards.find((c) => c.key === 'drop-with-rev')!;
    const rejCard = snapshot().pending.find((c) => c.key === 'rej')!;
    const dropPending = snapshot().pending.find((c) => c.key === 'drop-pending')!;

    bookmark(dropActive.id);
    act(dropActive.id, 'good', 4100);
    act(dropWithRev.id, 'good', 2800);
    decide(rejCard.id, 'reject');

    // Queue a pending revision for drop-with-rev
    assert.equal(
      ingest(
        makeBatch(
          [makeDraft({ key: 'drop-with-rev', question: 'Has pending rev?', answer: 'Revised', confidence: 0.95 })],
          { subject: 'Biology', source: 'ns/deck-a.md' },
        ),
      ),
      1,
    );
    assert.equal(snapshot().pending.length, 2); // drop-pending + revision of drop-with-rev

    // Partial paste (complete omitted / false) must NOT archive missing cards
    const reviewsBefore = snapshot().reviews;
    assert.equal(
      ingest(
        makeBatch(
          [makeDraft({ key: 'keep', question: 'Keep me?', answer: 'Yes', confidence: 0.95 })],
          { subject: 'Biology', source: 'ns/deck-a.md', complete: false },
        ),
      ),
      0,
    );
    assert.equal(snapshot().archived.length, 0);
    assert.equal(snapshot().cards.length, 5); // keep, drop-active, drop-with-rev, other-src, other-subj

    // Reject invalid non-boolean complete flag
    assert.throws(() =>
      ingest({
        ...makeBatch([makeDraft({ key: 'x', question: 'X?', answer: 'Y' })]),
        complete: 'yes' as unknown as boolean,
      }),
    );

    // Complete snapshot with only 'keep' (and a revised Q/A for a present card won't falsely drop it)
    const completeSnapshot: Batch & { complete?: boolean } = makeBatch(
      [makeDraft({ key: 'keep', question: 'Keep me?', answer: 'Yes', confidence: 0.95 })],
      { subject: 'Biology', source: 'ns/deck-a.md', complete: true },
    );
    // Should archive: drop-active, drop-pending, drop-with-rev (3 base cards; pending rev also archived cleanly)
    assert.equal(ingest(completeSnapshot), 3);

    const after = snapshot();
    assert.deepEqual(
      after.cards.map((c) => c.key).sort(),
      ['keep', 'other-src', 'other-subj'],
    );
    assert.equal(after.pending.length, 0, 'pending cards and dangling pending revisions from source archived');
    assert.equal(after.archived.length, 4, '3 base cards + 1 pending revision archived reversibly');
    assert.deepEqual(after.reviews, reviewsBefore, 'review history preserved');

    // Rejected card stays rejected (not moved to archive, still blocked on re-ingest)
    assert.ok(!after.archived.some((c) => c.id === rejCard.id));
    const rejRow = adapter.raw.prepare('SELECT status FROM cards WHERE id = ?').get(rejCard.id) as { status: string };
    assert.equal(rejRow.status, 'rejected');

    // Re-ingesting the same complete snapshot is idempotent (0 changed)
    assert.equal(ingest(completeSnapshot), 0);

    // Backup & recover preserves snapshot-archived cards, previous_status, reviews, and rejected status
    const exported = backup();
    const fresh = createSqliteAdapter(':memory:');
    try {
      init(fresh.db);
      recover(exported);
      const restoredSnap = snapshot();
      assert.equal(restoredSnap.archived.length, 4);
      assert.deepEqual(restoredSnap.reviews, reviewsBefore);
      const freshRej = fresh.raw.prepare('SELECT status FROM cards WHERE id = ?').get(rejCard.id) as { status: string };
      assert.equal(freshRej.status, 'rejected');

      // Restoring archived active card returns it to active with bookmark and history intact
      decide(dropActive.id, 'restore');
      const restoredActive = snapshot().cards.find((c) => c.id === dropActive.id)!;
      assert.equal(restoredActive.bookmarked, true);
      assert.equal(restoredActive.reviews, 1);

      // Restoring archived pending card returns it to pending inbox
      decide(dropPending.id, 'restore');
      assert.ok(snapshot().pending.some((c) => c.id === dropPending.id));

      // Re-init migration leaves archived cards archived and rejected cards rejected
      init(fresh.db);
      assert.ok(snapshot().cards.some((c) => c.id === dropActive.id));
      assert.ok(snapshot().pending.some((c) => c.id === dropPending.id));
      assert.ok(snapshot().archived.some((c) => c.id === dropWithRev.id));
    } finally {
      fresh.close();
      init(adapter.db);
    }

    // Complete empty snapshot (e.g. companion deleted file) archives remaining cards for that source only
    assert.equal(
      ingest(
        makeBatch([], { subject: 'Biology', source: 'ns/deck-a.md', complete: true }),
      ),
      1,
    );
    assert.deepEqual(
      snapshot().cards.map((c) => c.key).sort(),
      ['other-src', 'other-subj'],
    );
  });

  it('keeps complete snapshot active card when its content-hashed revision is present', () => {
    assert.equal(
      ingest(
        makeBatch(
          [makeDraft({ key: 'h1', question: 'Capital of France?', answer: 'Paris', confidence: 0.95 })],
          { subject: 'Geo', source: 'geo.tsv' },
        ),
      ),
      1,
    );
    const card = snapshot().cards[0];
    act(card.id, 'good', 2000);

    // Complete snapshot with changed key (content-hashed parser) and revised answer keeps base card active and queues revision
    assert.equal(
      ingest(
        makeBatch(
          [makeDraft({ key: 'h2-revised', question: 'Capital of France?', answer: 'Paris, France', confidence: 0.95 })],
          { subject: 'Geo', source: 'geo.tsv', complete: true },
        ),
      ),
      1,
    );
    assert.equal(snapshot().cards.length, 1);
    assert.equal(snapshot().cards[0].id, card.id);
    assert.equal(snapshot().pending.length, 1);
    assert.equal(snapshot().archived.length, 0);
  });

  it('rolls back ingest transaction atomically when a later draft is invalid', () => {
    assert.throws(() => {
      ingest(
        makeBatch([
          makeDraft({ key: 'good-1', question: 'Valid Q?', answer: 'Valid A' }),
          {
            key: 'bad-1',
            question: '   ',
            answer: 'Empty Q',
            excerpt: '',
            location: '',
            generator: 'test',
            confidence: 0.95,
          },
        ]),
      );
    });
    assert.equal(snapshot().cards.length, 0);
  });

  it('schedules with ts-fsrs 6 and handles good, again, skip, and persistent undo', () => {
    ingest(
      makeBatch([
        makeDraft({ key: 'c1', question: 'Q1', answer: 'A1' }),
        makeDraft({ key: 'c2', question: 'Q2', answer: 'A2' }),
      ]),
    );

    const initial = snapshot();
    const c1 = initial.cards.find((c) => c.key === 'c1')!;
    const c2 = initial.cards.find((c) => c.key === 'c2')!;

    act(c1.id, 'good', 4500);
    const afterGood1 = snapshot();
    const c1AfterGood1 = afterGood1.cards.find((c) => c.id === c1.id)!;
    assert.equal(c1AfterGood1.reviews, 1);
    assert.equal(c1AfterGood1.mistakes, 0);
    assert.ok(c1AfterGood1.due > BASE_TIME, 'FSRS-6 should schedule due in the future');
    assert.equal(afterGood1.reviews[0].good, true);
    assert.equal(afterGood1.reviews[0].ms, 4500);
    assert.equal(afterGood1.canUndo, true);
    assert.ok(!afterGood1.queue.some((c) => c.id === c1.id));

    const firstInterval = c1AfterGood1.due - BASE_TIME;
    setNow(c1AfterGood1.due + 1000);
    act(c1.id, 'good', 3200);
    const c1AfterGood2 = snapshot().cards.find((c) => c.id === c1.id)!;
    assert.equal(c1AfterGood2.reviews, 2);
    assert.ok(c1AfterGood2.due - fakeNow > firstInterval);

    act(c2.id, 'again', 6000);
    const c2AfterAgain = snapshot().cards.find((c) => c.id === c2.id)!;
    assert.equal(c2AfterAgain.reviews, 1);
    assert.equal(c2AfterAgain.mistakes, 1);
    assert.ok(c2AfterAgain.due > fakeNow && c2AfterAgain.due - fakeNow < DAY_MS);

    configure({ ...snapshot().prefs, retention: 0.85 });
    init(adapter.db);
    assert.equal(snapshot().canUndo, true);

    act(c2.id, 'undo', 0);
    const c2Restored = snapshot().cards.find((c) => c.id === c2.id)!;
    assert.equal(c2Restored.reviews, 0);
    assert.equal(c2Restored.mistakes, 0);
    assert.equal(c2Restored.due, c2.due);

    act(c2.id, 'skip', 0);
    assert.ok(!snapshot().queue.some((c) => c.id === c2.id));
    advance(DAY_MS);
    assert.ok(snapshot().queue.some((c) => c.id === c2.id));

    act('', 'undo', 0); // skip
    act('', 'undo', 0); // good #2
    act('', 'undo', 0); // good #1
    assert.equal(snapshot().canUndo, false);
    assert.equal(snapshot().reviews.length, 0);
    act('', 'undo', 0); // safe no-op
    assert.equal(snapshot().canUndo, false);
  });

  it('subtracts actual review ms from daily minutes budget and stops at budget', () => {
    ingest(
      makeBatch([
        makeDraft({ key: 'm1', question: 'M1', answer: 'A1' }),
        makeDraft({ key: 'm2', question: 'M2', answer: 'A2' }),
        makeDraft({ key: 'm3', question: 'M3', answer: 'A3' }),
      ]),
    );
    configure({ ...snapshot().prefs, minutes: 2, newLimit: 20 });

    const [m1, m2] = snapshot().cards;
    // Spend 70s of 120s budget -> 50s left, queue still active
    act(m1.id, 'good', 70_000);
    assert.ok(snapshot().queue.length >= 1);

    // Spend another 55s (125s >= 120s budget) -> stops cleanly
    act(m2.id, 'good', 55_000);
    assert.deepEqual(snapshot().queue, []);

    // Next day resets daily minutes budget
    advance(DAY_MS);
    assert.equal(snapshot().queue.length, 1);
  });

  it('interleaves topics for diversity and prevents newer imports from being starved', () => {
    // Seed a large older Biology backlog
    const oldCards = Array.from({ length: 10 }, (_, i) =>
      makeDraft({ key: `old-${i}`, question: `Old Bio ${i}`, answer: `A ${i}`, confidence: 0.9 }),
    );
    ingest(makeBatch(oldCards, { subject: 'Biology', source: 'old-bio.pdf' }));

    // Import newer Physics cards later
    advance(60_000);
    const newCards = Array.from({ length: 4 }, (_, i) =>
      makeDraft({ key: `new-${i}`, question: `New Phys ${i}`, answer: `P ${i}`, confidence: 0.9 }),
    );
    ingest(makeBatch(newCards, { subject: 'Physics', source: 'new-phys.pdf' }));

    configure({ ...snapshot().prefs, newLimit: 6, minutes: 15 });
    const q = snapshot().queue;
    assert.equal(q.length, 6);

    const physCount = q.filter((c) => c.subject === 'Physics').length;
    const bioCount = q.filter((c) => c.subject === 'Biology').length;
    assert.equal(physCount, 3, 'newer Physics import must not be starved behind Biology backlog');
    assert.equal(bioCount, 3);

    // Adjacent cards should alternate subjects when both pools have entries
    for (let i = 1; i < q.length; i += 1) {
      assert.notEqual(q[i].subject, q[i - 1].subject, 'expected topic diversity alternation');
    }
  });

  it('supports reversible archiving, bookmarking, and exam ranking boost', () => {
    configure({ ...snapshot().prefs, autoApprove: false });
    ingest(
      makeBatch([
        makeDraft({ key: 'p1', question: 'Pending Q', answer: 'Pending A', confidence: 0.95 }),
        makeDraft({ key: 'p2', question: 'Approve Q', answer: 'Approve A', confidence: 0.95 }),
      ]),
    );
    const [p1, p2] = snapshot().pending;

    decide(p1.id, 'archive');
    assert.equal(snapshot().archived.length, 1);
    assert.equal(
      ingest(makeBatch([makeDraft({ key: 'p1', question: 'Pending Q', answer: 'Pending A' })])),
      0,
    );
    decide(p1.id, 'restore');
    assert.equal(snapshot().pending.length, 2);

    decide(p2.id, 'approve', makeDraft({ key: 'p2', question: 'Edited Q', answer: 'Edited A' }));
    bookmark(p2.id);
    assert.equal(snapshot().cards.find((c) => c.id === p2.id)!.bookmarked, true);

    decide(p2.id, 'archive');
    assert.equal(snapshot().cards.length, 0);
    decide(p2.id, 'restore');
    assert.equal(snapshot().cards.find((c) => c.id === p2.id)!.bookmarked, true);

    decide(p1.id, 'reject');
    assert.equal(
      ingest(makeBatch([makeDraft({ key: 'p1', question: 'Pending Q', answer: 'Pending A' })])),
      0,
    );

    // Exam boost prioritizes target subject when exam is close
    configure({
      ...snapshot().prefs,
      autoApprove: true,
      examSubject: 'Chemistry',
      examDate: '2026-06-17T00:00:00.000Z',
    });
    ingest(
      makeBatch(
        [makeDraft({ key: 'chem-1', question: 'Chem Q', answer: 'Chem A', confidence: 0.86 })],
        { subject: 'Chemistry', source: 'chem.pdf' },
      ),
    );
    assert.equal(snapshot().queue[0].subject, 'Chemistry');
  });

  it('backs up and recovers complete state atomically including legacy backups without question_key', () => {
    configure({
      retention: 0.92,
      newLimit: 12,
      minutes: 25,
      theme: 'dark',
      examSubject: 'Biology',
      examDate: '2026-07-01',
      autoApprove: true,
    });
    ingest(
      makeBatch([
        makeDraft({
          key: 'b1',
          question: 'Q1',
          answer: 'A1',
          image: VALID_PNG_URI,
          mask: { x: 0, y: 0, width: 1, height: 1 },
        }),
        makeDraft({ key: 'b2', question: 'Q2', answer: 'A2' }),
      ]),
    );
    const [b1, b2] = snapshot().cards;
    bookmark(b1.id);
    act(b1.id, 'good', 3400);
    decide(b2.id, 'archive');

    const exported = backup();
    const expected = snapshot();

    // Corrupt backup leaves current database untouched
    assert.throws(() => recover('{not json'));
    assert.throws(() => recover(JSON.stringify({ version: 99 })));
    const badMask = JSON.parse(exported);
    badMask.cards[0].mask_json = JSON.stringify({ x: 0, y: 0, width: -1, height: 1 });
    assert.throws(() => recover(JSON.stringify(badMask)));
    assert.equal(snapshot().cards.length, expected.cards.length);

    // Strip question_key to simulate a v1 backup payload and verify restore succeeds cleanly
    const legacyPayload = JSON.parse(exported);
    for (const c of legacyPayload.cards) {
      delete c.question_key;
    }

    const fresh = createSqliteAdapter(':memory:');
    try {
      init(fresh.db);
      recover(JSON.stringify(legacyPayload));
      const recovered = snapshot();
      assert.deepEqual(recovered.prefs, expected.prefs);
      assert.deepEqual(recovered.cards, expected.cards);
      assert.deepEqual(recovered.archived, expected.archived);
      assert.deepEqual(recovered.reviews, expected.reviews);
      assert.equal(recovered.canUndo, true);

      // Persistent undo works on recovered database
      act(b1.id, 'undo', 0);
      assert.equal(snapshot().reviews.length, 0);
      assert.equal(snapshot().canUndo, false);
    } finally {
      fresh.close();
      init(adapter.db);
    }
  });

  it('persists state across file-backed SQLite reopen', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reflex-engine-test-'));
    const dbPath = path.join(tmpDir, 'reflex.db');
    let first: TestSqliteAdapter | null = null;
    let second: TestSqliteAdapter | null = null;
    try {
      first = createSqliteAdapter(dbPath);
      init(first.db);
      ingest(makeBatch([makeDraft({ key: 'disk-1', question: 'Persist?', answer: 'Yes' })]));
      const card = snapshot().cards[0];
      bookmark(card.id);
      act(card.id, 'again', 5000);
      first.close();
      first = null;

      second = createSqliteAdapter(dbPath);
      init(second.db);
      const reopened = snapshot();
      assert.equal(reopened.cards.length, 1);
      assert.equal(reopened.cards[0].bookmarked, true);
      assert.equal(reopened.cards[0].mistakes, 1);
      assert.equal(reopened.canUndo, true);

      act(card.id, 'undo', 0);
      assert.equal(snapshot().reviews.length, 0);
      assert.equal(snapshot().cards[0].mistakes, 0);
    } finally {
      first?.close();
      second?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      adapter = createSqliteAdapter(':memory:');
      init(adapter.db);
    }
  });
});
