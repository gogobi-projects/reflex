import type { Preferences, Review, StudyCard } from '../types';
import { estimateRetrievability, parseSerializedFsrsCard, State, type SerializedFsrsCard } from './scheduler';
import { normalizeText } from './validation';

const DAY_MS = 86_400_000;
const MIN_AVG_CARD_MS = 8_000;
const MAX_AVG_CARD_MS = 90_000;
const DEFAULT_AVG_CARD_MS = 20_000;
const SAME_SUBJECT_PENALTY = 12;
const SAME_SOURCE_PENALTY = 6;

export type RankableCard = {
  study: StudyCard;
  fsrsJson: string;
  buriedUntil: number | null;
  createdAt: number;
};

type ScoredCard = {
  entry: RankableCard;
  score: number;
  subjectKey: string;
  sourceKey: string;
};

export function startOfLocalDay(nowMs: number): number {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function startOfNextLocalDay(nowMs: number): number {
  const d = new Date(nowMs);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

function estimateAverageCardMs(reviews: Review[]): number {
  const recent = reviews.slice(0, 50).filter((r) => Number.isFinite(r.ms) && r.ms > 0);
  if (recent.length === 0) return DEFAULT_AVG_CARD_MS;
  const total = recent.reduce((sum, r) => sum + Math.min(MAX_AVG_CARD_MS, Math.max(1_000, r.ms)), 0);
  return Math.min(MAX_AVG_CARD_MS, Math.max(MIN_AVG_CARD_MS, total / recent.length));
}

function sumReviewMsToday(allReviews: Review[], dayStartMs: number): number {
  let total = 0;
  for (const rev of allReviews) {
    if (rev.at >= dayStartMs && Number.isFinite(rev.ms) && rev.ms > 0) {
      total += rev.ms;
    }
  }
  return total;
}

function countNewCardsStudiedToday(
  allReviews: Review[],
  dayStartMs: number,
): number {
  const firstReviewAt = new Map<string, number>();
  for (const rev of allReviews) {
    const prev = firstReviewAt.get(rev.cardId);
    if (prev === undefined || rev.at < prev) {
      firstReviewAt.set(rev.cardId, rev.at);
    }
  }
  let count = 0;
  for (const at of firstReviewAt.values()) {
    if (at >= dayStartMs) count += 1;
  }
  return count;
}

function computeExamBoost(subject: string, prefs: Preferences, nowMs: number): number {
  const target = normalizeText(prefs.examSubject);
  if (!target || normalizeText(subject) !== target) return 0;
  if (!prefs.examDate) return 15;
  const examTime = Date.parse(prefs.examDate);
  if (!Number.isFinite(examTime)) return 15;
  const daysUntil = (examTime - nowMs) / DAY_MS;
  if (daysUntil < -1) return 0;
  if (daysUntil <= 3) return 45;
  if (daysUntil <= 7) return 35;
  if (daysUntil <= 14) return 25;
  if (daysUntil <= 30) return 18;
  return 10;
}

function scoreReviewCard(
  entry: RankableCard,
  fsrs: SerializedFsrsCard,
  prefs: Preferences,
  nowMs: number,
): number {
  const { study } = entry;
  let score = 0;

  if (fsrs.state === State.Learning || fsrs.state === State.Relearning) {
    score += 200;
  } else {
    score += 100;
  }

  const retrievability = estimateRetrievability(fsrs, nowMs, prefs.retention);
  score += (1 - retrievability) * 60;

  const overdueDays = Math.max(0, (nowMs - study.due) / DAY_MS);
  const scale = Math.max(1, fsrs.scheduledDays);
  score += Math.min(40, (overdueDays / scale) * 20);

  score += computeExamBoost(study.subject, prefs, nowMs);
  if (study.bookmarked) score += 20;
  score += Math.min(20, study.mistakes * 4);
  score += Math.max(0, Math.min(1, study.confidence)) * 5;

  return score;
}

function scoreNewCard(
  entry: RankableCard,
  prefs: Preferences,
  nowMs: number,
  maxCreatedAt: number,
  minCreatedAt: number,
): number {
  const { study } = entry;
  let score = 0;
  score += computeExamBoost(study.subject, prefs, nowMs);
  if (study.bookmarked) score += 20;
  score += Math.max(0, Math.min(1, study.confidence)) * 10;

  // Mild recency boost (0..6) so newer imports are not starved behind large older backlogs
  if (maxCreatedAt > minCreatedAt) {
    const recency = (entry.createdAt - minCreatedAt) / (maxCreatedAt - minCreatedAt);
    score += Math.max(0, Math.min(1, recency)) * 6;
  }
  return score;
}

/**
 * Applies a gentle topic/source diversity pass so back-to-back cards vary
 * across subjects and sources whenever scores are comparable, while keeping
 * genuinely higher-priority cards (learning steps, exam urgency, bookmarks) ahead.
 */
function orderWithDiversity(
  items: ScoredCard[],
  tieBreak: (a: ScoredCard, b: ScoredCard) => number,
): ScoredCard[] {
  if (items.length <= 2) {
    return [...items].sort((a, b) => (b.score !== a.score ? b.score - a.score : tieBreak(a, b)));
  }

  const remaining = [...items].sort((a, b) => (b.score !== a.score ? b.score - a.score : tieBreak(a, b)));
  const ordered: ScoredCard[] = [];

  while (remaining.length > 0) {
    const prev = ordered[ordered.length - 1];
    let bestIdx = 0;
    let bestAdjusted = -Infinity;

    for (let i = 0; i < remaining.length; i += 1) {
      const candidate = remaining[i];
      let adjusted = candidate.score;
      if (prev) {
        if (candidate.subjectKey === prev.subjectKey) adjusted -= SAME_SUBJECT_PENALTY;
        if (candidate.sourceKey === prev.sourceKey) adjusted -= SAME_SOURCE_PENALTY;
      }
      if (
        adjusted > bestAdjusted ||
        (adjusted === bestAdjusted && tieBreak(candidate, remaining[bestIdx]) < 0)
      ) {
        bestAdjusted = adjusted;
        bestIdx = i;
      }
    }

    ordered.push(remaining[bestIdx]);
    remaining.splice(bestIdx, 1);
  }

  return ordered;
}

/**
 * Selects up to `limit` new cards while ensuring distinct sources (especially
 * newer imports) are interleaved so a single large import cannot starve others.
 */
function selectNewCardsFairly(newItems: ScoredCard[], limit: number): ScoredCard[] {
  if (limit <= 0 || newItems.length === 0) return [];

  const bySource = new Map<string, ScoredCard[]>();
  const sourceNewest = new Map<string, number>();

  for (const item of newItems) {
    const list = bySource.get(item.sourceKey) ?? [];
    list.push(item);
    bySource.set(item.sourceKey, list);
    const prevMax = sourceNewest.get(item.sourceKey) ?? -Infinity;
    if (item.entry.createdAt > prevMax) {
      sourceNewest.set(item.sourceKey, item.entry.createdAt);
    }
  }

  for (const list of bySource.values()) {
    list.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.entry.createdAt !== a.entry.createdAt) return b.entry.createdAt - a.entry.createdAt;
      return a.entry.study.id.localeCompare(b.entry.study.id);
    });
  }

  // Round-robin across sources ordered by top card score, breaking ties by newest import first
  const sourceOrder = Array.from(bySource.keys()).sort((a, b) => {
    const topA = bySource.get(a)![0].score;
    const topB = bySource.get(b)![0].score;
    if (topB !== topA) return topB - topA;
    const newestA = sourceNewest.get(a) ?? 0;
    const newestB = sourceNewest.get(b) ?? 0;
    if (newestB !== newestA) return newestB - newestA;
    return a.localeCompare(b);
  });

  const picked: ScoredCard[] = [];
  let round = 0;
  while (picked.length < limit) {
    let addedInRound = false;
    for (const sourceKey of sourceOrder) {
      const list = bySource.get(sourceKey)!;
      if (round < list.length) {
        picked.push(list[round]);
        addedInRound = true;
        if (picked.length >= limit) break;
      }
    }
    if (!addedInRound) break;
    round += 1;
  }

  return orderWithDiversity(picked, (a, b) => {
    if (b.entry.createdAt !== a.entry.createdAt) return b.entry.createdAt - a.entry.createdAt;
    return a.entry.study.id.localeCompare(b.entry.study.id);
  });
}

