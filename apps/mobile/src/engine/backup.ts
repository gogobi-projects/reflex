import type { SQLiteDatabase } from 'expo-sqlite';
import type { Preferences } from '../types';
import type { CardRow, CardStatus, ReviewRow, RevisionRow, UndoRow } from './db';
import { parseSerializedFsrsCard } from './scheduler';
import {
  BACKUP_VERSION,
  assertNoNul,
  isRecord,
  normalizeQaKey,
  normalizeQuestionKey,
  safeParseMask,
  validateImageUri,
  validatePreferences,
} from './validation';

export type BackupPayload = {
  version: 1;
  exportedAt: number;
  prefs: Preferences;
  cards: CardRow[];
  reviews: ReviewRow[];
  undo: UndoRow[];
  revisions: RevisionRow[];
};

const VALID_STATUSES = new Set<string>(['active', 'pending', 'archived', 'rejected']);
const VALID_UNDO_ACTIONS = new Set<string>(['good', 'again', 'skip']);

function assertString(v: unknown, label: string): string {
  if (typeof v !== 'string') throw new Error(`Invalid backup ${label}: expected string`);
  return assertNoNul(v, `backup ${label}`);
}

function assertNullableString(v: unknown, label: string): string | null {
  if (v === null) return null;
  if (typeof v !== 'string') throw new Error(`Invalid backup ${label}: expected string or null`);
  return assertNoNul(v, `backup ${label}`);
}

function assertFiniteNumber(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`Invalid backup ${label}: expected finite number`);
  }
  return v;
}

function assertNullableNumber(v: unknown, label: string): number | null {
  if (v === null) return null;
  return assertFiniteNumber(v, label);
}

function assertInt(v: unknown, label: string, min = 0): number {
  const n = assertFiniteNumber(v, label);
  if (!Number.isInteger(n) || n < min) {
    throw new Error(`Invalid backup ${label}: expected integer >= ${min}`);
  }
  return n;
}

function validateCardRow(raw: unknown, idx: number): CardRow {
  if (!isRecord(raw)) throw new Error(`Invalid backup card[${idx}]: expected object`);
  const status = assertString(raw.status, `card[${idx}].status`);
  if (!VALID_STATUSES.has(status)) {
    throw new Error(`Invalid backup card[${idx}].status: ${status}`);
  }
  const previousStatus = assertNullableString(raw.previous_status, `card[${idx}].previous_status`);
  if (previousStatus !== null && !VALID_STATUSES.has(previousStatus)) {
    throw new Error(`Invalid backup card[${idx}].previous_status: ${previousStatus}`);
  }
  const bookmarked = assertInt(raw.bookmarked, `card[${idx}].bookmarked`, 0);
  if (bookmarked !== 0 && bookmarked !== 1) {
    throw new Error(`Invalid backup card[${idx}].bookmarked: expected 0 or 1`);
  }
  const fsrsJson = assertString(raw.fsrs_json, `card[${idx}].fsrs_json`);
  // Validate serialized FSRS-6 state before accepting the backup
  parseSerializedFsrsCard(fsrsJson);

  const image = assertNullableString(raw.image, `card[${idx}].image`);
  if (image !== null) {
    validateImageUri(image, `card[${idx}].image`);
  }
  const maskJson = assertNullableString(raw.mask_json, `card[${idx}].mask_json`);
  if (maskJson !== null) {
    safeParseMask(maskJson);
  }

  const subject = assertString(raw.subject, `card[${idx}].subject`);
  const source = assertString(raw.source, `card[${idx}].source`);
  const question = assertString(raw.question, `card[${idx}].question`);
  const answer = assertString(raw.answer, `card[${idx}].answer`);
  // Always recompute qa_key from normalized fields so legacy NUL-delimited backups migrate cleanly.
  if (raw.qa_key !== undefined && typeof raw.qa_key !== 'string') {
    throw new Error(`Invalid backup card[${idx}].qa_key: expected string`);
  }
  const qaKey = normalizeQaKey(subject, question, answer);
  const questionKey =
    raw.question_key === undefined
      ? normalizeQuestionKey(subject, source, question)
      : assertString(raw.question_key, `card[${idx}].question_key`);

  return {
    id: assertString(raw.id, `card[${idx}].id`),
    key: assertString(raw.key, `card[${idx}].key`),
    dedup_key: assertString(raw.dedup_key, `card[${idx}].dedup_key`),
    qa_key: qaKey,
    question_key: questionKey,
    content_hash: assertString(raw.content_hash, `card[${idx}].content_hash`),
    subject,
    source,
    question,
    answer,
    excerpt: assertString(raw.excerpt, `card[${idx}].excerpt`),
    location: assertString(raw.location, `card[${idx}].location`),
    generator: assertString(raw.generator, `card[${idx}].generator`),
    confidence: assertFiniteNumber(raw.confidence, `card[${idx}].confidence`),
    explanation: assertNullableString(raw.explanation, `card[${idx}].explanation`),
    image,
    mask_json: maskJson,
    status: status as CardStatus,
    previous_status: previousStatus as CardStatus | null,
    replaces_card_id: assertNullableString(raw.replaces_card_id, `card[${idx}].replaces_card_id`),
    bookmarked,
    due: assertFiniteNumber(raw.due, `card[${idx}].due`),
    reviews: assertInt(raw.reviews, `card[${idx}].reviews`, 0),
    mistakes: assertInt(raw.mistakes, `card[${idx}].mistakes`, 0),
    buried_until: assertNullableNumber(raw.buried_until, `card[${idx}].buried_until`),
    fsrs_json: fsrsJson,
    revision: assertInt(raw.revision, `card[${idx}].revision`, 1),
    created_at: assertFiniteNumber(raw.created_at, `card[${idx}].created_at`),
    updated_at: assertFiniteNumber(raw.updated_at, `card[${idx}].updated_at`),
  };
}

