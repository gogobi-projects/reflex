import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeImport, parse, parseBatchJson } from './parse';

test('parses TSV / Quizlet tab-separated rows with header skipping and explanation', () => {
  const input = [
    'Term\tDefinition\tNote',
    'Mitochondria\tGenerates most cellular ATP\tPowerhouse organelle',
    'Ribosome\tSynthesizes proteins from mRNA\t',
  ].join('\n');

  const batch = parse(input, 'bio-ch1.tsv', 'Biology');
  assert.equal(batch.version, 1);
  assert.equal(batch.source, 'bio-ch1.tsv');
  assert.equal(batch.subject, 'Biology');
  assert.equal(batch.cards.length, 2);
  assert.equal(batch.cards[0].question, 'Mitochondria');
  assert.equal(batch.cards[0].answer, 'Generates most cellular ATP');
  assert.equal(batch.cards[0].explanation, 'Powerhouse organelle');
  assert.equal(batch.cards[0].generator, 'tsv');
});

test('parses quoted CSV cleanly and skips header row', () => {
  const input = [
    'front,back',
    '"Osmosis, passive","Diffusion of water across a semipermeable membrane"',
    '"Active transport","Moves solutes against a gradient, using ATP"',
  ].join('\n');

  const analysis = analyzeImport(input, 'cells.csv', 'Biology');
  assert.equal(analysis.format, 'csv');
  assert.equal(analysis.batch.cards.length, 2);
  assert.equal(analysis.batch.cards[0].question, 'Osmosis, passive');
  assert.equal(analysis.batch.cards[1].answer, 'Moves solutes against a gradient, using ATP');
});

test('supports reverse mode with swapped Q/A and distinct keys', () => {
  const input = 'Hypertonic\tHigher solute concentration than inside cell';
  const fwd = parse(input, 'deck.tsv', 'Biology', false);
  const rev = parse(input, 'deck.tsv', 'Biology', true);

  assert.equal(fwd.cards[0].question, 'Hypertonic');
  assert.equal(rev.cards[0].question, 'Higher solute concentration than inside cell');
  assert.equal(rev.cards[0].answer, 'Hypertonic');
  assert.notEqual(fwd.cards[0].key, rev.cards[0].key);
});

test('preserves stable keys on answer edits and deduplicates exact pairs', () => {
  const original = [
    'ATP\tPrimary energy currency',
    'atp\tprimary energy currency!',
    'DNA\tStores genetic instructions',
  ].join('\n');
  const edited = [
    'ATP\tPrimary cellular energy currency (adenosine triphosphate)',
    'DNA\tStores hereditary genetic instructions',
  ].join('\n');

  const first = analyzeImport(original, 'stable-deck', 'Biology');
  const second = analyzeImport(edited, 'stable-deck', 'Biology');

  assert.equal(first.batch.cards.length, 2);
  assert.equal(first.duplicates, 1);
  assert.equal(first.batch.cards[0].key, second.batch.cards[0].key);
  assert.equal(first.batch.cards[1].key, second.batch.cards[1].key);
});

test('supports numeric reverse prompts and Unicode/accented cues', () => {
  const numeric = 'Derivative of a constant = 0';
  const rev = parse(numeric, 'calc.md', 'Calculus', true);
  assert.equal(rev.cards.length, 1);
  assert.equal(rev.cards[0].question, '0');
  assert.equal(rev.cards[0].answer, 'Derivative of a constant');

  const unicodeNotes = [
    '# Spanish',
    'el árbol: the tree',
    '- la estación de tren: the train station',
    '¿Cuánto cuesta?: How much does it cost?',
    'la montaña = the mountain',
    '- Power rule for x³: 3x²',
    'A nucleophile is defined as an electron pair donor.',
    'Cell diameter is measured in micrometers.',
    'Oceanic crust formation at spreading ridges is caused by cooling and solidification of magma.',
  ].join('\n');
  const parsed = parse(unicodeNotes, 'unicode.md', 'Mixed');
  assert.ok(parsed.cards.some((c) => c.question === 'el árbol' && c.answer === 'the tree'));
  assert.ok(parsed.cards.some((c) => c.question === 'la estación de tren'));
  assert.ok(parsed.cards.some((c) => c.question === '¿Cuánto cuesta?'));
  assert.ok(parsed.cards.some((c) => c.question === 'la montaña' && c.answer === 'the mountain'));
  assert.ok(parsed.cards.some((c) => c.question === 'Power rule for x³' && c.answer === '3x²'));
  assert.ok(parsed.cards.some((c) => c.question.toLowerCase().includes('nucleophile') && c.answer === 'an electron pair donor'));
  assert.ok(parsed.cards.some((c) => c.question.toLowerCase().includes('cell diameter') && c.answer === 'micrometers'));
  assert.ok(parsed.cards.some((c) => c.question.toLowerCase().includes('oceanic crust formation') && c.answer === 'cooling and solidification of magma'));
});

