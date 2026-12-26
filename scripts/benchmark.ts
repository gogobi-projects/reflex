import { parse } from '../apps/mobile/src/parse';
import { notes, score } from './benchmark-score';

const results = notes.map(note => {
  try {
    const batch = parse(note.notes.join('\n'), note.subject + '.md', note.subject);
    return score(note, batch.cards);
  } catch (error) {
    console.error(note.subject, error);
    process.exitCode = 1;
    return score(note, []);
  }
});
console.table(results.map(({ missing, unmatched, ...counts }) => counts));
for (const { subject, missing, unmatched } of results) {
  if (missing.length || unmatched.length) console.log(subject, { missing, unmatched });
}
const sum = (k: 'emitted' | 'useful' | 'duplicates' | 'expected') =>
  results.reduce((total, row) => total + row[k], 0);
const emitted = sum('emitted');
const useful = sum('useful');
const duplicates = sum('duplicates');
const expected = sum('expected');
const percent = (n: number, d: number) => d ? (100 * n / d).toFixed(1) + '%' : 'n/a';
console.log('Useful', useful, '/', emitted, percent(useful, emitted),
  '| Duplicates', duplicates, '/', emitted, percent(duplicates, emitted),
  '| Coverage', useful, '/', expected, percent(useful, expected));
if (!emitted || useful / emitted < 0.85 || duplicates / emitted >= 0.05) process.exitCode = 1;
