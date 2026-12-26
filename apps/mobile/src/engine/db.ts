import type { SQLiteDatabase } from 'expo-sqlite';
import type { Preferences, Review, StudyCard } from '../types';
import {
  AUTO_APPROVE_CONFIDENCE,
  DEFAULT_PREFERENCES,
  ENGINE_SCHEMA_VERSION,
  isAllowedImageUri,
  mergePreferences,
  normalizeQaKey,
  normalizeQuestionKey,
  safeParseMask,
} from './validation';

export type CardStatus = 'active' | 'pending' | 'archived' | 'rejected';

export type CardRow = {
  id: string;
  key: string;
  dedup_key: string;
  qa_key: string;
  question_key: string;
  content_hash: string;
  subject: string;
  source: string;
  question: string;
  answer: string;
  excerpt: string;
  location: string;
  generator: string;
  confidence: number;
  explanation: string | null;
  image: string | null;
  mask_json: string | null;
  status: CardStatus;
  previous_status: CardStatus | null;
  replaces_card_id: string | null;
  bookmarked: number;
  due: number;
  reviews: number;
  mistakes: number;
  buried_until: number | null;
  fsrs_json: string;
  revision: number;
  created_at: number;
  updated_at: number;
};

export type ReviewRow = {
  id: string;
  card_id: string;
  at: number;
  good: number;
  ms: number;
  subject: string;
  source: string;
  revlog_json: string | null;
};

export type UndoRow = {
  seq: number;
  action_type: 'good' | 'again' | 'skip';
  card_id: string;
  review_id: string | null;
  prev_due: number;
  prev_reviews: number;
  prev_mistakes: number;
  prev_buried_until: number | null;
  prev_fsrs_json: string;
  prev_updated_at: number;
  revlog_json: string | null;
  created_at: number;
};

export type RevisionRow = {
  id: number;
  card_id: string;
  revision: number;
  content_hash: string;
  question: string;
  answer: string;
  excerpt: string;
  location: string;
  generator: string;
  confidence: number;
  explanation: string | null;
  image: string | null;
  mask_json: string | null;
  source: string;
  subject: string;
  recorded_at: number;
};

