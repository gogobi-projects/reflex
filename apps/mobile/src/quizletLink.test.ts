import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeImport } from './parse';
import {
  detectSingleQuizletUrl,
  makeQuizletSource,
  validateQuizletSetUrl,
} from './quizletLink';

test('accepts canonical quizlet.com and www.quizlet.com set URLs and strips tracking', () => {
  const validCases = [
    {
      input: 'https://quizlet.com/123456789/cell-biology-flash-cards/',
      setId: '123456789',
      stripped: false,
      hadWww: false,
      locale: undefined,
      slug: 'cell-biology-flash-cards',
    },
    {
      input: 'https://www.quizlet.com/123456789/cell-biology-flash-cards?i=4abcde&x=1jqt',
      setId: '123456789',
      stripped: true,
      hadWww: true,
      locale: undefined,
      slug: 'cell-biology-flash-cards',
    },
    {
      input: 'https://quizlet.com/en-gb/123456789/cell-biology-flash-cards/?utm_source=share#card-1',
      setId: '123456789',
      stripped: true,
      hadWww: false,
      locale: 'en-gb',
      slug: 'cell-biology-flash-cards',
    },
    {
      input: 'https://quizlet.com/123456789',
      setId: '123456789',
      stripped: false,
      hadWww: false,
      locale: undefined,
      slug: undefined,
    },
    {
      input: 'https://quizlet.com/es/987654/',
      setId: '987654',
      stripped: false,
      hadWww: false,
      locale: 'es',
      slug: undefined,
    },
    {
      input: 'HTTPS://WWW.QUIZLET.COM/EN-US/42/test-flash-cards/?',
      setId: '42',
      stripped: true,
      hadWww: true,
      locale: 'en-us',
      slug: 'test-flash-cards',
    },
    {
      input: 'https://quizlet.com/es/5551234/biolog%C3%ADa-b%C3%A1sica-flash-cards/',
      setId: '5551234',
      stripped: false,
      hadWww: false,
      locale: 'es',
      slug: 'biolog%C3%ADa-b%C3%A1sica-flash-cards',
    },
    {
      input: '  https://quizlet.com/777888/organic-chem/  ',
      setId: '777888',
      stripped: false,
      hadWww: false,
      locale: undefined,
      slug: 'organic-chem',
    },
  ];

  for (const tc of validCases) {
    const res = validateQuizletSetUrl(tc.input);
    assert.equal(res.ok, true, `expected valid URL: ${tc.input}`);
    assert.equal(res.setId, tc.setId);
    assert.equal(res.source, makeQuizletSource(tc.setId));
    assert.equal(res.canonicalUrl, `https://quizlet.com/${tc.setId}/`);
    assert.equal(res.strippedQueryOrHash, tc.stripped);
    assert.equal(res.hadWww, tc.hadWww);
    assert.equal(res.locale, tc.locale);
    assert.equal(res.slug, tc.slug);
  }
});

test('produces stable source identity across query, slug, locale, www, and fragment changes', () => {
  const variants = [
    'https://quizlet.com/987654321/',
    'https://quizlet.com/987654321/old-title-flash-cards/',
    'https://www.quizlet.com/987654321/renamed-deck-flash-cards/?i=abc123&x=1jqt',
    'https://quizlet.com/en-US/987654321/renamed-deck-flash-cards/?utm_medium=social#top',
    'https://www.quizlet.com/fr/987654321/biologie-flash-cards/',
    'https://quizlet.com/ja/987654321',
  ];

  const results = variants.map((url) => validateQuizletSetUrl(url));
  for (const res of results) {
    assert.equal(res.ok, true);
    assert.equal(res.setId, '987654321');
    assert.equal(res.source, 'quizlet-987654321');
    assert.equal(res.canonicalUrl, 'https://quizlet.com/987654321/');
  }

  const otherSet = validateQuizletSetUrl('https://quizlet.com/987654322/renamed-deck-flash-cards/');
  assert.equal(otherSet.ok, true);
  assert.notEqual(otherSet.source, 'quizlet-987654321');
});

