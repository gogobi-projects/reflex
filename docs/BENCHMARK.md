# Import and generation benchmark

Run from the repository root in PowerShell after installing the mobile dependencies. The runner uses Node's built-in SQLite module for disk tests. The measured environment used Node 26.13.1.

```powershell
apps/mobile/node_modules/.bin/tsx.cmd --test tests/fixtures.test.ts tests/import.test.ts tests/study.test.ts
apps/mobile/node_modules/.bin/tsx.cmd scripts/benchmark.ts
```

## Corpus and scoring

[quizlet-100.tsv](../packages/fixtures/quizlet-100.tsv) has no header. Each of organic chemistry, calculus, biology, geology and Spanish has 20 manually written entries. The fixture includes Unicode mathematics, inverted punctuation, diacritics and commas inside answers. It can be imported directly into the app. Use the same source and subject for a repeat import.

[generation.json](../packages/fixtures/generation.json) contains five short structured notes written for this test, each with six manually labeled cue and answer pairs, one repeated fact and an unlabeled line. Only the note lines go into the parser. The labels are kept out of the input. This small development set covers colon definitions, sentence definitions, equations, bullets, emphasis and multilingual text. It does not measure OCR, PDF layout, subjective appeal, arbitrary prose or generalization to unseen courses.

- A useful match has the labeled cue inside the prompt and the expected answer, with Unicode NFC, case, whitespace and a final period normalized. A prompt that contains its own answer does not count. Each label receives credit once.
- A duplicate repeats an already emitted normalized pair or answers an already matched label. The denominator for useful and duplicate rates is every candidate returned after parsing, including unmatched candidates.
- Coverage is the share of all 30 labels matched. Read it alongside usefulness. A generator can return only a few high-quality cards and miss most of a source.
- The command exits unsuccessfully on parser exceptions, zero output, usefulness below 85% or duplicates at or above 5%. It prints missed cues and unmatched prompts for inspection. A different valid wording can fail this conservative check.

## First measurement

The initial mobile parser emitted 14 candidates, all 14 matching a label, with zero duplicates. Coverage was 14/30 (46.7%). Sentence definitions, accented or punctuated terms and a superscript in a cue accounted for the gaps.

## Storage checks

The integration test uses the actual parser, scheduler and engine SQL. Its Node adapter closes and reopens a file on disk, then checks review timing, undo state, bookmarks, reimport, edits and retained history. A separate transaction test checks invalid recovery, backup restoration, rejection, archive, deduplication and undo. These checks do not exercise Expo's native SQLite bridge, a physical restart, warm-launch latency or gesture performance.

## Regression run

After the definition and stable-key changes, all nine QA tests passed on Windows. The parser preserved all 100 forward pairs and all 100 reversed pairs. The engine accepted 100 new cards, accepted zero changes on the same input, and retained the studied card ID and both review events after approving an edited answer.

The next benchmark run matched 29 of 29 emitted candidates, with 0 duplicates and 29/30 coverage (96.7%). The code filter excluded the calculus cue “Power rule for x³” because it contained the word “for”.

After narrowing the code filter, the final run matched all 30 emitted candidates across the five subjects. Coverage was 30/30 (100%) and duplicates were 0/30 (0%). All nine QA tests passed again. These results describe this development corpus only.