function validateReviewRow(raw: unknown, idx: number, cardIds: Set<string>): ReviewRow {
  if (!isRecord(raw)) throw new Error(`Invalid backup review[${idx}]: expected object`);
  const cardId = assertString(raw.card_id, `review[${idx}].card_id`);
  if (!cardIds.has(cardId)) {
    throw new Error(`Invalid backup review[${idx}].card_id: missing card ${cardId}`);
  }
  const good = assertInt(raw.good, `review[${idx}].good`, 0);
  if (good !== 0 && good !== 1) {
    throw new Error(`Invalid backup review[${idx}].good: expected 0 or 1`);
  }
  return {
    id: assertString(raw.id, `review[${idx}].id`),
    card_id: cardId,
    at: assertFiniteNumber(raw.at, `review[${idx}].at`),
    good,
    ms: assertInt(raw.ms, `review[${idx}].ms`, 0),
    subject: assertString(raw.subject, `review[${idx}].subject`),
    source: assertString(raw.source, `review[${idx}].source`),
    revlog_json: assertNullableString(raw.revlog_json, `review[${idx}].revlog_json`),
  };
}

function validateUndoRow(raw: unknown, idx: number): UndoRow {
  if (!isRecord(raw)) throw new Error(`Invalid backup undo[${idx}]: expected object`);
  const actionType = assertString(raw.action_type, `undo[${idx}].action_type`);
  if (!VALID_UNDO_ACTIONS.has(actionType)) {
    throw new Error(`Invalid backup undo[${idx}].action_type: ${actionType}`);
  }
  const prevFsrsJson = assertString(raw.prev_fsrs_json, `undo[${idx}].prev_fsrs_json`);
  parseSerializedFsrsCard(prevFsrsJson);

  return {
    seq: assertInt(raw.seq, `undo[${idx}].seq`, 1),
    action_type: actionType as 'good' | 'again' | 'skip',
    card_id: assertString(raw.card_id, `undo[${idx}].card_id`),
    review_id: assertNullableString(raw.review_id, `undo[${idx}].review_id`),
    prev_due: assertFiniteNumber(raw.prev_due, `undo[${idx}].prev_due`),
    prev_reviews: assertInt(raw.prev_reviews, `undo[${idx}].prev_reviews`, 0),
    prev_mistakes: assertInt(raw.prev_mistakes, `undo[${idx}].prev_mistakes`, 0),
    prev_buried_until: assertNullableNumber(raw.prev_buried_until, `undo[${idx}].prev_buried_until`),
    prev_fsrs_json: prevFsrsJson,
    prev_updated_at: assertFiniteNumber(raw.prev_updated_at, `undo[${idx}].prev_updated_at`),
    revlog_json: assertNullableString(raw.revlog_json, `undo[${idx}].revlog_json`),
    created_at: assertFiniteNumber(raw.created_at, `undo[${idx}].created_at`),
  };
}