test('rejects invalid schemes, hosts, credentials, ports, and non-canonical routes', () => {
  const invalidCases = [
    { input: '', pattern: /paste/i },
    { input: '   ', pattern: /paste/i },
    { input: 'http://quizlet.com/123456/bio/', pattern: /https/i },
    { input: 'javascript:alert(1)', pattern: /https/i },
    { input: 'data:text/html,<script>alert(1)</script>', pattern: /https/i },
    { input: 'ftp://quizlet.com/123456/bio/', pattern: /https/i },
    { input: '//quizlet.com/123456/bio/', pattern: /https/i },
    { input: 'https://evil.com/123456/bio/', pattern: /quizlet\.com/i },
    { input: 'https://quizlet.com.evil.com/123456/bio/', pattern: /quizlet\.com/i },
    { input: 'https://m.quizlet.com/123456/bio/', pattern: /quizlet\.com/i },
    { input: 'https://api.quizlet.com/123456/bio/', pattern: /quizlet\.com/i },
    { input: 'https://quizlet.com./123456/bio/', pattern: /quizlet\.com/i },
    { input: 'https://user:pass@quizlet.com/123456/bio/', pattern: /credentials/i },
    { input: 'https://@quizlet.com/123456/bio/', pattern: /credentials/i },
    { input: 'https://quizlet.com:443/123456/bio/', pattern: /port/i },
    { input: 'https://www.quizlet.com:8443/123456/bio/', pattern: /port/i },
    { input: 'https://quizlet.com/', pattern: /numeric/i },
    { input: 'https://quizlet.com', pattern: /numeric/i },
    { input: 'https://quizlet.com/012345/bio/', pattern: /numeric/i },
    { input: 'https://quizlet.com/0/bio/', pattern: /numeric/i },
    { input: 'https://quizlet.com/123abc/bio/', pattern: /numeric/i },
    { input: 'https://quizlet.com/user/alice/', pattern: /numeric/i },
    { input: 'https://quizlet.com/folders/123456/', pattern: /numeric/i },
    { input: 'https://quizlet.com/class/123456/', pattern: /numeric/i },
    { input: 'https://quizlet.com/explanations/textbook-solutions/foo-123/', pattern: /canonical/i },
    { input: 'https://quizlet.com/123456/export', pattern: /mode or action/i },
    { input: 'https://quizlet.com/123456/edit/', pattern: /mode or action/i },
    { input: 'https://quizlet.com/123456/learn', pattern: /mode or action/i },
    { input: 'https://quizlet.com/123456/flashcards', pattern: /mode or action/i },
    { input: 'https://quizlet.com/123456/slug/extra', pattern: /canonical/i },
    { input: 'https://quizlet.com/en/123456/slug/learn', pattern: /canonical/i },
    { input: 'https://quizlet.com/123456/../654321/', pattern: /dot path/i },
    { input: 'https://quizlet.com/123456/%2e%2e/', pattern: /dot path/i },
    { input: 'https://quizlet.com/123456%2f654321/', pattern: /encoded/i },
    { input: 'https://quizlet.com/123456%00/bio/', pattern: /encoded/i },
    { input: 'https://quizlet.com/123456\\bio/', pattern: /backslash/i },
    { input: 'https://quizlet.com//123456/bio/', pattern: /canonical/i },
    { input: 'https://quizlet.com/123456/bad%ZZslug/', pattern: /invalid percent/i },
    { input: 'https://quizlet.com/123456/bio deck/', pattern: /spaces/i },
    { input: 'https://quizlet.com/12345678901234567/bio/', pattern: /numeric/i },
    { input: `https://quizlet.com/123456/${'a'.repeat(201)}/`, pattern: /slug/i },
  ];

  for (const tc of invalidCases) {
    const res = validateQuizletSetUrl(tc.input);
    assert.equal(res.ok, false, `expected invalid URL to fail: ${tc.input}`);
    assert.match(res.error, tc.pattern, `unexpected error for ${tc.input}: ${res.error}`);
  }
});

