import {
  DEFAULT_MAXIMUM_INTERVAL,
  Rating,
  State,
  dateChrono,
  defaultLearningSteps,
  defaultRelearningSteps,
  defineScheduler,
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerStatsMiddleware,
  type Grade,
  type ScheduleStatus,
} from 'ts-fsrs';
import { FSRS6_DEFAULT_WEIGHTS, FSRS6Model } from 'ts-fsrs/models/fsrs-6';

const DAY_MS = 86_400_000;

const fsrs6Definition = defineScheduler({
  model: FSRS6Model,
  chrono: dateChrono,
}).use(
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerStatsMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
);

function createFsrs6Scheduler(retention: number) {
  const clampedRetention = Math.min(0.99, Math.max(0.7, retention));
  return fsrs6Definition.create({
    config: {
      weights: Array.from(FSRS6_DEFAULT_WEIGHTS),
      enableShortTerm: true,
      numRelearningSteps: defaultRelearningSteps.length,
      fractionalDays: false,
      desiredRetention: clampedRetention,
      learningSteps: Array.from(defaultLearningSteps),
      relearningSteps: Array.from(defaultRelearningSteps),
      graduatingInterval: 1,
      allowModelOverride: false,
      enableFuzz: false,
      maximumInterval: DEFAULT_MAXIMUM_INTERVAL,
      clearStatsOnForget: true,
    },
  });
}

export type SerializedFsrsCard = {
  cardId: string | number;
  dueAt: number;
  lastReviewAt: number | null;
  state: State;
  scheduleStatus: ScheduleStatus;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  learningStep: number;
  scheduledDays: number;
};

export type SerializedFsrsRevlog = {
  cardId: string | number;
  dueAt: number;
  lastReviewAt: number | null;
  reviewTime: number;
  rating: Grade;
  state: State;
  scheduleStatus: ScheduleStatus;
  stability: number;
  difficulty: number;
  learningStep: number;
  scheduledDays: number;
};

type FsrsScheduler = ReturnType<typeof createFsrs6Scheduler>;
type FsrsCard = ReturnType<FsrsScheduler['newCard']>;
type FsrsRevlog = ReturnType<FsrsScheduler['review']>['revlog'];

let cachedRetention: number | null = null;
let cachedScheduler: FsrsScheduler | null = null;

function getScheduler(retention: number): FsrsScheduler {
  if (cachedScheduler !== null && cachedRetention === retention) {
    return cachedScheduler;
  }
  cachedRetention = retention;
  cachedScheduler = createFsrs6Scheduler(retention);
  return cachedScheduler;
}

export function createInitialFsrsCard(
  cardId: string,
  nowMs: number,
  retention: number,
): SerializedFsrsCard {
  const scheduler = getScheduler(retention);
  const card = scheduler.newCard({ cardId, now: new Date(nowMs) });
  return serializeFsrsCard(card);
}

export function serializeFsrsCard(card: FsrsCard): SerializedFsrsCard {
  return {
    cardId: card.cardId,
    dueAt: card.dueAt.getTime(),
    lastReviewAt: card.lastReviewAt ? card.lastReviewAt.getTime() : null,
    state: card.state,
    scheduleStatus: card.scheduleStatus,
    stability: card.stability,
    difficulty: card.difficulty,
    reps: card.reps,
    lapses: card.lapses,
    learningStep: card.learningStep,
    scheduledDays: card.scheduledDays,
  };
}

export function deserializeFsrsCard(raw: SerializedFsrsCard): FsrsCard {
  return {
    cardId: raw.cardId,
    dueAt: new Date(raw.dueAt),
    lastReviewAt: raw.lastReviewAt !== null ? new Date(raw.lastReviewAt) : null,
    state: raw.state,
    scheduleStatus: raw.scheduleStatus,
    stability: raw.stability,
    difficulty: raw.difficulty,
    reps: raw.reps,
    lapses: raw.lapses,
    learningStep: raw.learningStep,
    scheduledDays: raw.scheduledDays,
  };
}

export function serializeFsrsRevlog(revlog: FsrsRevlog): SerializedFsrsRevlog {
  return {
    cardId: revlog.cardId,
    dueAt: revlog.dueAt.getTime(),
    lastReviewAt: revlog.lastReviewAt ? revlog.lastReviewAt.getTime() : null,
    reviewTime: revlog.reviewTime.getTime(),
    rating: revlog.rating,
    state: revlog.state,
    scheduleStatus: revlog.scheduleStatus,
    stability: revlog.stability,
    difficulty: revlog.difficulty,
    learningStep: revlog.learningStep,
    scheduledDays: revlog.scheduledDays,
  };
}

