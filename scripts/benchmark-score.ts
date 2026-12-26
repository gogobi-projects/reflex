import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Draft } from '../apps/mobile/src/types';

export type Note = { subject: string; notes: string[]; labels: [string, string][] };
export const fixture = (name: string) =>
  readFileSync(resolve(__dirname, '../packages/fixtures', name), 'utf8');
export const notes: Note[] = JSON.parse(fixture('generation.json'));

const clean = (s: string) => s.normalize('NFC').trim().toLowerCase()
  .replace(/\s+/gu, ' ').replace(/\.$/u, '');

export function score(note: Note, cards: Draft[]) {
  const seen = new Set<string>();
  const matched = new Set<number>();
  const unmatched: string[] = [];
  let duplicates = 0;
  for (const card of cards) {
    const q = clean(card.question);
    const a = clean(card.answer);
    const pair = JSON.stringify([q, a]);
    const index = note.labels.findIndex(([cue, target]) =>
      q.includes(clean(cue)) && a === clean(target) && !q.includes(a));
    if (seen.has(pair) || (index >= 0 && matched.has(index))) duplicates++;
    else if (index >= 0) matched.add(index);
    else unmatched.push(card.question);
    seen.add(pair);
  }
  return {
    subject: note.subject, emitted: cards.length, useful: matched.size, duplicates,
    expected: note.labels.length, unmatched,
    missing: note.labels.filter((_, i) => !matched.has(i)).map(([cue]) => cue),
  };
}