export function migrateDatabase(db: SQLiteDatabase): void {
  // Reject future or invalid schemas BEFORE issuing any writes or PRAGMAs
  const hasMeta = db.getFirstSync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
    [],
  );
  let preExistingVersion: number | null = null;
  if (hasMeta) {
    const versionRow = db.getFirstSync<{ value: string }>(
      'SELECT value FROM meta WHERE key = ?',
      ['schema_version'],
    );
    if (versionRow) {
      const parsed = Number(versionRow.value);
      if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid database schema version: ${versionRow.value}`);
      }
      if (parsed > ENGINE_SCHEMA_VERSION) {
        throw new Error(
          `Database schema version ${parsed} is newer than supported version ${ENGINE_SCHEMA_VERSION}.`,
        );
      }
      preExistingVersion = parsed;
    }
  }

  db.execSync('PRAGMA foreign_keys = ON;');
  db.withTransactionSync(() => {
    db.execSync(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cards (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL,
        dedup_key TEXT NOT NULL UNIQUE,
        qa_key TEXT NOT NULL,
        question_key TEXT NOT NULL DEFAULT '',
        content_hash TEXT NOT NULL,
        subject TEXT NOT NULL,
        source TEXT NOT NULL,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        excerpt TEXT NOT NULL,
        location TEXT NOT NULL,
        generator TEXT NOT NULL,
        confidence REAL NOT NULL,
        explanation TEXT,
        image TEXT,
        mask_json TEXT,
        status TEXT NOT NULL CHECK (status IN ('active', 'pending', 'archived', 'rejected')),
        previous_status TEXT CHECK (previous_status IS NULL OR previous_status IN ('active', 'pending', 'archived', 'rejected')),
        replaces_card_id TEXT,
        bookmarked INTEGER NOT NULL DEFAULT 0,
        due INTEGER NOT NULL,
        reviews INTEGER NOT NULL DEFAULT 0,
        mistakes INTEGER NOT NULL DEFAULT 0,
        buried_until INTEGER,
        fsrs_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_cards_status_due ON cards(status, due);
      CREATE INDEX IF NOT EXISTS idx_cards_qa_key ON cards(qa_key);
      CREATE INDEX IF NOT EXISTS idx_cards_replaces ON cards(replaces_card_id);
      CREATE INDEX IF NOT EXISTS idx_cards_subject ON cards(subject);
      CREATE INDEX IF NOT EXISTS idx_cards_source ON cards(source);

      CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY,
        card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
        at INTEGER NOT NULL,
        good INTEGER NOT NULL CHECK (good IN (0, 1)),
        ms INTEGER NOT NULL,
        subject TEXT NOT NULL,
        source TEXT NOT NULL,
        revlog_json TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_reviews_at ON reviews(at DESC);
      CREATE INDEX IF NOT EXISTS idx_reviews_card ON reviews(card_id, at DESC);

      CREATE TABLE IF NOT EXISTS undo_stack (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        action_type TEXT NOT NULL CHECK (action_type IN ('good', 'again', 'skip')),
        card_id TEXT NOT NULL,
        review_id TEXT,
        prev_due INTEGER NOT NULL,
        prev_reviews INTEGER NOT NULL,
        prev_mistakes INTEGER NOT NULL,
        prev_buried_until INTEGER,
        prev_fsrs_json TEXT NOT NULL,
        prev_updated_at INTEGER NOT NULL,
        revlog_json TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS card_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        excerpt TEXT NOT NULL,
        location TEXT NOT NULL,
        generator TEXT NOT NULL,
        confidence REAL NOT NULL,
        explanation TEXT,
        image TEXT,
        mask_json TEXT,
        source TEXT NOT NULL,
        subject TEXT NOT NULL,
        recorded_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_revisions_card ON card_revisions(card_id, revision DESC);
    `);

    const columns = db.getAllSync<{ name: string }>('PRAGMA table_info(cards)', []);
    if (!columns.some((col) => col.name === 'question_key')) {
      db.execSync("ALTER TABLE cards ADD COLUMN question_key TEXT NOT NULL DEFAULT ''");
    }
    db.execSync('CREATE INDEX IF NOT EXISTS idx_cards_question_key ON cards(question_key);');

    // One-time migration steps when upgrading from schema < 2
    if (preExistingVersion !== null && preExistingVersion < 2) {
      // Backfill question_key for any migrated rows
      const missingQuestionKey = db.getAllSync<Pick<CardRow, 'id' | 'subject' | 'source' | 'question'>>(
        "SELECT id, subject, source, question FROM cards WHERE question_key = ''",
        [],
      );
      for (const row of missingQuestionKey) {
        db.runSync('UPDATE cards SET question_key = ? WHERE id = ?', [
          normalizeQuestionKey(row.subject, row.source, row.question),
          row.id,
        ]);
      }

      // Security hardening on migration: strip any disallowed image URIs
      const cardImages = db.getAllSync<{ id: string; image: string }>(
        'SELECT id, image FROM cards WHERE image IS NOT NULL',
        [],
      );
      for (const row of cardImages) {
        if (!isAllowedImageUri(row.image)) {
          db.runSync('UPDATE cards SET image = NULL WHERE id = ?', [row.id]);
        }
      }
      const revImages = db.getAllSync<{ id: number; image: string }>(
        'SELECT id, image FROM card_revisions WHERE image IS NOT NULL',
        [],
      );
      for (const row of revImages) {
        if (!isAllowedImageUri(row.image)) {
          db.runSync('UPDATE card_revisions SET image = NULL WHERE id = ?', [row.id]);
        }
      }

      // Enforce autoApprove confidence >= 0.85 on unreviewed active cards during v1 -> v2 migration ONLY
      // (so manually approved low-confidence cards stay approved on subsequent init/reopen).
      db.runSync(
        "UPDATE cards SET status = 'pending' WHERE status = 'active' AND reviews = 0 AND confidence < ?",
        [AUTO_APPROVE_CONFIDENCE],
      );
    }

    // One-time migration for schema < 3: recompute qa_key as a JSON tuple (no embedded NUL bytes)
    // so iOS expo-sqlite C-string binding/reading never truncates the answer segment.
    if (preExistingVersion !== null && preExistingVersion < 3) {
      const allCards = db.getAllSync<Pick<CardRow, 'id' | 'subject' | 'question' | 'answer' | 'qa_key'>>(
        'SELECT id, subject, question, answer, qa_key FROM cards',
        [],
      );
      for (const row of allCards) {
        const nextQaKey = normalizeQaKey(row.subject, row.question, row.answer);
        if (row.qa_key !== nextQaKey) {
          db.runSync('UPDATE cards SET qa_key = ? WHERE id = ?', [nextQaKey, row.id]);
        }
      }
    }

    if (preExistingVersion === null) {
      db.runSync('INSERT INTO meta (key, value) VALUES (?, ?)', [
        'schema_version',
        String(ENGINE_SCHEMA_VERSION),
      ]);
    } else if (preExistingVersion < ENGINE_SCHEMA_VERSION) {
      db.runSync('UPDATE meta SET value = ? WHERE key = ?', [
        String(ENGINE_SCHEMA_VERSION),
        'schema_version',
      ]);
    }

    const existingPrefs = db.getFirstSync<{ value: string }>(
      'SELECT value FROM meta WHERE key = ?',
      ['prefs'],
    );
    if (!existingPrefs) {
      db.runSync('INSERT INTO meta (key, value) VALUES (?, ?)', [
        'prefs',
        JSON.stringify(DEFAULT_PREFERENCES),
      ]);
    }
  });
}