export function deserializeFsrsRevlog(raw: SerializedFsrsRevlog): FsrsRevlog {
  return {
    cardId: raw.cardId,
    dueAt: new Date(raw.dueAt),
    lastReviewAt: raw.lastReviewAt !== null ? new Date(raw.lastReviewAt) : null,
    reviewTime: new Date(raw.reviewTime),
    rating: raw.rating,
    state: raw.state,
    scheduleStatus: raw.scheduleStatus,
    stability: raw.stability,
    difficulty: raw.difficulty,
    learningStep: raw.learningStep,
    scheduledDays: raw.scheduledDays,
  };
}

export function parseSerializedFsrsCard(json: string): SerializedFsrsCard {
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Invalid serialized FSRS card');
  }
  const obj = parsed as Record<string, unknown>;
  const validStates = new Set<number>([State.New, State.Learning, State.Review, State.Relearning]);
  const validStatuses = new Set<string>(['new', 'learning', 'review']);
  if (
    (typeof obj.cardId !== 'string' && typeof obj.cardId !== 'number') ||
    typeof obj.dueAt !== 'number' ||
    !Number.isFinite(obj.dueAt) ||
    (obj.lastReviewAt !== null && (typeof obj.lastReviewAt !== 'number' || !Number.isFinite(obj.lastReviewAt))) ||
    typeof obj.state !== 'number' ||
    !validStates.has(obj.state) ||
    typeof obj.scheduleStatus !== 'string' ||
    !validStatuses.has(obj.scheduleStatus) ||
    typeof obj.stability !== 'number' ||
    !Number.isFinite(obj.stability) ||
    typeof obj.difficulty !== 'number' ||
    !Number.isFinite(obj.difficulty) ||
    typeof obj.reps !== 'number' ||
    !Number.isInteger(obj.reps) ||
    obj.reps < 0 ||
    typeof obj.lapses !== 'number' ||
    !Number.isInteger(obj.lapses) ||
    obj.lapses < 0 ||
    typeof obj.learningStep !== 'number' ||
    !Number.isInteger(obj.learningStep) ||
    obj.learningStep < 0 ||
    typeof obj.scheduledDays !== 'number' ||
    !Number.isFinite(obj.scheduledDays) ||
    obj.scheduledDays < 0
  ) {
    throw new Error('Invalid serialized FSRS card fields');
  }
  return {
    cardId: obj.cardId,
    dueAt: obj.dueAt,
    lastReviewAt: obj.lastReviewAt,
    state: obj.state as State,
    scheduleStatus: obj.scheduleStatus as ScheduleStatus,
    stability: obj.stability,
    difficulty: obj.difficulty,
    reps: obj.reps,
    lapses: obj.lapses,
    learningStep: obj.learningStep,
    scheduledDays: obj.scheduledDays,
  };
}

export function reviewFsrsCard(
  current: SerializedFsrsCard,
  outcome: 'good' | 'again',
  nowMs: number,
  retention: number,
): { card: SerializedFsrsCard; revlog: SerializedFsrsRevlog } {
  const scheduler = getScheduler(retention);
  const grade = outcome === 'good' ? Rating.Good : Rating.Again;
  const result = scheduler.review({
    card: deserializeFsrsCard(current),
    grade,
    now: new Date(nowMs),
  });
  return {
    card: serializeFsrsCard(result.card),
    revlog: serializeFsrsRevlog(result.revlog),
  };
}

export function rollbackFsrsCard(
  current: SerializedFsrsCard,
  revlog: SerializedFsrsRevlog,
  retention: number,
): SerializedFsrsCard {
  const scheduler = getScheduler(retention);
  const restored = scheduler.rollback({
    card: deserializeFsrsCard(current),
    revlog: deserializeFsrsRevlog(revlog),
  });
  return serializeFsrsCard(restored);
}

export function estimateRetrievability(
  card: SerializedFsrsCard,
  nowMs: number,
  retention: number,
): number {
  if (card.state === State.New || card.lastReviewAt === null || card.stability <= 0) {
    return 0;
  }
  const elapsedDays = Math.max(0, (nowMs - card.lastReviewAt) / DAY_MS);
  const scheduler = getScheduler(retention);
  const r = scheduler.model.forgettingCurve(
    { stability: card.stability, difficulty: card.difficulty },
    elapsedDays,
  );
  if (!Number.isFinite(r)) return 0;
  return Math.min(1, Math.max(0, r));
}

export { State };