export function buildStudyQueue(
  activeCards: RankableCard[],
  reviews: Review[],
  prefs: Preferences,
  nowMs: number,
): StudyCard[] {
  if (prefs.minutes <= 0) return [];

  const dayStartMs = startOfLocalDay(nowMs);
  const studiedMsToday = sumReviewMsToday(reviews, dayStartMs);
  const remainingBudgetMs = prefs.minutes * 60_000 - studiedMsToday;
  if (remainingBudgetMs <= 0) return [];

  const newStudiedToday = countNewCardsStudiedToday(reviews, dayStartMs);
  const remainingNew = Math.max(0, Math.floor(prefs.newLimit) - newStudiedToday);

  const dueScored: ScoredCard[] = [];
  const rawNew: RankableCard[] = [];
  let minCreatedAt = Infinity;
  let maxCreatedAt = -Infinity;

  for (const entry of activeCards) {
    if (entry.buriedUntil !== null && entry.buriedUntil > nowMs) {
      continue;
    }
    const fsrs = parseSerializedFsrsCard(entry.fsrsJson);
    const isNew = entry.study.reviews === 0 && fsrs.state === State.New;
    if (isNew) {
      rawNew.push(entry);
      if (entry.createdAt < minCreatedAt) minCreatedAt = entry.createdAt;
      if (entry.createdAt > maxCreatedAt) maxCreatedAt = entry.createdAt;
    } else if (entry.study.due <= nowMs) {
      dueScored.push({
        entry,
        score: scoreReviewCard(entry, fsrs, prefs, nowMs),
        subjectKey: normalizeText(entry.study.subject),
        sourceKey: normalizeText(entry.study.source),
      });
    }
  }

  const orderedDue = orderWithDiversity(dueScored, (a, b) => {
    if (a.entry.study.due !== b.entry.study.due) return a.entry.study.due - b.entry.study.due;
    return a.entry.study.id.localeCompare(b.entry.study.id);
  });

  const newScored: ScoredCard[] = rawNew.map((entry) => ({
    entry,
    score: scoreNewCard(entry, prefs, nowMs, maxCreatedAt, minCreatedAt),
    subjectKey: normalizeText(entry.study.subject),
    sourceKey: normalizeText(entry.study.source),
  }));

  const selectedNew = selectNewCardsFairly(newScored, remainingNew);
  const combined = [...orderedDue, ...selectedNew].map((item) => item.entry.study);

  const avgMs = estimateAverageCardMs(reviews);
  const maxCards = Math.max(1, Math.floor(remainingBudgetMs / avgMs));
  return combined.slice(0, maxCards);
}
