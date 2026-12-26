import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { validateBatch } from '../apps/mobile/src/engine/validation';
import {
  clampMask,
  isPdfPageLocation,
  isValidDataImageUri,
  shouldHideImageBeforeReveal,
} from '../apps/mobile/src/feed/theme';
import { analyzeImport, parse, parseBatchJson } from '../apps/mobile/src/parse';
import type { Batch, Draft } from '../apps/mobile/src/types';
import {
  BATCH_SCHEMA_VERSION,
  validateBatchV1,
  type BatchV1,
} from '../packages/contracts/batch.v1';

const REPO_ROOT = resolve(__dirname, '..');
const SCHEMA_PATH = resolve(REPO_ROOT, 'packages/contracts/batch.v1.schema.json');
const GENERATION_FIXTURE_PATH = resolve(REPO_ROOT, 'packages/fixtures/generation.json');
const QUIZLET_FIXTURE_PATH = resolve(REPO_ROOT, 'packages/fixtures/quizlet-100.tsv');
const COMPANION_DIR = resolve(REPO_ROOT, 'apps/companion');
const COMPANION_SCRIPT = resolve(COMPANION_DIR, 'companion.py');

type JsonSchema = {
  $defs?: Record<string, JsonSchema>;
  $ref?: string;
  const?: unknown;
  type?: string;
  additionalProperties?: boolean;
  required?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  minLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
};

type FixtureNote = {
  subject: string;
  notes: string[];
  labels: [string, string][];
};

const batchSchema: JsonSchema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));

function resolveSchemaRef(root: JsonSchema, node: JsonSchema): JsonSchema {
  if (!node.$ref) return node;
  const match = node.$ref.match(/^#\/\$defs\/(.+)$/);
  assert.ok(match, `Unsupported $ref in schema: ${node.$ref}`);
  const target = root.$defs?.[match[1]];
  assert.ok(target, `Missing $defs target: ${match[1]}`);
  return target;
}

function validateAgainstJsonSchema(root: JsonSchema, nodeRaw: JsonSchema, value: unknown, path = 'root'): string[] {
  const node = resolveSchemaRef(root, nodeRaw);
  const errors: string[] = [];

  if (node.const !== undefined && value !== node.const) {
    errors.push(`${path}: expected constant ${JSON.stringify(node.const)}, got ${JSON.stringify(value)}`);
    return errors;
  }

  if (node.type === 'object') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      errors.push(`${path}: expected object`);
      return errors;
    }
    const obj = value as Record<string, unknown>;
    const props = node.properties ?? {};
    for (const req of node.required ?? []) {
      if (!(req in obj) || obj[req] === undefined) {
        errors.push(`${path}.${req}: missing required property`);
      }
    }
    if (node.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!(key in props)) {
          errors.push(`${path}.${key}: unexpected additional property`);
        }
      }
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (obj[key] !== undefined) {
        errors.push(...validateAgainstJsonSchema(root, propSchema, obj[key], `${path}.${key}`));
      }
    }
    return errors;
  }

  if (node.type === 'array') {
    if (!Array.isArray(value)) {
      errors.push(`${path}: expected array`);
      return errors;
    }
    if (node.items) {
      value.forEach((item, index) => {
        errors.push(...validateAgainstJsonSchema(root, node.items!, item, `${path}[${index}]`));
      });
    }
    return errors;
  }

  if (node.type === 'string') {
    if (typeof value !== 'string') {
      errors.push(`${path}: expected string`);
      return errors;
    }
    if (node.minLength !== undefined && value.length < node.minLength) {
      errors.push(`${path}: length ${value.length} < minLength ${node.minLength}`);
    }
    if (node.pattern !== undefined && !new RegExp(node.pattern).test(value)) {
      errors.push(`${path}: failed pattern ${node.pattern}`);
    }
    return errors;
  }

  if (node.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push(`${path}: expected finite number`);
      return errors;
    }
    if (node.minimum !== undefined && value < node.minimum) {
      errors.push(`${path}: ${value} < minimum ${node.minimum}`);
    }
    if (node.maximum !== undefined && value > node.maximum) {
      errors.push(`${path}: ${value} > maximum ${node.maximum}`);
    }
    if (node.exclusiveMinimum !== undefined && value <= node.exclusiveMinimum) {
      errors.push(`${path}: ${value} <= exclusiveMinimum ${node.exclusiveMinimum}`);
    }
    return errors;
  }

  return errors;
}

