import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../apps/mobile/src/parse';
import { fixture } from '../scripts/benchmark-score';

const tsv = fixture('quizlet-100.tsv');
const parseSet = (text: string, reverse = false) => parse(text, 'Study set.tsv', 'Mixed', reverse);

test('100 authentic Quizlet entries preserve both fields and provenance', () => {
  const batch = parseSet(tsv);
  assert.equal(batch.version, 1);
  assert.equal(batch.source, 'Study set.tsv');
  assert.equal(batch.subject, 'Mixed');
  assert.equal(batch.cards.length, 100);
  assert.equal(new Set(batch.cards.map(card => card.key)).size, 100);
  const expected = new Map(tsv.trim().split(/\r?\n/).map(line => line.split('\t') as [string, string]));
  for (const card of batch.cards) {
    assert.equal(card.answer, expected.get(card.question), card.question);
    assert.ok(card.excerpt.includes(card.question) && card.excerpt.includes(card.answer));
    assert.ok(card.location && card.generator && card.key);
    assert.ok(card.confidence >= 0 && card.confidence <= 1);
  }
});

test('repeat import yields deterministic keys and repeated rows do not double the set', () => {
  const first = parseSet(tsv).cards;
  assert.deepEqual(parseSet(tsv).cards, first);
  assert.equal(parseSet(tsv + '\n' + tsv).cards.length, 100);
});

test('editing an answer preserves unchanged identities', () => {
  const before = parseSet(tsv).cards;
  const after = parseSet(tsv.replace('the library', 'the library (building)')).cards;
  assert.equal(after.length, 100);
  const byQuestion = new Map(after.map(card => [card.question, card]));
  assert.equal(byQuestion.get('la biblioteca')?.answer, 'the library (building)');
  for (const original of before) {
    if (original.question !== 'la biblioteca')
      assert.equal(byQuestion.get(original.question)?.key, original.key);
  }
});

test('reverse mode swaps all 100 pairs, including numeric and accented prompts', () => {
  const cards = parseSet(tsv, true).cards;
  assert.equal(cards.length, 100);
  for (const card of parseSet(tsv).cards)
    assert.ok(cards.some(c => c.question === card.answer && c.answer === card.question && c.key !== card.key));
});