export function rowToStudyCard(row: CardRow): StudyCard {
  const card: StudyCard = {
    id: row.id,
    key: row.key,
    subject: row.subject,
    source: row.source,
    question: row.question,
    answer: row.answer,
    excerpt: row.excerpt,
    location: row.location,
    generator: row.generator,
    confidence: row.confidence,
    bookmarked: row.bookmarked === 1,
    due: row.due,
    reviews: row.reviews,
    mistakes: row.mistakes,
  };
  if (row.explanation !== null) card.explanation = row.explanation;
  if (row.image !== null && isAllowedImageUri(row.image)) card.image = row.image;
  const mask = safeParseMask(row.mask_json);
  if (mask !== undefined) card.mask = mask;
  return card;
}

export function rowToReview(row: ReviewRow): Review {
  return {
    id: row.id,
    cardId: row.card_id,
    at: row.at,
    good: row.good === 1,
    ms: row.ms,
    subject: row.subject,
    source: row.source,
  };
}

export function loadPreferences(db: SQLiteDatabase): Preferences {
  const row = db.getFirstSync<{ value: string }>(
    'SELECT value FROM meta WHERE key = ?',
    ['prefs'],
  );
  if (!row) return { ...DEFAULT_PREFERENCES };
  try {
    return mergePreferences(JSON.parse(row.value));
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function savePreferences(db: SQLiteDatabase, prefs: Preferences): void {
  db.runSync(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ['prefs', JSON.stringify(prefs)],
  );
}

export function recordRevisionSnapshot(
  db: SQLiteDatabase,
  row: CardRow,
  recordedAt: number,
): void {
  db.runSync(
    `INSERT INTO card_revisions (
      card_id, revision, content_hash, question, answer, excerpt, location,
      generator, confidence, explanation, image, mask_json, source, subject, recorded_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.revision,
      row.content_hash,
      row.question,
      row.answer,
      row.excerpt,
      row.location,
      row.generator,
      row.confidence,
      row.explanation,
      row.image,
      row.mask_json,
      row.source,
      row.subject,
      recordedAt,
    ],
  );
}

export function getCardById(db: SQLiteDatabase, id: string): CardRow | null {
  return db.getFirstSync<CardRow>('SELECT * FROM cards WHERE id = ?', [id]);
}

export function getAllCards(db: SQLiteDatabase): CardRow[] {
  return db.getAllSync<CardRow>('SELECT * FROM cards ORDER BY created_at ASC, id ASC', []);
}

export function getAllReviews(db: SQLiteDatabase): ReviewRow[] {
  return db.getAllSync<ReviewRow>('SELECT * FROM reviews ORDER BY at DESC, rowid DESC', []);
}

export function getUndoCount(db: SQLiteDatabase): number {
  const row = db.getFirstSync<{ count: number }>('SELECT COUNT(*) as count FROM undo_stack', []);
  return row ? row.count : 0;
}
