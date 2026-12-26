import type { SQLiteDatabase } from 'expo-sqlite';
import type {
  Action,
  Batch,
  Draft,
  Preferences,
  Snapshot,
  StudyCard,
} from './types';
import { exportBackup, parseAndValidateBackup } from './engine/backup';
import {
  getAllCards,
  getAllReviews,
  getCardById,
  getUndoCount,
  loadPreferences,
  migrateDatabase,
  recordRevisionSnapshot,
  rowToReview,
  rowToStudyCard,
  savePreferences,
  type CardRow,
  type CardStatus,
  type UndoRow,
} from './engine/db';
import { buildStudyQueue, startOfNextLocalDay, type RankableCard } from './engine/ranking';
import {
  createInitialFsrsCard,
  parseSerializedFsrsCard,
  reviewFsrsCard,
  rollbackFsrsCard,
  type SerializedFsrsRevlog,
} from './engine/scheduler';
import {
  AUTO_APPROVE_CONFIDENCE,
  ENGINE_SCHEMA_VERSION,
  computeContentHash,
  hasSubstantiveQaChange,
  makeUniqueId,
  normalizeDedupKey,
  normalizeDraft,
  normalizeQaKey,
  normalizeQuestionKey,
  normalizeSubjectKey,
  normalizeText,
  stableHash,
  validateBatch,
  validatePreferences,
  type NormalizedDraft,
} from './engine/validation';

let database: SQLiteDatabase | null = null;

function requireDb(): SQLiteDatabase {
  if (!database) {
    throw new Error('Learning engine not initialized. Call init(db) first.');
  }
  return database;
}

export function init(db: SQLiteDatabase): void {
  migrateDatabase(db);
  database = db;
}

export function snapshot(): Snapshot {
  const db = requireDb();
  const nowMs = Date.now();
  const prefs = loadPreferences(db);
  const cardRows = getAllCards(db);
  const reviewRows = getAllReviews(db);
  const reviews = reviewRows.map(rowToReview);

  const cards: StudyCard[] = [];
  const pending: StudyCard[] = [];
  const archived: StudyCard[] = [];
  const activeRankable: RankableCard[] = [];

  for (const row of cardRows) {
    if (row.status === 'active') {
      const study = rowToStudyCard(row);
      cards.push(study);
      activeRankable.push({
        study,
        fsrsJson: row.fsrs_json,
        buriedUntil: row.buried_until,
        createdAt: row.created_at,
      });
    } else if (row.status === 'pending') {
      pending.push(rowToStudyCard(row));
    } else if (row.status === 'archived') {
      archived.push(rowToStudyCard(row));
    }
  }

  const queue = buildStudyQueue(activeRankable, reviews, prefs, nowMs);
  const canUndo = getUndoCount(db) > 0;

  return {
    cards,
    queue,
    pending,
    archived,
    reviews,
    prefs,
    canUndo,
  };
}

function updateCardContent(
  db: SQLiteDatabase,
  existing: CardRow,
  draft: NormalizedDraft,
  subject: string,
  source: string,
  nowMs: number,
  options?: {
    updateKeys?: boolean;
    status?: CardStatus;
    previousStatus?: CardStatus | null;
    clearBury?: boolean;
  },
): void {
  const nextContentHash = computeContentHash(draft);
  const nextMaskJson = draft.mask ? JSON.stringify(draft.mask) : null;
  const nextQaKey = normalizeQaKey(subject, draft.question, draft.answer);
  const nextQuestionKey = normalizeQuestionKey(subject, source, draft.question);

  let nextKey = existing.key;
  let nextDedupKey = existing.dedup_key;
  if (options?.updateKeys) {
    const candidateDedup = normalizeDedupKey(subject, source, draft.key);
    const conflict = db.getFirstSync<{ id: string }>(
      'SELECT id FROM cards WHERE dedup_key = ? AND id != ?',
      [candidateDedup, existing.id],
    );
    if (!conflict) {
      nextKey = draft.key;
      nextDedupKey = candidateDedup;
    }
  }

  const nextStatus = options?.status ?? existing.status;
  const nextPreviousStatus =
    options && 'previousStatus' in options ? (options.previousStatus ?? null) : existing.previous_status;
  const nextBuriedUntil = options?.clearBury ? null : existing.buried_until;
  const nextRevision = nextContentHash !== existing.content_hash ? existing.revision + 1 : existing.revision;

  if (nextContentHash !== existing.content_hash) {
    recordRevisionSnapshot(db, existing, nowMs);
  }

  db.runSync(
    `UPDATE cards SET
      key = ?, dedup_key = ?, qa_key = ?, question_key = ?, content_hash = ?,
      subject = ?, source = ?, question = ?, answer = ?,
      excerpt = ?, location = ?, generator = ?, confidence = ?,
      explanation = ?, image = ?, mask_json = ?,
      status = ?, previous_status = ?, buried_until = ?,
      revision = ?, updated_at = ?
     WHERE id = ?`,
    [
      nextKey,
      nextDedupKey,
      nextQaKey,
      nextQuestionKey,
      nextContentHash,
      subject,
      source,
      draft.question,
      draft.answer,
      draft.excerpt,
      draft.location,
      draft.generator,
      draft.confidence,
      draft.explanation ?? null,
      draft.image ?? null,
      nextMaskJson,
      nextStatus,
      nextPreviousStatus,
      nextBuriedUntil,
      nextRevision,
      nowMs,
      existing.id,
    ],
  );
}