test('parses Markdown definitions, Q/A pairs, and guards against URL colons', () => {
  const input = [
    '# Cell Biology',
    'Homeostasis :: Maintaining stable internal conditions',
    '**Enzyme**: Biological catalyst that lowers activation energy',
    '- Cytoskeleton — Network of fibers providing structural support',
    'Reference: https://example.org/biology',
    'Q: Why is the plasma membrane selectively permeable?',
    'A: Its hydrophobic phospholipid core restricts polar ions.',
    'E: Channel proteins allow regulated transport.',
  ].join('\n');

  const batch = parse(input, 'notes.md', 'Biology');
  assert.ok(batch.cards.some((c) => c.question === 'Homeostasis' && c.location.startsWith('Cell Biology')));
  assert.ok(batch.cards.some((c) => c.question === 'Enzyme'));
  assert.ok(batch.cards.some((c) => c.question === 'Cytoskeleton'));
  assert.ok(batch.cards.some((c) => c.question.includes('selectively permeable') && c.explanation?.includes('Channel')));
  assert.ok(!batch.cards.some((c) => c.answer.includes('https://example.org')));
});

test('generates structured cards from cloze, headings, tables, and equations', () => {
  const input = [
    '# Physics Notes',
    'The {{c1::mitochondria::organelle}} produces {{c2::ATP}}.',
    'Speed of light in vacuum is ==299,792,458 m/s==.',
    '',
    '## Newton Laws',
    '- Inertia resists changes in motion',
    '- Acceleration scales with net force',
    '- Action and reaction are equal and opposite',
    '',
    '## Units',
    '| Quantity | SI Unit |',
    '| --- | --- |',
    '| Force | Newton (N) |',
    '| Energy | Joule (J) |',
    '',
    "Ohm's law: V = IR",
    'Kinetic energy',
    '$$KE = \\frac{1}{2}mv^2$$',
  ].join('\n');

  const batch = parse(input, 'physics.md', 'Physics');
  const gens = new Set(batch.cards.map((c) => c.generator));

  assert.ok(gens.has('cloze'), 'expected cloze card');
  assert.ok(gens.has('cloze-highlight'), 'expected highlight cloze card');
  assert.ok(gens.has('heading'), 'expected heading summary card');
  assert.ok(gens.has('table'), 'expected table card');
  assert.ok(gens.has('equation'), 'expected equation card');

  const c1 = batch.cards.find((c) => c.generator === 'cloze' && c.answer === 'mitochondria');
  assert.ok(c1);
  assert.ok(c1.question.includes('[organelle]'));
  assert.ok(c1.question.includes('ATP'));

  const latex = batch.cards.find((c) => c.answer.includes('\\frac{1}{2}mv^2'));
  assert.ok(latex);
  assert.ok(latex.question.toLowerCase().includes('kinetic energy'));
});

test('applies quality control to skip empty, identical, noise, and code lines', () => {
  const input = [
    '# Code Snippets',
    '```js',
    'const x = 42;',
    '```',
    'Foo :: Foo',
    'Bar :: TODO',
    'Valid Term :: Meaningful definition here',
  ].join('\n');

  const analysis = analyzeImport(input, 'qc.md', 'CS');
  assert.equal(analysis.batch.cards.length, 1);
  assert.equal(analysis.batch.cards[0].question, 'Valid Term');
  assert.ok(analysis.filtered >= 2);
});

