import type { Batch, Draft, Preferences } from '../types';

export const ENGINE_SCHEMA_VERSION = 3;
export const BACKUP_VERSION = 1;
export const AUTO_APPROVE_CONFIDENCE = 0.85;

export const DEFAULT_PREFERENCES: Preferences = {
  retention: 0.9,
  newLimit: 20,
  minutes: 15,
  theme: 'system',
  examSubject: '',
  examDate: '',
  autoApprove: true,
};

export type NormalizedDraft = {
  question: string;
  answer: string;
  excerpt: string;
  location: string;
  generator: string;
  confidence: number;
  key: string;
  explanation?: string;
  image?: string;
  mask?: { x: number; y: number; width: number; height: number };
};

export function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function normalizeSubjectKey(subject: string): string {
  return normalizeText(subject) || 'general';
}

export function normalizeDedupKey(subject: string, source: string, key: string): string {
  return `${normalizeSubjectKey(subject)}::${normalizeText(source)}::${normalizeText(key)}`;
}

export function normalizeQaKey(subject: string, question: string, answer: string): string {
  return JSON.stringify([
    normalizeSubjectKey(subject),
    normalizeText(question),
    normalizeText(answer),
  ]);
}

export function assertNoNul(value: string, field: string): string {
  if (value.includes('\0')) {
    throw new Error(`Invalid ${field}: NUL byte is not allowed`);
  }
  return value;
}

export function normalizeQuestionKey(subject: string, source: string, question: string): string {
  return `${normalizeSubjectKey(subject)}::${normalizeText(source)}::q::${normalizeText(question)}`;
}

const EMBEDDED_IMAGE_RE =
  /^data:image\/(?:png|jpeg|webp);base64,(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/i;

export function isAllowedImageUri(value: string): boolean {
  const trimmed = value.trim();
  const commaIdx = trimmed.indexOf(',');
  if (commaIdx < 0 || commaIdx === trimmed.length - 1) return false;
  return EMBEDDED_IMAGE_RE.test(trimmed);
}

export function validateImageUri(value: unknown, field = 'draft.image'): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new Error(`Invalid ${field}: expected string`);
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!isAllowedImageUri(trimmed)) {
    throw new Error(
      `Invalid ${field}: only embedded data:image/png, data:image/jpeg, or data:image/webp base64 URIs are allowed`,
    );
  }
  return trimmed;
}

/**
 * Pure JS deterministic 64-bit hex hash (safe for Hermes, web, and Node).
 * Combines two FNV-1a-style 32-bit streams to keep collision risk negligible.
 */