export function ingest(batch: Batch & { complete?: boolean }): number {
  const db = requireDb();
  const normalizedBatch = validateBatch(batch);
  const nowMs = Date.now();
  let changed = 0;

  db.withTransactionSync(() => {
    const prefs = loadPreferences(db);
    const seenBaseCardIds = new Set<string>();
    const incomingQaKeys = new Set(
      normalizedBatch.cards.map((d) =>
        normalizeQaKey(normalizedBatch.subject, d.question, d.answer),
      ),
    );

    const queueRevisionForCard = (existing: CardRow, draft: NormalizedDraft, dedupKey: string, qaKey: string, questionKey: string, contentHash: string): boolean => {
      const pendingRev = db.getFirstSync<CardRow>(
        `SELECT * FROM cards WHERE replaces_card_id = ? AND status = 'pending' LIMIT 1`,
        [existing.id],
      );
      if (pendingRev) {
        if (pendingRev.content_hash === contentHash) {
          return false;
        }
        const nextRevDedup = `${dedupKey}::rev::${contentHash}`;
        recordRevisionSnapshot(db, pendingRev, nowMs);
        db.runSync(
          `UPDATE cards SET
            key = ?, dedup_key = ?, qa_key = ?, question_key = ?, content_hash = ?,
            subject = ?, source = ?, question = ?, answer = ?,
            excerpt = ?, location = ?, generator = ?, confidence = ?,
            explanation = ?, image = ?, mask_json = ?,
            revision = revision + 1, updated_at = ?
           WHERE id = ?`,
          [
            draft.key,
            nextRevDedup,
            qaKey,
            questionKey,
            contentHash,
            normalizedBatch.subject,
            normalizedBatch.source,
            draft.question,
            draft.answer,
            draft.excerpt,
            draft.location,
            draft.generator,
            draft.confidence,
            draft.explanation ?? null,
            draft.image ?? null,
            draft.mask ? JSON.stringify(draft.mask) : null,
            nowMs,
            pendingRev.id,
          ],
        );
        return true;
      }

      const rejectedRev = db.getFirstSync<{ id: string }>(
        `SELECT id FROM cards WHERE replaces_card_id = ? AND content_hash = ? AND status = 'rejected' LIMIT 1`,
        [existing.id, contentHash],
      );
      if (rejectedRev) {
        return false;
      }

      const revDedupKey = `${dedupKey}::rev::${contentHash}`;
      const revId = `rev_${stableHash(revDedupKey)}`;
      const initialFsrs = createInitialFsrsCard(revId, nowMs, prefs.retention);
      db.runSync(
        `INSERT INTO cards (
          id, key, dedup_key, qa_key, question_key, content_hash, subject, source,
          question, answer, excerpt, location, generator, confidence,
          explanation, image, mask_json, status, previous_status,
          replaces_card_id, bookmarked, due, reviews, mistakes,
          buried_until, fsrs_json, revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          revId,
          draft.key,
          revDedupKey,
          qaKey,
          questionKey,
          contentHash,
          normalizedBatch.subject,
          normalizedBatch.source,
          draft.question,
          draft.answer,
          draft.excerpt,
          draft.location,
          draft.generator,
          draft.confidence,
          draft.explanation ?? null,
          draft.image ?? null,
          draft.mask ? JSON.stringify(draft.mask) : null,
          'pending',
          null,
          existing.id,
          0,
          initialFsrs.dueAt,
          0,
          0,
          null,
          JSON.stringify(initialFsrs),
          existing.revision + 1,
          nowMs,
          nowMs,
        ],
      );
      return true;
    };

    const resolveUnreviewedStatus = (existingStatus: CardStatus, confidence: number): CardStatus => {
      if (confidence < AUTO_APPROVE_CONFIDENCE) return 'pending';
      if (existingStatus === 'active') return 'active';
      return prefs.autoApprove ? 'active' : 'pending';
    };

    for (const draft of normalizedBatch.cards) {
      const dedupKey = normalizeDedupKey(normalizedBatch.subject, normalizedBatch.source, draft.key);
      const qaKey = normalizeQaKey(normalizedBatch.subject, draft.question, draft.answer);
      const questionKey = normalizeQuestionKey(normalizedBatch.subject, normalizedBatch.source, draft.question);
      const contentHash = computeContentHash(draft);

      const existing = db.getFirstSync<CardRow>(
        'SELECT * FROM cards WHERE dedup_key = ?',
        [dedupKey],
      );

      if (existing) {
        seenBaseCardIds.add(existing.id);
        if (existing.content_hash === contentHash) {
          continue;
        }
        // Respect user archive/reject decisions on re-ingest
        if (existing.status === 'archived' || existing.status === 'rejected') {
          continue;
        }
        // Revision safety: never silently overwrite Q/A of a card with review history
        if (existing.reviews > 0 && hasSubstantiveQaChange(existing, draft)) {
          if (queueRevisionForCard(existing, draft, dedupKey, qaKey, questionKey, contentHash)) {
            changed += 1;
          }
          continue;
        }

        // Safe in-place update (unreviewed card OR metadata-only update on reviewed card)
        const nextStatus =
          existing.reviews === 0
            ? resolveUnreviewedStatus(existing.status, draft.confidence)
            : existing.status;
        updateCardContent(db, existing, draft, normalizedBatch.subject, normalizedBatch.source, nowMs, {
          status: nextStatus,
        });
        changed += 1;
        continue;
      }

      // Semantic duplicate check by normalized subject + question + answer
      const semanticDup = db.getFirstSync<{ id: string }>(
        'SELECT id FROM cards WHERE qa_key = ? AND replaces_card_id IS NULL LIMIT 1',
        [qaKey],
      );
      if (semanticDup) {
        seenBaseCardIds.add(semanticDup.id);
        continue;
      }

      // Revision detection for content-hashed parsers (e.g. TSV/CSV/Markdown where changing answer changes key):
      // Match an existing card with the same (subject, source, normalized question) whose old Q/A is absent from this batch.
      const sameQuestionCandidates = db.getAllSync<CardRow>(
        'SELECT * FROM cards WHERE question_key = ? AND replaces_card_id IS NULL',
        [questionKey],
      );
      const replacedTarget = sameQuestionCandidates.find(
        (candidate) =>
          candidate.status !== 'archived' &&
          candidate.status !== 'rejected' &&
          !incomingQaKeys.has(candidate.qa_key),
      );
      if (replacedTarget) {
        seenBaseCardIds.add(replacedTarget.id);
        if (replacedTarget.reviews > 0) {
          if (queueRevisionForCard(replacedTarget, draft, dedupKey, qaKey, questionKey, contentHash)) {
            changed += 1;
          }
          continue;
        }
        const nextStatus = resolveUnreviewedStatus(replacedTarget.status, draft.confidence);
        updateCardContent(db, replacedTarget, draft, normalizedBatch.subject, normalizedBatch.source, nowMs, {
          updateKeys: true,
          status: nextStatus,
        });
        changed += 1;
        continue;
      }

      const id = `card_${stableHash(dedupKey)}`;
      const status: CardStatus =
        prefs.autoApprove && draft.confidence >= AUTO_APPROVE_CONFIDENCE ? 'active' : 'pending';
      const initialFsrs = createInitialFsrsCard(id, nowMs, prefs.retention);

      db.runSync(
        `INSERT INTO cards (
          id, key, dedup_key, qa_key, question_key, content_hash, subject, source,
          question, answer, excerpt, location, generator, confidence,
          explanation, image, mask_json, status, previous_status,
          replaces_card_id, bookmarked, due, reviews, mistakes,
          buried_until, fsrs_json, revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          draft.key,
          dedupKey,
          qaKey,
          questionKey,
          contentHash,
          normalizedBatch.subject,
          normalizedBatch.source,
          draft.question,
          draft.answer,
          draft.excerpt,
          draft.location,
          draft.generator,
          draft.confidence,
          draft.explanation ?? null,
          draft.image ?? null,
          draft.mask ? JSON.stringify(draft.mask) : null,
          status,
          null,
          null,
          0,
          initialFsrs.dueAt,
          0,
          0,
          null,
          JSON.stringify(initialFsrs),
          1,
          nowMs,
          nowMs,
        ],
      );
      seenBaseCardIds.add(id);
      changed += 1;
    }

    // Complete source-scoped snapshot ingestion:
    // Reversibly archive active/pending base cards in the same (subject, source) that were absent from this batch.
    // Preserves review history, revision history, rejected cards, already-archived cards, and all unrelated sources.
    if (normalizedBatch.complete) {
      const batchSubjectKey = normalizeSubjectKey(normalizedBatch.subject);
      const batchSourceKey = normalizeText(normalizedBatch.source);
      const candidates = db.getAllSync<CardRow>(
        "SELECT * FROM cards WHERE replaces_card_id IS NULL AND status IN ('active', 'pending')",
        [],
      );
      for (const row of candidates) {
        if (
          normalizeSubjectKey(row.subject) !== batchSubjectKey ||
          normalizeText(row.source) !== batchSourceKey ||
          seenBaseCardIds.has(row.id)
        ) {
          continue;
        }
        db.runSync(
          "UPDATE cards SET status = 'archived', previous_status = ?, updated_at = ? WHERE id = ?",
          [row.status, nowMs, row.id],
        );
        // Keep Inbox clean by reversibly archiving any pending revision attached to this archived base card.
        // Rejected revisions remain rejected so they stay blocked.
        db.runSync(
          "UPDATE cards SET status = 'archived', previous_status = 'pending', updated_at = ? WHERE replaces_card_id = ? AND status = 'pending'",
          [nowMs, row.id],
        );
        changed += 1;
      }
    }
  });

  return changed;
}