function validateRevisionRow(raw: unknown, idx: number, cardIds: Set<string>): RevisionRow {
  if (!isRecord(raw)) throw new Error(`Invalid backup revision[${idx}]: expected object`);
  const cardId = assertString(raw.card_id, `revision[${idx}].card_id`);
  if (!cardIds.has(cardId)) {
    throw new Error(`Invalid backup revision[${idx}].card_id: missing card ${cardId}`);
  }
  const image = assertNullableString(raw.image, `revision[${idx}].image`);
  if (image !== null) {
    validateImageUri(image, `revision[${idx}].image`);
  }
  const maskJson = assertNullableString(raw.mask_json, `revision[${idx}].mask_json`);
  if (maskJson !== null) {
    safeParseMask(maskJson);
  }
  return {
    id: assertInt(raw.id, `revision[${idx}].id`, 1),
    card_id: cardId,
    revision: assertInt(raw.revision, `revision[${idx}].revision`, 1),
    content_hash: assertString(raw.content_hash, `revision[${idx}].content_hash`),
    question: assertString(raw.question, `revision[${idx}].question`),
    answer: assertString(raw.answer, `revision[${idx}].answer`),
    excerpt: assertString(raw.excerpt, `revision[${idx}].excerpt`),
    location: assertString(raw.location, `revision[${idx}].location`),
    generator: assertString(raw.generator, `revision[${idx}].generator`),
    confidence: assertFiniteNumber(raw.confidence, `revision[${idx}].confidence`),
    explanation: assertNullableString(raw.explanation, `revision[${idx}].explanation`),
    image,
    mask_json: maskJson,
    source: assertString(raw.source, `revision[${idx}].source`),
    subject: assertString(raw.subject, `revision[${idx}].subject`),
    recorded_at: assertFiniteNumber(raw.recorded_at, `revision[${idx}].recorded_at`),
  };
}

export function exportBackup(db: SQLiteDatabase, prefs: Preferences, nowMs: number): string {
  const cards = db.getAllSync<CardRow>('SELECT * FROM cards ORDER BY created_at ASC, id ASC', []);
  const reviews = db.getAllSync<ReviewRow>('SELECT * FROM reviews ORDER BY at ASC, rowid ASC', []);
  const undo = db.getAllSync<UndoRow>('SELECT * FROM undo_stack ORDER BY seq ASC', []);
  const revisions = db.getAllSync<RevisionRow>('SELECT * FROM card_revisions ORDER BY id ASC', []);

  const payload: BackupPayload = {
    version: BACKUP_VERSION,
    exportedAt: nowMs,
    prefs,
    cards,
    reviews,
    undo,
    revisions,
  };
  return JSON.stringify(payload);
}

export function parseAndValidateBackup(json: string): BackupPayload {
  if (typeof json !== 'string' || !json.trim()) {
    throw new Error('Invalid backup: expected non-empty JSON string');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new Error(`Invalid backup JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(parsed)) {
    throw new Error('Invalid backup: expected object root');
  }
  if (parsed.version !== BACKUP_VERSION) {
    throw new Error(`Unsupported backup version: ${String(parsed.version)}`);
  }
  const exportedAt = assertFiniteNumber(parsed.exportedAt, 'exportedAt');
  const prefs = validatePreferences(parsed.prefs);

  if (!Array.isArray(parsed.cards)) throw new Error('Invalid backup cards: expected array');
  if (!Array.isArray(parsed.reviews)) throw new Error('Invalid backup reviews: expected array');
  if (!Array.isArray(parsed.undo)) throw new Error('Invalid backup undo: expected array');
  if (!Array.isArray(parsed.revisions)) throw new Error('Invalid backup revisions: expected array');

  const cardIds = new Set<string>();
  const dedupKeys = new Set<string>();
  const cards = parsed.cards.map((raw, i) => {
    const row = validateCardRow(raw, i);
    if (cardIds.has(row.id)) {
      throw new Error(`Invalid backup: duplicate card id ${row.id}`);
    }
    if (dedupKeys.has(row.dedup_key)) {
      throw new Error(`Invalid backup: duplicate dedup_key ${row.dedup_key}`);
    }
    cardIds.add(row.id);
    dedupKeys.add(row.dedup_key);
    return row;
  });

  const reviewIds = new Set<string>();
  const reviews = parsed.reviews.map((raw, i) => {
    const row = validateReviewRow(raw, i, cardIds);
    if (reviewIds.has(row.id)) {
      throw new Error(`Invalid backup: duplicate review id ${row.id}`);
    }
    reviewIds.add(row.id);
    return row;
  });

  const undo = parsed.undo.map((raw, i) => validateUndoRow(raw, i));
  const revisions = parsed.revisions.map((raw, i) => validateRevisionRow(raw, i, cardIds));

  return {
    version: BACKUP_VERSION,
    exportedAt,
    prefs,
    cards,
    reviews,
    undo,
    revisions,
  };
}