test('isolates single pasted valid Quizlet URL from general import content', () => {
  const single = detectSingleQuizletUrl(
    '  https://www.quizlet.com/en/123456/bio-flash-cards/?i=xyz\n',
  );
  assert.ok(single);
  assert.equal(single.source, 'quizlet-123456');
  assert.equal(single.canonicalUrl, 'https://quizlet.com/123456/');

  // Non-standalone inputs must stay in the regular import flow.
  const regularInputs = [
    'Term\tDefinition\nMitochondria\tProduces ATP',
    'Bio set\thttps://quizlet.com/123456/bio-flash-cards/',
    'https://quizlet.com/123456/bio-flash-cards/\nMitochondria\tProduces ATP',
    'https://quizlet.com/123456/bio/ https://quizlet.com/654321/chem/',
    'http://quizlet.com/123456/bio-flash-cards/',
    'https://evil.com/123456/bio-flash-cards/',
    'https://quizlet.com/123456/export',
    JSON.stringify({
      version: 1,
      source: 'companion-deck',
      subject: 'Biology',
      cards: [
        {
          question: 'Reference set',
          answer: 'Cell organelles',
          explanation: 'https://quizlet.com/123456/bio-flash-cards/',
          key: 'bio-ref-1',
        },
      ],
    }),
  ];

  for (const input of regularInputs) {
    assert.equal(detectSingleQuizletUrl(input), null, `should not route as link: ${input}`);
  }
});

test('integrates cleanly with analyzeImport fallbackSource, explicit overrides, reverse, and Batch JSON identity', () => {
  const link = validateQuizletSetUrl(
    'https://www.quizlet.com/en-gb/246810/genetics-flash-cards/?i=share&x=1jqt',
  );
  assert.equal(link.ok, true);

  const exportedTsv = [
    'Term\tDefinition',
    'Allele\tVariant form of a gene',
    'Phenotype\tObservable trait of an organism',
  ].join('\n');

  const merged = analyzeImport(exportedTsv, '', '', false, {
    fallbackSource: link.source,
    fallbackSubject: 'General',
  });
  assert.equal(merged.batch.source, 'quizlet-246810');
  assert.equal(merged.batch.subject, 'General');
  assert.equal(merged.batch.cards.length, 2);

  // Same set pasted via a different slug/locale/query yields identical card keys.
  const otherLink = validateQuizletSetUrl('https://quizlet.com/es/246810/genetica/');
  assert.equal(otherLink.ok, true);
  const reimported = analyzeImport(exportedTsv, '', '', false, {
    fallbackSource: otherLink.source,
    fallbackSubject: 'General',
  });
  assert.equal(reimported.batch.source, merged.batch.source);
  assert.deepEqual(
    reimported.batch.cards.map((c) => c.key),
    merged.batch.cards.map((c) => c.key),
  );

  // Reverse swaps Q/A and keeps distinct keys under the same Quizlet source.
  const reversed = analyzeImport(exportedTsv, '', '', true, {
    fallbackSource: link.source,
    fallbackSubject: 'General',
  });
  assert.equal(reversed.batch.source, 'quizlet-246810');
  assert.equal(reversed.batch.cards[0].question, 'Variant form of a gene');
  assert.notEqual(reversed.batch.cards[0].key, merged.batch.cards[0].key);

  // Explicit Subject and Stable source overrides take precedence.
  const overridden = analyzeImport(exportedTsv, 'bio-201-exam', 'Biology', false, {
    fallbackSource: link.source,
    fallbackSubject: 'General',
  });
  assert.equal(overridden.batch.source, 'bio-201-exam');
  assert.equal(overridden.batch.subject, 'Biology');

  // Batch JSON preserves its embedded source/subject/keys even when a Quizlet link is active.
  const batchJson = JSON.stringify({
    version: 1,
    source: 'companion-ch4',
    subject: 'Genetics',
    cards: [
      {
        question: 'Locus',
        answer: 'Specific position of a gene on a chromosome',
        key: 'gen-locus-01',
      },
    ],
  });
  const jsonAnalysis = analyzeImport(batchJson, '', '', false, {
    fallbackSource: link.source,
    fallbackSubject: 'General',
  });
  assert.equal(jsonAnalysis.format, 'batch-json');
  assert.equal(jsonAnalysis.batch.source, 'companion-ch4');
  assert.equal(jsonAnalysis.batch.subject, 'Genetics');
  assert.equal(jsonAnalysis.batch.cards[0].key, 'gen-locus-01');
});