function runCompanionScan(sourceDir: string, stateDir: string): string {
  return execFileSync(
    'uv',
    ['run', '--project', COMPANION_DIR, 'python', COMPANION_SCRIPT, 'scan', sourceDir, '--state', stateDir],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000 },
  );
}

function findExportedJsonFiles(stateDir: string): string[] {
  const exportsRoot = join(stateDir, 'exports');
  const namespaces = readdirSync(exportsRoot);
  const files: string[] = [];
  for (const ns of namespaces) {
    const nsDir = join(exportsRoot, ns);
    for (const file of readdirSync(nsDir)) {
      if (file.endsWith('.json')) {
        files.push(join(nsDir, file));
      }
    }
  }
  return files.sort();
}

function buildTwoPageSearchablePdf(): Buffer {
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 320 140] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    '5 0 obj << /Length 64 >>\nstream\nBT /F1 12 Tf 20 80 Td (Basalt: extrusive igneous rock) Tj ET\nendstream\nendobj',
    '6 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 320 140] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >> endobj',
    '7 0 obj << /Length 63 >>\nstream\nBT /F1 12 Tf 20 80 Td (Granite: intrusive igneous rock) Tj ET\nendstream\nendobj',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'ascii'));
    body += obj + '\n';
  }
  const xrefOffset = Buffer.byteLength(body, 'ascii');
  body += `xref\n0 ${objects.length + 1}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer << /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, 'ascii');
}

// Type-level bidirectional check between packages/contracts and apps/mobile/src/types.ts
const _typeCheckMobileToContract: BatchV1 = {
  version: 1,
  source: 's',
  subject: 'sub',
  cards: [] as Draft[],
};
const _typeCheckContractToMobile: Batch = _typeCheckMobileToContract;
assert.equal(_typeCheckContractToMobile.version, BATCH_SCHEMA_VERSION);

test('Batch v1 JSON schema formalizes apps/mobile/src/types.ts strictly', () => {
  assert.equal(batchSchema.type, 'object');
  assert.equal(batchSchema.additionalProperties, false);
  assert.deepEqual(batchSchema.required, ['version', 'source', 'subject', 'cards']);
  assert.equal(batchSchema.properties?.version?.const, 1);

  const draftDef = batchSchema.$defs?.Draft;
  assert.ok(draftDef);
  assert.equal(draftDef.additionalProperties, false);
  assert.deepEqual(draftDef.required, [
    'question',
    'answer',
    'excerpt',
    'location',
    'generator',
    'confidence',
    'key',
  ]);
});

test('cross-runtime: Python companion fixture notes and Quizlet TSV roundtrip cleanly through mobile parse.ts', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'reflex-portable-notes-'));
  const sourceDir = join(workDir, 'notes');
  const stateDir = join(workDir, 'state');
  try {
    // Write fixture notes from packages/fixtures/generation.json + quizlet-100.tsv
    const notes: FixtureNote[] = JSON.parse(readFileSync(GENERATION_FIXTURE_PATH, 'utf8'));
    mkdirSync(sourceDir, { recursive: true });

    for (const note of notes) {
      writeFileSync(join(sourceDir, `${note.subject}.md`), note.notes.join('\n'), 'utf8');
    }
    writeFileSync(join(sourceDir, 'Quizlet.tsv'), readFileSync(QUIZLET_FIXTURE_PATH, 'utf8'), 'utf8');

    const stdout = runCompanionScan(sourceDir, stateDir);
    assert.match(stdout, /Portable files:/);

    const exportedFiles = findExportedJsonFiles(stateDir);
    assert.equal(exportedFiles.length, notes.length + 1);

    for (const filePath of exportedFiles) {
      const rawJson = readFileSync(filePath, 'utf8');
      const parsedRaw: unknown = JSON.parse(rawJson);

      // 1. Validate against formal JSON Schema + contract TypeScript validator
      const schemaErrors = validateAgainstJsonSchema(batchSchema, batchSchema, parsedRaw);
      assert.deepEqual(schemaErrors, [], `${filePath} schema errors: ${schemaErrors.join('; ')}`);
      assert.deepEqual(validateBatchV1(parsedRaw), { valid: true });

      // 2. Pass exported JSON directly through actual mobile parse.ts (tsx)
      const analysis = analyzeImport(rawJson, '', '');
      assert.equal(analysis.format, 'batch-json');
      assert.equal(analysis.error, undefined, `${filePath} parse error: ${analysis.error}`);
      assert.equal(analysis.duplicates, 0, `${filePath} unexpected duplicate filtering`);
      assert.equal(analysis.filtered, 0, `${filePath} unexpected quality filtering`);

      const mobileBatch = parse(rawJson, '', '');
      assert.deepEqual(mobileBatch, parsedRaw);

      // 3. Also verify mobile engine boundary validation accepts the batch
      const engineBatch = validateBatch(mobileBatch);
      assert.equal(engineBatch.version, 1);
      assert.equal(engineBatch.source, mobileBatch.source);
      assert.equal(engineBatch.subject, mobileBatch.subject);
      assert.equal(engineBatch.cards.length, mobileBatch.cards.length);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('cross-runtime: Python companion PDF page provenance and mask/image compatibility in mobile parse.ts & feed theme', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'reflex-portable-pdf-'));
  const sourceDir = join(workDir, 'pdf-source');
  const stateDir = join(workDir, 'state');
  try {
    mkdirSync(sourceDir, { recursive: true });
    writeFileSync(join(sourceDir, 'Rocks.pdf'), buildTwoPageSearchablePdf());

    runCompanionScan(sourceDir, stateDir);
    const exportedFiles = findExportedJsonFiles(stateDir);
    assert.equal(exportedFiles.length, 1);

    const rawJson = readFileSync(exportedFiles[0], 'utf8');
    const parsedRaw: unknown = JSON.parse(rawJson);

    // Schema compliance
    assert.deepEqual(validateAgainstJsonSchema(batchSchema, batchSchema, parsedRaw), []);
    assert.deepEqual(validateBatchV1(parsedRaw), { valid: true });

    // Mobile parse.ts roundtrip
    const analysis = analyzeImport(rawJson, '', '');
    assert.equal(analysis.format, 'batch-json');
    assert.equal(analysis.error, undefined);
    const mobileBatch = parse(rawJson, '', '');
    assert.deepEqual(mobileBatch, parsedRaw);
    assert.equal(mobileBatch.cards.length, 2);

    // Page provenance & Feed compatibility verification
    const [page1Card, page2Card] = mobileBatch.cards;
    assert.match(page1Card.location, /^Page 1, line 1\b/);
    assert.match(page1Card.location, /PDF box /);
    assert.match(page2Card.location, /^Page 2, line 1\b/);
    assert.match(page2Card.location, /PDF box /);

    for (const card of mobileBatch.cards) {
      assert.equal(isPdfPageLocation(card.location), true);
      assert.ok(card.image?.startsWith('data:image/jpeg;base64,'));
      assert.equal(isValidDataImageUri(card.image), true);
      assert.deepEqual(card.mask, { x: 0, y: 0, width: 1, height: 1 });
      assert.deepEqual(clampMask(card.mask), { x: 0, y: 0, width: 1, height: 1 });
      // Companion supplies a full-page [0,0,1,1] occlusion mask, so Feed hides the page
      // via OcclusionImage cover rather than the unmasked PDF placeholder.
      assert.equal(shouldHideImageBeforeReveal(card.location, card.mask), false);
      // Without a mask, Feed falls back to hiding the PDF page until reveal.
      assert.equal(shouldHideImageBeforeReveal(card.location, undefined), true);
    }

    // Engine validation check
    const validated = validateBatch(mobileBatch);
    assert.equal(validated.cards.length, 2);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('contract validation rejects malformed Batch v1 payloads and documents parseBatchJson discrepancies', () => {
  const baseCard: Draft = {
    question: 'What is ATP?',
    answer: 'Adenosine triphosphate',
    excerpt: 'ATP: Adenosine triphosphate',
    location: 'Line 1',
    generator: 'definition',
    confidence: 0.95,
    key: '0123456789abcdef0123456789abcdef',
  };

  const invalidPayloads: unknown[] = [
    { version: 2, source: 's', subject: 'sub', cards: [] },
    { version: 1, source: '   ', subject: 'sub', cards: [] },
    { version: 1, source: 's', subject: 'sub', cards: [], complete: true },
    { version: 1, source: 's', subject: 'sub', cards: [{ ...baseCard, key: undefined }] },
    { version: 1, source: 's', subject: 'sub', cards: [{ ...baseCard, extra: true }] },
    { version: 1, source: 's', subject: 'sub', cards: [{ ...baseCard, explanation: null }] },
    { version: 1, source: 's', subject: 'sub', cards: [{ ...baseCard, image: 'file:///tmp/page.png' }] },
    { version: 1, source: 's', subject: 'sub', cards: [{ ...baseCard, image: 'https://example.com/a.png' }] },
    { version: 1, source: 's', subject: 'sub', cards: [{ ...baseCard, image: 'data:image/svg+xml;base64,PHN2Zz4=' }] },
    { version: 1, source: 's', subject: 'sub', cards: [{ ...baseCard, mask: { x: 0.8, y: 0.1, width: 0.4, height: 0.2 } }] },
  ];

  for (const payload of invalidPayloads) {
    const schemaErrors = validateAgainstJsonSchema(batchSchema, batchSchema, payload);
    const contractCheck = validateBatchV1(payload);
    const isMaskOverflow =
      typeof payload === 'object' &&
      payload !== null &&
      'cards' in payload &&
      Array.isArray((payload as { cards: unknown[] }).cards) &&
      typeof (payload as { cards: Array<{ mask?: { x: number; width: number } }> }).cards[0]?.mask?.x === 'number' &&
      (payload as { cards: Array<{ mask: { x: number; width: number } }> }).cards[0].mask.x +
        (payload as { cards: Array<{ mask: { x: number; width: number } }> }).cards[0].mask.width >
        1;

    if (!isMaskOverflow) {
      assert.ok(schemaErrors.length > 0, `Expected schema rejection for ${JSON.stringify(payload)}`);
    }
    assert.equal(contractCheck.valid, false, `Expected validateBatchV1 rejection for ${JSON.stringify(payload)}`);
  }

  // Documented discrepancy: NOISE_VALUES card is valid per Batch v1 schema & engine validation,
  // but parseBatchJson filters it out.
  const noiseBatch: Batch = {
    version: 1,
    source: 'cs-notes.md',
    subject: 'Computer Science',
    cards: [
      {
        ...baseCard,
        question: 'None',
        answer: 'Python singleton representing absence of a value',
        excerpt: 'None: Python singleton representing absence of a value',
      },
    ],
  };
  assert.deepEqual(validateAgainstJsonSchema(batchSchema, batchSchema, noiseBatch), []);
  assert.deepEqual(validateBatchV1(noiseBatch), { valid: true });
  assert.equal(validateBatch(noiseBatch).cards.length, 1);

  const parsedNoise = parseBatchJson(JSON.stringify(noiseBatch));
  assert.ok(!('error' in parsedNoise));
  assert.equal(parsedNoise.filtered, 1);
  assert.equal(parsedNoise.batch.cards.length, 0);

  // Batch.complete is an internal UI option excluded from the portable wire schema;
  // parseBatchJson must not forward complete:true from untrusted JSON input.
  const wireWithComplete = {
    version: 1,
    source: 'notes.md',
    subject: 'Biology',
    complete: true,
    cards: [baseCard],
  };
  const parsedWithComplete = parseBatchJson(JSON.stringify(wireWithComplete));
  assert.ok(!('error' in parsedWithComplete));
  assert.equal('complete' in parsedWithComplete.batch, false);
});