test('validates portable Batch v1 JSON including base64 data URI image masks and reverse', () => {
  const samplePng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const validJson = JSON.stringify({
    version: 1,
    source: 'anatomy-atlas',
    subject: 'Anatomy',
    cards: [
      {
        question: 'Identify the masked chamber',
        answer: 'Left ventricle',
        excerpt: 'Heart diagram',
        location: 'page:4',
        generator: 'image-mask',
        confidence: 0.95,
        key: 'heart-lv-01',
        image: samplePng,
        mask: { x: 0.4, y: 0.5, width: 0.25, height: 0.2 },
      },
    ],
  });

  const batch = parse(validJson, '', '');
  assert.equal(batch.source, 'anatomy-atlas');
  assert.equal(batch.subject, 'Anatomy');
  assert.equal(batch.cards.length, 1);
  assert.equal(batch.cards[0].image, samplePng);
  assert.deepEqual(batch.cards[0].mask, { x: 0.4, y: 0.5, width: 0.25, height: 0.2 });

  const reversed = parse(validJson, '', '', true);
  assert.equal(reversed.cards[0].question, 'Left ventricle');
  assert.equal(reversed.cards[0].key, 'heart-lv-01:rev');

  for (const blockedImage of [
    'https://example.org/heart.png',
    'file:///cache/heart.png',
    'content://media/heart.jpg',
    'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
  ]) {
    const res = parseBatchJson(
      JSON.stringify({
        version: 1,
        source: 'a',
        subject: 'b',
        cards: [{ question: 'Q', answer: 'A', image: blockedImage }],
      }),
    );
    assert.ok('error' in res, `expected image to be blocked: ${blockedImage}`);
    assert.match(res.error, /image.*blocked/i);
  }

  const badVersion = parseBatchJson(JSON.stringify({ version: 2, source: 'a', subject: 'b', cards: [] }));
  assert.ok('error' in badVersion);

  const badMask = parseBatchJson(
    JSON.stringify({
      version: 1,
      source: 'a',
      subject: 'b',
      cards: [{ question: 'Q', answer: 'A', mask: { x: 0.8, y: 0.2, width: 0.5, height: 0.2 } }],
    }),
  );
  assert.ok('error' in badMask);
  assert.match(badMask.error, /mask bounds/i);

  assert.throws(() => parse('{"version": 1, "source": "a", "subject": "b"}', 'a', 'b'), /cards/i);
});

test('analyzeImport preserves embedded Batch JSON source/subject with fallback options', () => {
  const json = JSON.stringify({
    version: 1,
    source: 'companion-ch3',
    subject: 'Neuroscience',
    cards: [{ question: 'Axon', answer: 'Conducts action potentials away from soma', key: 'axon-1' }],
  });

  const fromJson = analyzeImport(json, '', '', false, {
    fallbackSource: 'copied-name.json',
    fallbackSubject: 'General',
  });
  assert.equal(fromJson.format, 'batch-json');
  assert.equal(fromJson.batch.source, 'companion-ch3');
  assert.equal(fromJson.batch.subject, 'Neuroscience');
  assert.equal(fromJson.batch.cards[0].key, 'axon-1');

  const overridden = analyzeImport(json, 'custom-source', 'Neuro 201', false, {
    fallbackSource: 'copied-name.json',
    fallbackSubject: 'General',
  });
  assert.equal(overridden.batch.source, 'custom-source');
  assert.equal(overridden.batch.subject, 'Neuro 201');

  const fromTsv = analyzeImport('Axon\tConducts impulses', '', '', false, {
    fallbackSource: 'neuro.tsv',
    fallbackSubject: 'General',
  });
  assert.equal(fromTsv.format, 'tsv');
  assert.equal(fromTsv.batch.source, 'neuro.tsv');
  assert.equal(fromTsv.batch.subject, 'General');
  assert.equal(
    fromTsv.batch.cards[0].key,
    analyzeImport('Axon\tConducts impulses', 'neuro.tsv', 'General', false).batch.cards[0].key,
  );
});

test('blocks non-data-URI Markdown image references', () => {
  const md = [
    '# Anatomy',
    '![heart](https://example.org/heart.png)',
    'Aorta :: Main artery leaving the left ventricle',
  ].join('\n');

  const analysis = analyzeImport(md, 'anatomy.md', 'Anatomy');
  assert.equal(analysis.batch.cards.length, 1);
  assert.equal(analysis.batch.cards[0].question, 'Aorta');
  assert.ok(analysis.warnings.some((w) => /blocked unsupported image/i.test(w)));
});