export function act(id: string, action: Action, ms: number): void {
  const db = requireDb();
  const nowMs = Date.now();
  const durationMs = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));

  db.withTransactionSync(() => {
    const prefs = loadPreferences(db);

    if (action === 'undo') {
      const top = db.getFirstSync<UndoRow>(
        'SELECT * FROM undo_stack ORDER BY seq DESC LIMIT 1',
        [],
      );
      if (!top) return;

      if (top.review_id !== null) {
        db.runSync('DELETE FROM reviews WHERE id = ?', [top.review_id]);
      }

      const card = getCardById(db, top.card_id);
      if (card) {
        // Attempt ts-fsrs rollback when revlog is present to exercise FSRS-6 rollback invariants;
        // persist exact prior snapshot so undo remains lossless across preference changes.
        if (top.revlog_json !== null) {
          try {
            const currentFsrs = parseSerializedFsrsCard(card.fsrs_json);
            const revlog = JSON.parse(top.revlog_json) as SerializedFsrsRevlog;
            rollbackFsrsCard(currentFsrs, revlog, prefs.retention);
          } catch {
            // Fall through to exact saved snapshot
          }
        }

        db.runSync(
          `UPDATE cards SET
            due = ?, reviews = ?, mistakes = ?, buried_until = ?,
            fsrs_json = ?, updated_at = ?
           WHERE id = ?`,
          [
            top.prev_due,
            top.prev_reviews,
            top.prev_mistakes,
            top.prev_buried_until,
            top.prev_fsrs_json,
            top.prev_updated_at,
            card.id,
          ],
        );
      }

      db.runSync('DELETE FROM undo_stack WHERE seq = ?', [top.seq]);
      return;
    }

    const card = getCardById(db, id);
    if (!card) {
      throw new Error(`Card not found: ${id}`);
    }
    if (card.status !== 'active') {
      throw new Error(`Cannot perform "${action}" on card with status "${card.status}"`);
    }

    if (action === 'skip') {
      db.runSync(
        `INSERT INTO undo_stack (
          action_type, card_id, review_id, prev_due, prev_reviews,
          prev_mistakes, prev_buried_until, prev_fsrs_json, prev_updated_at,
          revlog_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          'skip',
          card.id,
          null,
          card.due,
          card.reviews,
          card.mistakes,
          card.buried_until,
          card.fsrs_json,
          card.updated_at,
          null,
          nowMs,
        ],
      );
      const buriedUntil = startOfNextLocalDay(nowMs);
      db.runSync('UPDATE cards SET buried_until = ?, updated_at = ? WHERE id = ?', [
        buriedUntil,
        nowMs,
        card.id,
      ]);
      return;
    }

    if (action === 'good' || action === 'again') {
      const currentFsrs = parseSerializedFsrsCard(card.fsrs_json);
      const result = reviewFsrsCard(currentFsrs, action, nowMs, prefs.retention);
      const revlogJson = JSON.stringify(result.revlog);
      const reviewId = makeUniqueId('rev', nowMs);

      db.runSync(
        `INSERT INTO reviews (id, card_id, at, good, ms, subject, source, revlog_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          reviewId,
          card.id,
          nowMs,
          action === 'good' ? 1 : 0,
          durationMs,
          card.subject,
          card.source,
          revlogJson,
        ],
      );

      db.runSync(
        `INSERT INTO undo_stack (
          action_type, card_id, review_id, prev_due, prev_reviews,
          prev_mistakes, prev_buried_until, prev_fsrs_json, prev_updated_at,
          revlog_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          action,
          card.id,
          reviewId,
          card.due,
          card.reviews,
          card.mistakes,
          card.buried_until,
          card.fsrs_json,
          card.updated_at,
          revlogJson,
          nowMs,
        ],
      );

      db.runSync(
        `UPDATE cards SET
          due = ?, reviews = ?, mistakes = ?, buried_until = NULL,
          fsrs_json = ?, updated_at = ?
         WHERE id = ?`,
        [
          result.card.dueAt,
          card.reviews + 1,
          action === 'again' ? card.mistakes + 1 : card.mistakes,
          JSON.stringify(result.card),
          nowMs,
          card.id,
        ],
      );
      return;
    }

    throw new Error(`Unsupported action: ${String(action)}`);
  });
}

export function bookmark(id: string): void {
  const db = requireDb();
  const nowMs = Date.now();
  db.withTransactionSync(() => {
    const card = getCardById(db, id);
    if (!card) {
      throw new Error(`Card not found: ${id}`);
    }
    const next = card.bookmarked === 1 ? 0 : 1;
    db.runSync('UPDATE cards SET bookmarked = ?, updated_at = ? WHERE id = ?', [
      next,
      nowMs,
      card.id,
    ]);
  });
}

export function decide(
  id: string,
  decision: 'approve' | 'reject' | 'archive' | 'restore',
  edit?: Draft,
): void {
  const db = requireDb();
  const nowMs = Date.now();
  const editedDraft = edit !== undefined ? normalizeDraft(edit) : undefined;

  db.withTransactionSync(() => {
    const card = getCardById(db, id);
    if (!card) {
      throw new Error(`Card not found: ${id}`);
    }

    const baseDraft: NormalizedDraft = editedDraft ?? {
      question: card.question,
      answer: card.answer,
      excerpt: card.excerpt,
      location: card.location,
      generator: card.generator,
      confidence: card.confidence,
      key: card.key,
      ...(card.explanation !== null ? { explanation: card.explanation } : {}),
      ...(card.image !== null ? { image: card.image } : {}),
      ...(card.mask_json !== null ? { mask: JSON.parse(card.mask_json) } : {}),
    };

    if (decision === 'approve') {
      if (card.replaces_card_id) {
        const target = getCardById(db, card.replaces_card_id);
        if (target) {
          updateCardContent(db, target, baseDraft, card.subject, card.source, nowMs, {
            updateKeys: true,
            status: target.status === 'pending' ? 'active' : target.status,
            previousStatus: target.status === 'pending' ? null : target.previous_status,
          });
          db.runSync('DELETE FROM cards WHERE id = ?', [card.id]);
          return;
        }
      }
      updateCardContent(db, card, baseDraft, card.subject, card.source, nowMs, {
        updateKeys: editedDraft !== undefined,
        status: 'active',
        previousStatus: null,
        clearBury: true,
      });
      return;
    }

    if (decision === 'reject') {
      const prevStatus: CardStatus = card.status === 'rejected' ? (card.previous_status ?? 'pending') : card.status;
      updateCardContent(db, card, baseDraft, card.subject, card.source, nowMs, {
        updateKeys: editedDraft !== undefined,
        status: 'rejected',
        previousStatus: prevStatus,
      });
      return;
    }

    if (decision === 'archive') {
      const prevStatus: CardStatus = card.status === 'archived' ? (card.previous_status ?? 'active') : card.status;
      updateCardContent(db, card, baseDraft, card.subject, card.source, nowMs, {
        updateKeys: editedDraft !== undefined,
        status: 'archived',
        previousStatus: prevStatus,
      });
      return;
    }

    if (decision === 'restore') {
      const restoredStatus: CardStatus =
        card.previous_status === 'pending' || card.previous_status === 'active'
          ? card.previous_status
          : 'active';
      updateCardContent(db, card, baseDraft, card.subject, card.source, nowMs, {
        updateKeys: editedDraft !== undefined,
        status: restoredStatus,
        previousStatus: null,
        clearBury: true,
      });
      return;
    }

    throw new Error(`Unsupported decision: ${String(decision)}`);
  });
}

export function configure(prefs: Preferences): void {
  const db = requireDb();
  const validated = validatePreferences(prefs);
  db.withTransactionSync(() => {
    savePreferences(db, validated);
  });
}

export function backup(): string {
  const db = requireDb();
  const prefs = loadPreferences(db);
  return exportBackup(db, prefs, Date.now());
}

export function recover(json: string): void {
  const db = requireDb();
  const payload = parseAndValidateBackup(json);

  db.withTransactionSync(() => {
    db.execSync(`
      DELETE FROM undo_stack;
      DELETE FROM card_revisions;
      DELETE FROM reviews;
      DELETE FROM cards;
    `);

    for (const c of payload.cards) {
      db.runSync(
        `INSERT INTO cards (
          id, key, dedup_key, qa_key, question_key, content_hash, subject, source,
          question, answer, excerpt, location, generator, confidence,
          explanation, image, mask_json, status, previous_status,
          replaces_card_id, bookmarked, due, reviews, mistakes,
          buried_until, fsrs_json, revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          c.id,
          c.key,
          c.dedup_key,
          c.qa_key,
          c.question_key,
          c.content_hash,
          c.subject,
          c.source,
          c.question,
          c.answer,
          c.excerpt,
          c.location,
          c.generator,
          c.confidence,
          c.explanation,
          c.image,
          c.mask_json,
          c.status,
          c.previous_status,
          c.replaces_card_id,
          c.bookmarked,
          c.due,
          c.reviews,
          c.mistakes,
          c.buried_until,
          c.fsrs_json,
          c.revision,
          c.created_at,
          c.updated_at,
        ],
      );
    }

    for (const r of payload.reviews) {
      db.runSync(
        `INSERT INTO reviews (id, card_id, at, good, ms, subject, source, revlog_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [r.id, r.card_id, r.at, r.good, r.ms, r.subject, r.source, r.revlog_json],
      );
    }

    for (const u of payload.undo) {
      db.runSync(
        `INSERT INTO undo_stack (
          seq, action_type, card_id, review_id, prev_due, prev_reviews,
          prev_mistakes, prev_buried_until, prev_fsrs_json, prev_updated_at,
          revlog_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          u.seq,
          u.action_type,
          u.card_id,
          u.review_id,
          u.prev_due,
          u.prev_reviews,
          u.prev_mistakes,
          u.prev_buried_until,
          u.prev_fsrs_json,
          u.prev_updated_at,
          u.revlog_json,
          u.created_at,
        ],
      );
    }

    for (const rev of payload.revisions) {
      db.runSync(
        `INSERT INTO card_revisions (
          id, card_id, revision, content_hash, question, answer, excerpt,
          location, generator, confidence, explanation, image, mask_json,
          source, subject, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          rev.id,
          rev.card_id,
          rev.revision,
          rev.content_hash,
          rev.question,
          rev.answer,
          rev.excerpt,
          rev.location,
          rev.generator,
          rev.confidence,
          rev.explanation,
          rev.image,
          rev.mask_json,
          rev.source,
          rev.subject,
          rev.recorded_at,
        ],
      );
    }

    db.runSync(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ['schema_version', String(ENGINE_SCHEMA_VERSION)],
    );
    savePreferences(db, payload.prefs);
  });
}
