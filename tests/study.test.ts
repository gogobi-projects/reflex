import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { act, backup, bookmark, configure, decide, ingest, init, recover, snapshot } from '../apps/mobile/src/engine';
import { parse } from '../apps/mobile/src/parse';
import { fixture } from '../scripts/benchmark-score';

// Exercise the same SQL and transactions on an actual disk file without loading native modules.
function open(path: string) {
  const db = new DatabaseSync(path);
  const adapter = {
    execSync: (sql: string) => db.exec(sql),
    runSync(sql: string, values: SQLInputValue[] = []) {
      const result = db.prepare(sql).run(...values);
      return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
    },
    getAllSync: (sql: string, values: SQLInputValue[] = []) => db.prepare(sql).all(...values),
    getFirstSync: (sql: string, values: SQLInputValue[] = []) => db.prepare(sql).get(...values) ?? null,
    withTransactionSync(fn: () => void) {
      db.exec('BEGIN');
      try {
        fn();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  try {
    init(adapter as unknown as Parameters<typeof init>[0]);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

test('Quizlet → SQLite → study → disk reopen → edited Quizlet revision', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reflex-qa-'));
  const file = join(dir, 'study.sqlite');
  let db: DatabaseSync | undefined;
  try {
    db = open(file);
    const tsv = fixture('quizlet-100.tsv');
    const batch = (text: string) => parse(text, 'Study set.tsv', 'Mixed');
    assert.equal(ingest(batch(tsv)), 100);
    assert.equal(snapshot().cards.length, 100);
    assert.equal(ingest(batch(tsv)), 0);
    assert.equal(snapshot().cards.length, 100);
    const original = snapshot().queue.find(c => c.question !== 'la biblioteca');
    assert.ok(original);
    const current = () => snapshot().cards.find(c => c.id === original.id)!;
    bookmark(original.id);
    act(original.id, 'skip', 1200);
    assert.equal(snapshot().reviews.length, 0);
    assert.ok(!snapshot().queue.some(c => c.id === original.id));
    act(original.id, 'undo', 0);
    assert.equal(current().due, original.due);
    assert.ok(snapshot().queue.some(c => c.id === original.id));
    act(original.id, 'again', 4500);
    const nextDue = current().due;
    assert.ok(nextDue > Date.now() && nextDue < Date.now() + 86_400_000);
    assert.equal(current().mistakes, 1);
    assert.equal(snapshot().reviews[0].good, false);
    db.close();
    db = undefined;
    db = open(file);
    assert.equal(current().bookmarked, true);
    assert.equal(current().due, nextDue);
    assert.equal(snapshot().reviews.length, 1);
    act(original.id, 'undo', 0);
    assert.equal(current().mistakes, 0);
    assert.equal(current().reviews, 0);
    assert.equal(current().due, original.due);
    assert.equal(snapshot().reviews.length, 0);
    act(original.id, 'good', 5500);
    const studied = current();
    assert.equal(studied.reviews, 1);
    const revisionTarget = snapshot().queue[0];
    assert.ok(revisionTarget && revisionTarget.id !== studied.id);
    act(revisionTarget.id, 'good', 2900);
    const history = snapshot().reviews;
    assert.equal(history[0].good, true);
    const replacement = revisionTarget.answer + ' (revised source definition)';
    const row = revisionTarget.question + '\t' + revisionTarget.answer;
    const edited = batch(tsv.replace(row, revisionTarget.question + '\t' + replacement));
    ingest(edited);
    assert.deepEqual(current(), studied);
    assert.deepEqual(snapshot().reviews, history);
    const pending = snapshot().pending.find(c => c.question === revisionTarget.question);
    assert.ok(pending, 'Materially changed answer must go to the inbox');
    assert.equal(pending.answer, replacement);
    decide(pending.id, 'approve');
    assert.equal(ingest(edited), 0);
    const library = snapshot().cards.filter(c => c.question === revisionTarget.question);
    assert.equal(library.length, 1);
    assert.equal(library[0].answer, replacement);
    assert.equal(library[0].id, revisionTarget.id);
    assert.equal(snapshot().cards.length, 100);
    assert.deepEqual(snapshot().reviews, history);
  } finally {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


test('backup restores decisions, semantic deduplication, bookmarks and undo history', () => {
  const db = open(':memory:');
  try {
    configure({ ...snapshot().prefs, autoApprove: false });
    const input = 'la biblioteca\tthe library\nel árbol\tthe tree\nla montaña\tthe mountain';
    const source = parse(input, 'Spanish.tsv', 'Spanish');
    assert.equal(ingest(source), 3);
    const [a, b, c] = snapshot().pending;
    decide(a.id, 'approve');
    decide(b.id, 'reject');
    decide(c.id, 'approve');
    decide(c.id, 'archive');
    bookmark(a.id);
    act(a.id, 'good', 3500);
    const exported = backup();
    const expected = snapshot();
    assert.throws(() => recover('{"version":1,"cards":[]}'));
    assert.deepEqual(snapshot(), expected);
    decide(c.id, 'restore');
    assert.equal(snapshot().cards.length, 2);
    recover(exported);
    assert.deepEqual(snapshot(), expected);
    assert.equal(ingest(source), 0);
    assert.equal(ingest(parse(input, 'Spanish copy.tsv', 'Spanish')), 0,
      'A duplicate file with another name should not re-add equivalent cards after restore');
    assert.equal(snapshot().pending.length, 0);
    act(a.id, 'undo', 0);
    assert.equal(snapshot().reviews.length, 0);
    assert.equal(snapshot().cards[0].bookmarked, true);
  } finally {
    db.close();
  }
});
