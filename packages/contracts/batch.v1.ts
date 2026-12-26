export const BATCH_SCHEMA_VERSION = 1 as const;

export const ALLOWED_DATA_IMAGE_URI_RE =
  /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/i;

export type MaskV1 = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DraftV1 = {
  question: string;
  answer: string;
  excerpt: string;
  location: string;
  generator: string;
  confidence: number;
  key: string;
  explanation?: string;
  image?: string;
  mask?: MaskV1;
};

export type BatchV1 = {
  version: 1;
  source: string;
  subject: string;
  cards: DraftV1[];
};

const BATCH_KEYS = new Set(['version', 'source', 'subject', 'cards']);
const DRAFT_KEYS = new Set([
  'question',
  'answer',
  'excerpt',
  'location',
  'generator',
  'confidence',
  'key',
  'explanation',
  'image',
  'mask',
]);
const MASK_KEYS = new Set(['x', 'y', 'width', 'height']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertNonEmptyString(value: unknown, path: string, errors: string[]): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    errors.push(`${path}: must be a non-empty string`);
  }
}

function validateMask(value: unknown, path: string, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: must be an object`);
    return;
  }
  for (const key of Object.keys(value)) {
    if (!MASK_KEYS.has(key)) {
      errors.push(`${path}.${key}: unexpected property`);
    }
  }
  const { x, y, width, height } = value;
  for (const [name, num] of [
    ['x', x],
    ['y', y],
    ['width', width],
    ['height', height],
  ] as const) {
    if (typeof num !== 'number' || !Number.isFinite(num)) {
      errors.push(`${path}.${name}: must be a finite number`);
    }
  }
  if (
    typeof x === 'number' &&
    typeof y === 'number' &&
    typeof width === 'number' &&
    typeof height === 'number' &&
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(width) &&
    Number.isFinite(height)
  ) {
    if (x < 0 || x > 1) errors.push(`${path}.x: must be within [0, 1]`);
    if (y < 0 || y > 1) errors.push(`${path}.y: must be within [0, 1]`);
    if (width <= 0 || width > 1) errors.push(`${path}.width: must be within (0, 1]`);
    if (height <= 0 || height > 1) errors.push(`${path}.height: must be within (0, 1]`);
    if (x + width > 1.001) errors.push(`${path}: x + width must not exceed 1`);
    if (y + height > 1.001) errors.push(`${path}: y + height must not exceed 1`);
  }
}

export function validateBatchV1(value: unknown): { valid: true } | { valid: false; errors: string[] } {
  const errors: string[] = [];
  if (!isPlainObject(value)) {
    return { valid: false, errors: ['root: must be an object'] };
  }
  for (const key of Object.keys(value)) {
    if (!BATCH_KEYS.has(key)) {
      errors.push(`root.${key}: unexpected property`);
    }
  }
  if (value.version !== BATCH_SCHEMA_VERSION) {
    errors.push(`root.version: must equal ${BATCH_SCHEMA_VERSION}`);
  }
  assertNonEmptyString(value.source, 'root.source', errors);
  assertNonEmptyString(value.subject, 'root.subject', errors);
  if (!Array.isArray(value.cards)) {
    errors.push('root.cards: must be an array');
    return { valid: false, errors };
  }

  value.cards.forEach((card, index) => {
    const prefix = `root.cards[${index}]`;
    if (!isPlainObject(card)) {
      errors.push(`${prefix}: must be an object`);
      return;
    }
    for (const key of Object.keys(card)) {
      if (!DRAFT_KEYS.has(key)) {
        errors.push(`${prefix}.${key}: unexpected property`);
      }
    }
    assertNonEmptyString(card.question, `${prefix}.question`, errors);
    assertNonEmptyString(card.answer, `${prefix}.answer`, errors);
    if (typeof card.excerpt !== 'string') {
      errors.push(`${prefix}.excerpt: must be a string`);
    }
    assertNonEmptyString(card.location, `${prefix}.location`, errors);
    assertNonEmptyString(card.generator, `${prefix}.generator`, errors);
    if (
      typeof card.confidence !== 'number' ||
      !Number.isFinite(card.confidence) ||
      card.confidence < 0 ||
      card.confidence > 1
    ) {
      errors.push(`${prefix}.confidence: must be a finite number within [0, 1]`);
    }
    assertNonEmptyString(card.key, `${prefix}.key`, errors);

    if (card.explanation !== undefined && typeof card.explanation !== 'string') {
      errors.push(`${prefix}.explanation: must be a string when present`);
    }
    if (card.image !== undefined) {
      if (typeof card.image !== 'string' || !ALLOWED_DATA_IMAGE_URI_RE.test(card.image)) {
        errors.push(
          `${prefix}.image: must be a base64 data:image/(png|jpeg|webp) URI when present`,
        );
      }
    }
    if (card.mask !== undefined) {
      validateMask(card.mask, `${prefix}.mask`, errors);
    }
  });

  return errors.length === 0 ? { valid: true } : { valid: false, errors };
}
