import type { Preferences, Review, StudyCard } from '../types';

export const MAX_CARD_ELAPSED_MS = 120_000;

export function clampCardElapsedMs(
  ms: number,
  maxMs: number = MAX_CARD_ELAPSED_MS
): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.min(Math.round(ms), maxMs);
}

function hashContentString(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${value.length}:${(hash >>> 0).toString(16)}`;
}

export const HIGH_FONT_SCALE_THRESHOLD = 1.25;
export const LONG_QUESTION_CHARS = 160;
export const LONG_ANSWER_CHARS = 140;
export const LONG_EXPLANATION_CHARS = 160;
export const LONG_TOTAL_REVEALED_CHARS = 260;

/**
 * Determines when to surface the explicit "Read full card" scrollable modal
 * button so short cards at standard Dynamic Type stay uncluttered while long
 * cards or enlarged font scales never clip content.
 */
export function shouldOfferFullCardReader(
  card: StudyCard | null,
  revealed: boolean,
  fontScale: number
): boolean {
  if (!card) return false;
  if (Number.isFinite(fontScale) && fontScale >= HIGH_FONT_SCALE_THRESHOLD) {
    return true;
  }

  const questionLen = card.question?.length ?? 0;
  if (questionLen >= LONG_QUESTION_CHARS) return true;

  if (revealed) {
    const answerLen = card.answer?.length ?? 0;
    const explanationLen = card.explanation?.length ?? 0;
    if (
      answerLen >= LONG_ANSWER_CHARS ||
      explanationLen >= LONG_EXPLANATION_CHARS ||
      questionLen + answerLen + explanationLen >= LONG_TOTAL_REVEALED_CHARS
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Deterministic fingerprint for card content fields so editing a card while
 * preserving its `id` immediately invalidates reveal/modal state, whereas
 * metadata updates like `bookmarked` do not disturb an active review.
 */
export function getCardContentKey(card: StudyCard | null): string | null {
  if (!card) return null;
  const maskKey = card.mask
    ? `${card.mask.x},${card.mask.y},${card.mask.width},${card.mask.height}`
    : '';
  const imageKey = card.image ? hashContentString(card.image) : '';
  return [
    card.id,
    hashContentString(card.question ?? ''),
    hashContentString(card.answer ?? ''),
    hashContentString(card.explanation ?? ''),
    hashContentString(card.excerpt ?? ''),
    hashContentString(card.source ?? ''),
    card.location ?? '',
    imageKey,
    maskKey,
  ].join('|');
}

export type FeedPalette = {
  dark: boolean;
  bg: string;
  surface: string;
  surfaceElevated: string;
  surfaceSubtle: string;
  border: string;
  borderStrong: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentSoft: string;
  accentBorder: string;
  onAccent: string;
  again: string;
  againSoft: string;
  againBorder: string;
  skip: string;
  skipSoft: string;
  undo: string;
  undoSoft: string;
  bookmark: string;
  bookmarkSoft: string;
  backdrop: string;
  shadow: string;
};

const LIGHT_PALETTE: FeedPalette = {
  dark: false,
  bg: '#F9F8F3',
  surface: '#FFFFFF',
  surfaceElevated: '#FFFFFF',
  surfaceSubtle: '#F1EFE7',
  border: '#E5E1D6',
  borderStrong: '#D2CCC0',
  text: '#161C19',
  textSecondary: '#4E5B55',
  textMuted: '#74807A',
  accent: '#196B52',
  accentSoft: '#E6F2EE',
  accentBorder: '#B7D9CE',
  onAccent: '#FFFFFF',
  again: '#B54132',
  againSoft: '#FBEEEC',
  againBorder: '#EAC5BF',
  skip: '#666257',
  skipSoft: '#EFEDE6',
  undo: '#335D85',
  undoSoft: '#EAF0F6',
  bookmark: '#A8741E',
  bookmarkSoft: '#F8F0DF',
  backdrop: 'rgba(18, 23, 20, 0.44)',
  shadow: '#161C19',
};

const DARK_PALETTE: FeedPalette = {
  dark: true,
  bg: '#111513',
  surface: '#181E1B',
  surfaceElevated: '#1D2420',
  surfaceSubtle: '#212A25',
  border: '#2A3530',
  borderStrong: '#38463F',
  text: '#EFF4F1',
  textSecondary: '#A8B7AF',
  textMuted: '#7E8E86',
  accent: '#90DEBC',
  accentSoft: '#192F26',
  accentBorder: '#2E5C4A',
  onAccent: '#0B1A13',
  again: '#F09080',
  againSoft: '#311D1A',
  againBorder: '#5B312A',
  skip: '#A8B0AC',
  skipSoft: '#222825',
  undo: '#91BCEB',
  undoSoft: '#192431',
  bookmark: '#ECC573',
  bookmarkSoft: '#302817',
  backdrop: 'rgba(0, 0, 0, 0.64)',
  shadow: '#000000',
};

export function getPalette(dark: boolean): FeedPalette {
  return dark ? DARK_PALETTE : LIGHT_PALETTE;
}

export type NormalizedMask = {
  x: number;
  y: number;
  width: number;
  height: number;
};

const VALID_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/i;

/**
 * Only allows strictly validated base64 data URIs for PNG, JPEG, or WebP images.
 * Rejects remote URLs, file paths, SVG, or malformed payloads (zero network loads).
 */
export function isValidDataImageUri(uri?: string | null): uri is string {
  if (!uri || typeof uri !== 'string') return false;
  return VALID_DATA_IMAGE_RE.test(uri.trim());
}

/**
 * Identifies PDF page references such as "Page 4", "Page 12 · Section 2", etc.
 */
export function isPdfPageLocation(location?: string | null): boolean {
  if (!location || typeof location !== 'string') return false;
  return /^\s*page\b/i.test(location);
}

/**
 * Unmasked PDF page images can reveal the answer directly, so hide them on the
 * card face until the user reveals the answer or opens the Source modal.
 */
export function shouldHideImageBeforeReveal(
  location?: string | null,
  mask?: NormalizedMask | null
): boolean {
  return isPdfPageLocation(location) && clampMask(mask) === null;
}

/**
 * Clamps normalized mask coordinates into [0, 1] and guarantees the rectangle
 * stays within the image bounds. Returns null if the mask has zero area.
 */
export function clampMask(mask?: NormalizedMask | null): NormalizedMask | null {
  if (!mask) return null;
  const rawX = Number.isFinite(mask.x) ? mask.x : 0;
  const rawY = Number.isFinite(mask.y) ? mask.y : 0;
  const rawW = Number.isFinite(mask.width) ? mask.width : 0;
  const rawH = Number.isFinite(mask.height) ? mask.height : 0;

  const x = Math.max(0, Math.min(1, rawX));
  const y = Math.max(0, Math.min(1, rawY));
  const width = Math.max(0, Math.min(1 - x, rawW));
  const height = Math.max(0, Math.min(1 - y, rawH));

  if (width <= 0.001 || height <= 0.001) return null;
  return { x, y, width, height };
}

export function formatConfidence(confidence: number): string {
  if (!Number.isFinite(confidence)) return '—';
  const pct = confidence > 1 ? confidence : confidence * 100;
  return `${Math.round(Math.max(0, Math.min(100, pct)))}%`;
}

function isSameLocalDay(timestamp: number, now: Date): boolean {
  const date = new Date(timestamp);
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

export type SessionProgress = {
  reviewedToday: number;
  total: number;
  ratio: number;
  accuracyToday: number | null;
  reviewedTotal: number;
  accuracyTotal: number | null;
};

export function computeProgress(
  reviews: Review[],
  queueLength: number,
  now: Date = new Date()
): SessionProgress {
  const todayReviews = reviews.filter((r) => isSameLocalDay(r.at, now));
  const reviewedToday = todayReviews.length;
  const total = reviewedToday + queueLength;
  const ratio = total > 0 ? Math.max(0, Math.min(1, reviewedToday / total)) : 0;

  const goodToday = todayReviews.filter((r) => r.good).length;
  const accuracyToday =
    reviewedToday > 0 ? Math.round((goodToday / reviewedToday) * 100) : null;

  const reviewedTotal = reviews.length;
  const goodTotal = reviews.filter((r) => r.good).length;
  const accuracyTotal =
    reviewedTotal > 0 ? Math.round((goodTotal / reviewedTotal) * 100) : null;

  return {
    reviewedToday,
    total,
    ratio,
    accuracyToday,
    reviewedTotal,
    accuracyTotal,
  };
}

export type EmptyQueueReason = 'budget' | 'new_limit' | 'caught_up';

export type EmptyQueueStatus = {
  reason: EmptyQueueReason;
  title: string;
  subtitle: string;
  nextDueLabel: string | null;
  minutesToday: number;
  newIntroducedToday: number;
  unseenRemaining: number;
  overdueCount: number;
};

function formatClock(date: Date): string {
  const hours = date.getHours();
  const minutes = date.getMinutes().toString().padStart(2, '0');
  const suffix = hours >= 12 ? 'PM' : 'AM';
  const hour12 = hours % 12 || 12;
  return `${hour12}:${minutes} ${suffix}`;
}

export function formatNextDue(
  nextDueAt: number | null,
  now: Date = new Date()
): string | null {
  if (nextDueAt === null || !Number.isFinite(nextDueAt)) return null;
  const diffMs = nextDueAt - now.getTime();
  if (diffMs <= 0) return 'now';
  if (diffMs < 60_000) return 'in <1 min';
  if (diffMs < 60 * 60_000) {
    return `in ${Math.round(diffMs / 60_000)} min`;
  }

  const dueDate = new Date(nextDueAt);
  if (isSameLocalDay(nextDueAt, now)) {
    return `today at ${formatClock(dueDate)}`;
  }

  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (isSameLocalDay(nextDueAt, tomorrow)) {
    return `tomorrow at ${formatClock(dueDate)}`;
  }

  const month = dueDate.toLocaleString('en-US', { month: 'short' });
  return `${month} ${dueDate.getDate()}`;
}

/**
 * Classifies an empty study queue truthfully so hitting the daily minute
 * budget or daily new-card limit never shows a misleading "All caught up".
 */
export function computeEmptyQueueStatus(
  cards: StudyCard[],
  reviews: Review[],
  prefs: Preferences,
  pendingCount: number,
  now: Date = new Date()
): EmptyQueueStatus {
  const nowMs = now.getTime();
  const todayReviews = reviews.filter((r) => isSameLocalDay(r.at, now));
  const msToday = todayReviews.reduce(
    (sum, r) => sum + (Number.isFinite(r.ms) && r.ms > 0 ? r.ms : 0),
    0
  );
  const minutesToday = msToday / 60_000;

  const cardById = new Map(cards.map((c) => [c.id, c]));
  const firstReviewAtByCard = new Map<string, number>();
  for (const r of reviews) {
    const prev = firstReviewAtByCard.get(r.cardId);
    if (prev === undefined || r.at < prev) {
      firstReviewAtByCard.set(r.cardId, r.at);
    }
  }

  let newIntroducedToday = 0;
  for (const [cardId, firstAt] of firstReviewAtByCard.entries()) {
    if (isSameLocalDay(firstAt, now) && cardById.has(cardId)) {
      newIntroducedToday += 1;
    }
  }

  const unseenRemaining = cards.filter((c) => c.reviews === 0).length;
  const overdueCount = cards.filter(
    (c) => c.reviews > 0 && Number.isFinite(c.due) && c.due <= nowMs
  ).length;

  let nextDueAt: number | null = null;
  for (const c of cards) {
    if (c.reviews > 0 && Number.isFinite(c.due) && c.due > nowMs) {
      if (nextDueAt === null || c.due < nextDueAt) {
        nextDueAt = c.due;
      }
    }
  }

  const nextDueLabel = formatNextDue(nextDueAt, now);
  const waitingTotal = overdueCount + unseenRemaining;
  const budgetReached = prefs.minutes > 0 && minutesToday >= prefs.minutes;
  const newLimitReached =
    unseenRemaining > 0 &&
    prefs.newLimit >= 0 &&
    newIntroducedToday >= prefs.newLimit;

  const progress = computeProgress(reviews, 0, now);
  const accuracyDisplay = progress.accuracyToday ?? progress.accuracyTotal;
  const completedCount =
    progress.reviewedToday > 0
      ? progress.reviewedToday
      : progress.reviewedTotal;

  const pendingNote =
    pendingCount > 0
      ? `\n${pendingCount} card${pendingCount === 1 ? '' : 's'} awaiting approval.`
      : '';

  if (budgetReached && waitingTotal > 0) {
    const roundedMins = Math.round(minutesToday * 10) / 10;
    const waitingParts: string[] = [];
    if (overdueCount > 0) {
      waitingParts.push(
        `${overdueCount} due review${overdueCount === 1 ? '' : 's'}`
      );
    }
    if (unseenRemaining > 0) {
      waitingParts.push(`${unseenRemaining} new`);
    }
    return {
      reason: 'budget',
      title: 'Daily time budget reached',
      subtitle: `${roundedMins} of ${prefs.minutes} min studied today · ${waitingParts.join(' and ')} remaining.${pendingNote}`,
      nextDueLabel,
      minutesToday,
      newIntroducedToday,
      unseenRemaining,
      overdueCount,
    };
  }

  if (newLimitReached && overdueCount === 0) {
    return {
      reason: 'new_limit',
      title: 'Daily new limit reached',
      subtitle: `${newIntroducedToday} of ${prefs.newLimit} new card${prefs.newLimit === 1 ? '' : 's'} started today · ${unseenRemaining} new waiting for tomorrow.${pendingNote}`,
      nextDueLabel,
      minutesToday,
      newIntroducedToday,
      unseenRemaining,
      overdueCount,
    };
  }

  return {
    reason: 'caught_up',
    title: 'All caught up',
    subtitle: `${
      completedCount > 0
        ? `${completedCount} reviewed${
            accuracyDisplay !== null ? ` · ${accuracyDisplay}% accuracy` : ''
          }`
        : 'No cards due right now.'
    }${pendingNote}`,
    nextDueLabel,
    minutesToday,
    newIntroducedToday,
    unseenRemaining,
    overdueCount,
  };
}