export function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${p1}${p2}`;
}

export function computeContentHash(draft: NormalizedDraft): string {
  const payload = JSON.stringify({
    question: normalizeText(draft.question),
    answer: normalizeText(draft.answer),
    excerpt: draft.excerpt.trim(),
    location: draft.location.trim(),
    generator: draft.generator.trim(),
    confidence: Math.round(draft.confidence * 10000) / 10000,
    explanation: draft.explanation?.trim() ?? null,
    image: draft.image?.trim() ?? null,
    mask: draft.mask
      ? {
          x: draft.mask.x,
          y: draft.mask.y,
          width: draft.mask.width,
          height: draft.mask.height,
        }
      : null,
  });
  return stableHash(payload);
}

export function hasSubstantiveQaChange(
  existing: { question: string; answer: string },
  incoming: { question: string; answer: string },
): boolean {
  return (
    normalizeText(existing.question) !== normalizeText(incoming.question) ||
    normalizeText(existing.answer) !== normalizeText(incoming.answer)
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid ${field}: expected string`);
  }
  assertNoNul(value, field);
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Invalid ${field}: cannot be empty`);
  }
  return trimmed;
}

function asOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new Error(`Invalid ${field}: expected string`);
  }
  assertNoNul(value, field);
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function validateMask(
  value: unknown,
): { x: number; y: number; width: number; height: number } | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) {
    throw new Error('Invalid mask: expected object');
  }
  const { x, y, width, height } = value;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > 1.001 ||
    y + height > 1.001
  ) {
    throw new Error('Invalid mask: coordinates must be normalized within 0..1 with positive width and height');
  }
  return { x, y, width, height };
}

export function normalizeDraft(raw: unknown): NormalizedDraft {
  if (!isRecord(raw)) {
    throw new Error('Invalid draft: expected object');
  }
  const question = asNonEmptyString(raw.question, 'draft.question');
  const answer = asNonEmptyString(raw.answer, 'draft.answer');
  const excerpt =
    typeof raw.excerpt === 'string' ? assertNoNul(raw.excerpt, 'draft.excerpt').trim() : '';
  const location =
    typeof raw.location === 'string' ? assertNoNul(raw.location, 'draft.location').trim() : '';
  const generator =
    typeof raw.generator === 'string' ? assertNoNul(raw.generator, 'draft.generator').trim() : '';

  if (typeof raw.confidence !== 'number' || !Number.isFinite(raw.confidence)) {
    throw new Error('Invalid draft.confidence: expected finite number');
  }
  const confidence = Math.min(1, Math.max(0, raw.confidence));

  const fallbackKey = `${normalizeText(question)}::${normalizeText(answer)}`;
  const rawKey = typeof raw.key === 'string' ? assertNoNul(raw.key, 'draft.key').trim() : '';
  const key = rawKey || `qa_${stableHash(fallbackKey)}`;

  const explanation = asOptionalString(raw.explanation, 'draft.explanation');
  const image = validateImageUri(raw.image, 'draft.image');
  const mask = validateMask(raw.mask);

  const normalized: NormalizedDraft = {
    question,
    answer,
    excerpt,
    location,
    generator,
    confidence,
    key,
  };
  if (explanation !== undefined) normalized.explanation = explanation;
  if (image !== undefined) normalized.image = image;
  if (mask !== undefined) normalized.mask = mask;
  return normalized;
}

export function validateBatch(raw: Batch & { complete?: boolean }): {
  version: 1;
  source: string;
  subject: string;
  cards: NormalizedDraft[];
  complete: boolean;
} {
  if (!isRecord(raw)) {
    throw new Error('Invalid batch: expected object');
  }
  if (raw.version !== 1) {
    throw new Error(`Unsupported batch version: ${String(raw.version)}`);
  }
  if (raw.complete !== undefined && typeof raw.complete !== 'boolean') {
    throw new Error('Invalid batch.complete: expected boolean');
  }
  const source = asNonEmptyString(raw.source, 'batch.source');
  const subject = asNonEmptyString(raw.subject, 'batch.subject');
  if (!Array.isArray(raw.cards)) {
    throw new Error('Invalid batch.cards: expected array');
  }
  return {
    version: 1,
    source,
    subject,
    cards: raw.cards.map((c) => normalizeDraft(c)),
    complete: raw.complete === true,
  };
}

export function validatePreferences(raw: unknown): Preferences {
  if (!isRecord(raw)) {
    throw new Error('Invalid preferences: expected object');
  }
  const { retention, newLimit, minutes, theme, examSubject, examDate, autoApprove } = raw;
  if (typeof retention !== 'number' || !Number.isFinite(retention) || retention <= 0 || retention >= 1) {
    throw new Error('Invalid preferences.retention: must be strictly between 0 and 1');
  }
  if (typeof newLimit !== 'number' || !Number.isFinite(newLimit) || newLimit < 0) {
    throw new Error('Invalid preferences.newLimit: must be a non-negative number');
  }
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) {
    throw new Error('Invalid preferences.minutes: must be a non-negative number');
  }
  if (theme !== 'system' && theme !== 'dark' && theme !== 'light') {
    throw new Error('Invalid preferences.theme: must be "system", "dark", or "light"');
  }
  if (typeof examSubject !== 'string') {
    throw new Error('Invalid preferences.examSubject: expected string');
  }
  assertNoNul(examSubject, 'preferences.examSubject');
  if (typeof examDate !== 'string') {
    throw new Error('Invalid preferences.examDate: expected string');
  }
  assertNoNul(examDate, 'preferences.examDate');
  if (typeof autoApprove !== 'boolean') {
    throw new Error('Invalid preferences.autoApprove: expected boolean');
  }
  return {
    retention,
    newLimit: Math.floor(newLimit),
    minutes,
    theme,
    examSubject: examSubject.trim(),
    examDate: examDate.trim(),
    autoApprove,
  };
}

export function mergePreferences(raw: unknown): Preferences {
  if (!isRecord(raw)) return { ...DEFAULT_PREFERENCES };
  try {
    return validatePreferences({
      ...DEFAULT_PREFERENCES,
      ...raw,
    });
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function safeParseMask(json: string | null): { x: number; y: number; width: number; height: number } | undefined {
  if (!json) return undefined;
  const parsed: unknown = JSON.parse(json);
  return validateMask(parsed);
}

export function makeUniqueId(prefix: string, seed: number): string {
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(36)
    .padStart(6, '0');
  return `${prefix}_${seed.toString(36)}_${rand}`;
}
