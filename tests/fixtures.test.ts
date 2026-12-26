import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, notes, score } from '../scripts/benchmark-score';
import type { Draft } from '../apps/mobile/src/types';

test('five 20-card TSV groups have unique prompts and nonempty fields', () => {
  const rows = fixture('quizlet-100.tsv').trim().split(/\r?\n/).map(line => line.split('\t'));
  assert.equal(rows.length, 100);
  assert.equal(new Set(rows.map(([q]) => q)).size, 100);
  assert.ok(rows.every(row => row.length === 2 && row.every(s => s.trim())));
});

test('each human label has supporting source text and a unique cue', () => {
  assert.equal(notes.length, 5);
  for (const note of notes) {
    assert.equal(note.labels.length, 6);
    assert.equal(new Set(note.labels.map(([cue]) => cue)).size, 6);
    for (const [cue, target] of note.labels) {
      assert.ok(note.notes.some(line =>
        line.toLowerCase().includes(cue.toLowerCase()) && line.includes(target)), cue);
    }
  }
});

test('scoring counts repeated facts once and rejects answer leakage and wrong answers', () => {
  const draft = (question: string, answer: string) => ({ question, answer }) as Draft;
  const note = notes[0];
  const [cue, target] = note.labels[0];
  const result = score(note, [draft(cue, target), draft(cue, target),
    draft('What is an ' + cue + '?', target), draft(cue, 'incorrect'),
    draft(note.labels[1].join(' '), note.labels[1][1])]);
  assert.equal(result.useful, 1);
  assert.equal(result.duplicates, 2);
  assert.equal(result.unmatched.length, 2);
  assert.equal(result.missing.length, 5);
});
