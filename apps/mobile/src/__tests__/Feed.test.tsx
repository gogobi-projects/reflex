import React from 'react';
import { AccessibilityInfo, AppState, type AppStateStatus, Dimensions, Image } from 'react-native';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import * as Haptics from 'expo-haptics';
import Feed from '../Feed';
import {
  clampCardElapsedMs,
  clampMask,
  computeEmptyQueueStatus,
  computeProgress,
  formatConfidence,
  formatNextDue,
  getCardContentKey,
  getPalette,
  HIGH_FONT_SCALE_THRESHOLD,
  isPdfPageLocation,
  isValidDataImageUri,
  MAX_CARD_ELAPSED_MS,
  shouldHideImageBeforeReveal,
  shouldOfferFullCardReader,
} from '../feed/theme';
import { computeContainedRect } from '../feed/OcclusionImage';
import type { Action, Review, Snapshot, StudyCard } from '../types';

type RecordedGesture = {
  type: 'pan' | 'tap' | 'longPress';
  handlers: Record<string, (...args: unknown[]) => unknown>;
};

const mockGestures: RecordedGesture[] = [];

const SAMPLE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SAMPLE_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
const SAMPLE_WEBP = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ';

jest.mock('react-native-gesture-handler', () => {
  const ReactActual = require('react');
  const { View } = require('react-native');

  const makeGesture = (type: RecordedGesture['type']) => {
    const record: RecordedGesture = { type, handlers: {} };
    mockGestures.push(record);

    const api: Record<string, unknown> = {};
    const chain = () => api;
    api.minDistance = chain;
    api.maxDistance = chain;
    api.maxDuration = chain;
    api.minDuration = chain;
    api.onBegin = (fn: (...args: unknown[]) => unknown) => {
      record.handlers.onBegin = fn;
      return api;
    };
    api.onStart = (fn: (...args: unknown[]) => unknown) => {
      record.handlers.onStart = fn;
      return api;
    };
    api.onUpdate = (fn: (...args: unknown[]) => unknown) => {
      record.handlers.onUpdate = fn;
      return api;
    };
    api.onEnd = (fn: (...args: unknown[]) => unknown) => {
      record.handlers.onEnd = fn;
      return api;
    };
    api.__record = record;
    return api;
  };

  return {
    Gesture: {
      Tap: () => makeGesture('tap'),
      Pan: () => makeGesture('pan'),
      LongPress: () => makeGesture('longPress'),
      Race: (...gestures: unknown[]) => ({ type: 'race', gestures }),
    },
    GestureDetector: ({ children }: { children: React.ReactNode }) =>
      ReactActual.createElement(View, { testID: 'gesture-detector' }, children),
  };
});

jest.mock('react-native-reanimated', () => {
  const ReactActual = require('react');
  const { View } = require('react-native');

  return {
    __esModule: true,
    default: {
      View: (props: Record<string, unknown>) =>
        ReactActual.createElement(View, props),
    },
    FadeIn: {
      duration: () => undefined,
    },
    interpolate: (value: number, input: number[], output: number[]) => {
      if (value <= input[0]) return output[0];
      if (value >= input[input.length - 1]) return output[output.length - 1];
      const ratio = (value - input[0]) / (input[input.length - 1] - input[0]);
      return output[0] + ratio * (output[output.length - 1] - output[0]);
    },
    runOnJS: <T extends (...args: never[]) => unknown>(fn: T) => fn,
    useAnimatedStyle: (fn: () => Record<string, unknown>) => fn(),
    useSharedValue: <T,>(initial: T) => {
      const ref = ReactActual.useRef({ value: initial });
      return ref.current;
    },
    withSpring: <T,>(val: T) => val,
    withTiming: <T,>(val: T) => val,
  };
});

jest.mock('expo-haptics', () => ({
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
  NotificationFeedbackType: {
    Success: 'success',
    Warning: 'warning',
    Error: 'error',
  },
  selectionAsync: jest.fn(() => Promise.resolve()),
  impactAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
}));

jest.mock('@expo/vector-icons', () => {
  const ReactActual = require('react');
  const { Text } = require('react-native');
  return {
    Ionicons: ({ name }: { name: string }) =>
      ReactActual.createElement(
        Text,
        { accessibilityElementsHidden: true },
        name
      ),
  };
});

function makeCard(overrides: Partial<StudyCard> = {}): StudyCard {
  return {
    id: 'card-1',
    subject: 'Neurobiology',
    source: 'Synaptic Transmission Notes.pdf',
    bookmarked: false,
    due: Date.now(),
    reviews: 0,
    mistakes: 0,
    question: 'Which ion triggers rapid synaptic vesicle fusion?',
    answer: 'Calcium (Ca2+) entering the presynaptic terminal.',
    excerpt:
      'Depolarization opens voltage-gated Ca2+ channels; the resulting Ca2+ influx triggers synaptotagmin-mediated vesicle fusion.',
    location: 'p. 14',
    generator: 'reflex-grounded-v1',
    confidence: 0.92,
    key: 'ca2-vesicle-fusion',
    explanation: 'Calcium binds synaptotagmin to initiate SNARE zippering.',
    ...overrides,
  };
}

function makeReview(overrides: Partial<Review> = {}): Review {
  return {
    id: 'rev-1',
    cardId: 'card-prev',
    at: Date.now(),
    good: true,
    ms: 4200,
    subject: 'Neurobiology',
    source: 'Synaptic Transmission Notes.pdf',
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  const cards = overrides.cards ?? [
    makeCard({ id: 'card-1' }),
    makeCard({
      id: 'card-2',
      question: 'Which enzyme clears acetylcholine from the cleft?',
      answer: 'Acetylcholinesterase.',
      image: SAMPLE_PNG,
    }),
    makeCard({
      id: 'card-3',
      question: 'What is the reversal potential of K+ in neurons?',
      answer: 'Approximately -90 mV.',
      image: SAMPLE_WEBP,
    }),
  ];
  return {
    cards,
    queue: overrides.queue ?? cards,
    pending: overrides.pending ?? [],
    archived: overrides.archived ?? [],
    reviews: overrides.reviews ?? [makeReview()],
    prefs: overrides.prefs ?? {
      retention: 0.9,
      newLimit: 20,
      minutes: 15,
      theme: 'system',
      examSubject: 'Neurobiology',
      examDate: '2027-02-01',
      autoApprove: false,
    },
    canUndo: overrides.canUndo ?? true,
  };
}

function getLatestGesture(type: RecordedGesture['type']): RecordedGesture {
  const matches = mockGestures.filter((g) => g.type === type);
  if (matches.length === 0) {
    throw new Error(`No recorded gesture of type ${type}`);
  }
  return matches[matches.length - 1];
}

describe('Feed theme, image validation & layout helpers', () => {
  it('exposes the exact requested warm and dark color tokens', () => {
    const light = getPalette(false);
    const dark = getPalette(true);
    expect(light.bg).toBe('#F9F8F3');
    expect(light.accent).toBe('#196B52');
    expect(dark.bg).toBe('#111513');
    expect(dark.accent).toBe('#90DEBC');
  });

  it('allows only validated base64 data:image png/jpeg/webp URIs', () => {
    expect(isValidDataImageUri(SAMPLE_PNG)).toBe(true);
    expect(isValidDataImageUri(SAMPLE_JPEG)).toBe(true);
    expect(isValidDataImageUri(SAMPLE_WEBP)).toBe(true);
    expect(isValidDataImageUri('https://example.com/image.png')).toBe(false);
    expect(isValidDataImageUri('http://example.com/image.jpg')).toBe(false);
    expect(isValidDataImageUri('file:///tmp/page.png')).toBe(false);
    expect(isValidDataImageUri('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isValidDataImageUri('data:image/png;base64,not valid!')).toBe(false);
    expect(isValidDataImageUri('')).toBe(false);
  });

  it('identifies unmasked PDF page images that must stay hidden before reveal', () => {
    expect(isPdfPageLocation('Page 4')).toBe(true);
    expect(isPdfPageLocation('  page 12 · Diagram')).toBe(true);
    expect(isPdfPageLocation('p. 14')).toBe(false);
    expect(shouldHideImageBeforeReveal('Page 4', null)).toBe(true);
    expect(shouldHideImageBeforeReveal('Page 4', undefined)).toBe(true);
    expect(
      shouldHideImageBeforeReveal('Page 4', {
        x: 0.1,
        y: 0.1,
        width: 0.4,
        height: 0.2,
      })
    ).toBe(false);
    expect(shouldHideImageBeforeReveal('Slide 2', null)).toBe(false);
  });

  it('clamps normalized occlusion masks safely into [0, 1]', () => {
    expect(clampMask(undefined)).toBeNull();
    expect(clampMask({ x: 0.2, y: 0.3, width: 0.9, height: 0.9 })).toEqual({
      x: 0.2,
      y: 0.3,
      width: 0.8,
      height: 0.7,
    });
    expect(clampMask({ x: 0.5, y: 0.5, width: 0, height: 0.2 })).toBeNull();
  });

  it('computes contained image rect for letterboxing alignment', () => {
    expect(
      computeContainedRect(
        { width: 200, height: 200 },
        { width: 400, height: 200 }
      )
    ).toEqual({ left: 0, top: 50, width: 200, height: 100 });

    expect(
      computeContainedRect(
        { width: 300, height: 150 },
        { width: 100, height: 200 }
      )
    ).toEqual({ left: 112.5, top: 0, width: 75, height: 150 });
  });

  it('formats confidence and computes today progress', () => {
    expect(formatConfidence(0.876)).toBe('88%');
    expect(formatConfidence(Number.NaN)).toBe('—');
    const now = new Date('2026-12-26T12:00:00Z');
    const progress = computeProgress(
      [
        makeReview({ at: now.getTime(), good: true }),
        makeReview({ id: 'r2', at: now.getTime(), good: false }),
      ],
      2,
      now
    );
    expect(progress.reviewedToday).toBe(2);
    expect(progress.total).toBe(4);
    expect(progress.ratio).toBe(0.5);
    expect(progress.accuracyToday).toBe(50);
  });

  it('clamps elapsed duration and fingerprints card content safely', () => {
    expect(clampCardElapsedMs(-500)).toBe(0);
    expect(clampCardElapsedMs(Number.NaN)).toBe(0);
    expect(clampCardElapsedMs(4321.4)).toBe(4321);
    expect(clampCardElapsedMs(MAX_CARD_ELAPSED_MS + 90_000)).toBe(
      MAX_CARD_ELAPSED_MS
    );

    const base = makeCard();
    const bookmarked = { ...base, bookmarked: true };
    const edited = { ...base, answer: 'Different answer.' };
    expect(getCardContentKey(base)).toBe(getCardContentKey(bookmarked));
    expect(getCardContentKey(base)).not.toBe(getCardContentKey(edited));
  });
});

describe('Feed component', () => {
  beforeEach(() => {
    mockGestures.length = 0;
    jest.clearAllMocks();
    jest.useRealTimers();
    jest
      .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
      .mockResolvedValue(false);
    jest
      .spyOn(AccessibilityInfo, 'addEventListener')
      .mockReturnValue({ remove: jest.fn() } as never);
    jest.spyOn(Image, 'prefetch').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders empty state and calls onImport when no cards exist', async () => {
    const onImport = jest.fn();
    const { getByTestId, getByText } = await render(
      <Feed
        data={makeSnapshot({
          cards: [],
          queue: [],
          reviews: [],
          canUndo: false,
        })}
        onAction={jest.fn()}
        onBookmark={jest.fn()}
        onImport={onImport}
        dark={false}
      />
    );

    expect(getByText('Your study feed is ready')).toBeTruthy();
    await fireEvent.press(getByTestId('feed-import-button'));
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it('renders caught-up state with stats, import, and next due time', async () => {
    const onImport = jest.fn();
    const onAction = jest.fn();
    const dueSoon = Date.now() + 25 * 60_000;
    const { getByTestId, getByText } = await render(
      <Feed
        data={makeSnapshot({
          cards: [makeCard({ id: 'card-prev', reviews: 2, due: dueSoon })],
          queue: [],
          canUndo: true,
        })}
        onAction={onAction}
        onBookmark={jest.fn()}
        onImport={onImport}
        dark
      />
    );

    expect(getByText('All caught up')).toBeTruthy();
    expect(getByTestId('feed-next-due-pill')).toBeTruthy();
    await fireEvent.press(getByTestId('feed-import-button'));
    expect(onImport).toHaveBeenCalledTimes(1);
    await fireEvent.press(getByTestId('feed-caught-up-undo'));
    expect(onAction).toHaveBeenCalledWith(
      'card-prev',
      'undo',
      expect.any(Number)
    );
  });

  it('shows daily time budget reached instead of false All caught up', async () => {
    const now = Date.now();
    const data = makeSnapshot({
      cards: [
        makeCard({ id: 'c1', reviews: 1, due: now - 10_000 }),
        makeCard({ id: 'c2', reviews: 0 }),
      ],
      queue: [],
      reviews: [makeReview({ cardId: 'c1', at: now, ms: 15 * 60_000 })],
      prefs: {
        retention: 0.9,
        newLimit: 20,
        minutes: 15,
        theme: 'system',
        examSubject: 'Neurobiology',
        examDate: '2027-02-01',
        autoApprove: false,
      },
    });

    const { getByText, queryByText } = await render(
      <Feed
        data={data}
        onAction={jest.fn()}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );

    expect(queryByText('All caught up')).toBeNull();
    expect(getByText('Daily time budget reached')).toBeTruthy();
    expect(getByText(/1 due review and 1 new remaining/i)).toBeTruthy();
  });

  it('shows daily new limit reached with next due time when unseen cards wait', async () => {
    const now = new Date();
    const nextDueAt = now.getTime() + 45 * 60_000;
    const status = computeEmptyQueueStatus(
      [
        makeCard({ id: 'c1', reviews: 1, due: nextDueAt }),
        makeCard({ id: 'c2', reviews: 0 }),
        makeCard({ id: 'c3', reviews: 0 }),
      ],
      [makeReview({ cardId: 'c1', at: now.getTime(), ms: 5_000 })],
      {
        retention: 0.9,
        newLimit: 1,
        minutes: 15,
        theme: 'system',
        examSubject: 'Neurobiology',
        examDate: '2027-02-01',
        autoApprove: false,
      },
      0,
      now
    );
    expect(status.reason).toBe('new_limit');
    expect(formatNextDue(nextDueAt, now)).toBe('in 45 min');

    const { getByText, queryByText, getByTestId } = await render(
      <Feed
        data={makeSnapshot({
          cards: [
            makeCard({ id: 'c1', reviews: 1, due: nextDueAt }),
            makeCard({ id: 'c2', reviews: 0 }),
            makeCard({ id: 'c3', reviews: 0 }),
          ],
          queue: [],
          reviews: [makeReview({ cardId: 'c1', at: now.getTime(), ms: 5_000 })],
          prefs: {
            retention: 0.9,
            newLimit: 1,
            minutes: 15,
            theme: 'system',
            examSubject: 'Neurobiology',
            examDate: '2027-02-01',
            autoApprove: false,
          },
        })}
        onAction={jest.fn()}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );

    expect(queryByText('All caught up')).toBeNull();
    expect(getByText('Daily new limit reached')).toBeTruthy();
    expect(getByTestId('feed-next-due-pill')).toBeTruthy();
  });

  it('requires reveal before grading and reveals via tap gesture or button', async () => {
    const onAction = jest.fn();
    const { getByTestId, queryByTestId, getByText } = await render(
      <Feed
        data={makeSnapshot()}
        onAction={onAction}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );

    expect(queryByTestId('feed-answer-section')).toBeNull();
    expect(queryByTestId('feed-good-button')).toBeNull();
    expect(queryByTestId('feed-again-button')).toBeNull();

    await act(async () => {
      getLatestGesture('pan').handlers.onEnd?.({
        translationX: 160,
        translationY: 0,
        velocityX: 400,
        velocityY: 0,
      });
    });
    expect(onAction).not.toHaveBeenCalled();
    expect(getByTestId('feed-blocked-hint')).toBeTruthy();
    expect(Haptics.notificationAsync).toHaveBeenCalled();

    await act(async () => {
      getLatestGesture('tap').handlers.onEnd?.({}, true);
    });
    expect(getByTestId('feed-answer-section')).toBeTruthy();
    expect(
      getByText('Calcium (Ca2+) entering the presynaptic terminal.')
    ).toBeTruthy();
    expect(Haptics.selectionAsync).toHaveBeenCalled();

    await fireEvent.press(getByTestId('feed-good-button'));
    expect(onAction).toHaveBeenCalledWith('card-1', 'good', expect.any(Number));
  });

  it('supports Again, Skip, Undo, Bookmark, and Source buttons', async () => {
    const onAction = jest.fn();
    const onBookmark = jest.fn();
    const { getByTestId, getByText } = await render(
      <Feed
        data={makeSnapshot({ canUndo: true })}
        onAction={onAction}
        onBookmark={onBookmark}
        onImport={jest.fn()}
        dark={false}
      />
    );

    await fireEvent.press(getByTestId('feed-bookmark-button'));
    expect(onBookmark).toHaveBeenCalledWith('card-1');

    await fireEvent.press(getByTestId('feed-skip-button'));
    expect(onAction).toHaveBeenCalledWith('card-1', 'skip', expect.any(Number));

    await fireEvent.press(getByTestId('feed-undo-button'));
    expect(onAction).toHaveBeenCalledWith('card-1', 'undo', expect.any(Number));

    await fireEvent.press(getByTestId('feed-reveal-button'));
    await fireEvent.press(getByTestId('feed-again-button'));
    expect(onAction).toHaveBeenCalledWith(
      'card-1',
      'again',
      expect.any(Number)
    );

    await fireEvent.press(getByTestId('feed-source-button'));
    expect(getByText('SOURCE & EVIDENCE')).toBeTruthy();
    expect(getByText('92%')).toBeTruthy();
    await fireEvent.press(getByTestId('source-modal-done'));
  });

  it('supports all directional gestures and long-press source modal', async () => {
    jest.useFakeTimers();
    const onAction = jest.fn();
    const { getByTestId, getByText } = await render(
      <Feed
        data={makeSnapshot({ canUndo: true })}
        onAction={onAction}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark
      />
    );

    await act(async () => {
      getLatestGesture('longPress').handlers.onStart?.();
    });
    expect(getByText('SOURCE & EVIDENCE')).toBeTruthy();
    await fireEvent.press(getByTestId('source-modal-close'));

    await act(async () => {
      getLatestGesture('pan').handlers.onEnd?.({
        translationX: 0,
        translationY: -130,
        velocityX: 0,
        velocityY: -200,
      });
      jest.advanceTimersByTime(200);
    });
    expect(onAction).toHaveBeenCalledWith('card-1', 'skip', expect.any(Number));

    await act(async () => {
      getLatestGesture('pan').handlers.onEnd?.({
        translationX: 0,
        translationY: 130,
        velocityX: 0,
        velocityY: 200,
      });
      jest.advanceTimersByTime(200);
    });
    expect(onAction).toHaveBeenCalledWith('card-1', 'undo', expect.any(Number));

    await fireEvent.press(getByTestId('feed-reveal-button'));
    await act(async () => {
      getLatestGesture('pan').handlers.onEnd?.({
        translationX: -140,
        translationY: 0,
        velocityX: -200,
        velocityY: 0,
      });
      jest.advanceTimersByTime(200);
    });
    expect(onAction).toHaveBeenCalledWith(
      'card-1',
      'again',
      expect.any(Number)
    );

    await act(async () => {
      getLatestGesture('pan').handlers.onEnd?.({
        translationX: 140,
        translationY: 0,
        velocityX: 200,
        velocityY: 0,
      });
      jest.advanceTimersByTime(200);
    });
    expect(onAction).toHaveBeenCalledWith('card-1', 'good', expect.any(Number));
  });

  it('disables undo actions when canUndo is false', async () => {
    const onAction = jest.fn();
    const { getByTestId } = await render(
      <Feed
        data={makeSnapshot({ canUndo: false })}
        onAction={onAction}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );

    expect(
      getByTestId('feed-undo-button').props.accessibilityState.disabled
    ).toBe(true);
    expect(
      getByTestId('feed-undo-top-button').props.accessibilityState.disabled
    ).toBe(true);

    await act(async () => {
      getLatestGesture('pan').handlers.onEnd?.({
        translationX: 0,
        translationY: 130,
        velocityX: 0,
        velocityY: 300,
      });
    });
    expect(onAction).not.toHaveBeenCalled();
    expect(getByTestId('feed-blocked-hint')).toBeTruthy();
  });

  it('never prefetches remote images and ignores non-data URIs', async () => {
    const data = makeSnapshot({
      cards: [
        makeCard({
          id: 'remote-1',
          image: 'https://example.com/cortex.png',
        }),
        makeCard({
          id: 'remote-2',
          image: 'https://example.com/next.png',
        }),
        makeCard({
          id: 'remote-3',
          image: 'file:///Users/demo/third.png',
        }),
      ],
    });

    const { queryByTestId } = await render(
      <Feed
        data={data}
        onAction={jest.fn()}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );

    expect(Image.prefetch).not.toHaveBeenCalled();
    expect(queryByTestId('occlusion-image')).toBeNull();
    expect(queryByTestId('feed-preload-image')).toBeNull();
  });

  it('renders occlusion mask for data:image URIs and preloads local third card', async () => {
    const data = makeSnapshot({
      cards: [
        makeCard({
          id: 'img-1',
          location: 'Page 2',
          image: SAMPLE_PNG,
          mask: { x: 0.1, y: 0.2, width: 0.4, height: 0.3 },
        }),
        makeCard({
          id: 'img-2',
          image: SAMPLE_JPEG,
        }),
        makeCard({
          id: 'img-3',
          image: SAMPLE_WEBP,
        }),
      ],
    });

    const { getAllByTestId, getByTestId } = await render(
      <Feed
        data={data}
        onAction={jest.fn()}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );

    expect(Image.prefetch).not.toHaveBeenCalled();
    expect(getAllByTestId('occlusion-mask-cover').length).toBeGreaterThanOrEqual(
      1
    );
    expect(
      getByTestId('feed-next-card', { includeHiddenElements: true })
    ).toBeTruthy();
    expect(
      getByTestId('feed-preload-image', { includeHiddenElements: true })
    ).toBeTruthy();

    await fireEvent.press(getByTestId('feed-reveal-button'));
    expect(getByTestId('feed-answer-section')).toBeTruthy();
  });

  it('hides unmasked PDF page images until reveal or opening Source modal', async () => {
    const data = makeSnapshot({
      cards: [
        makeCard({
          id: 'pdf-1',
          location: 'Page 7',
          image: SAMPLE_PNG,
          mask: undefined,
        }),
        makeCard({
          id: 'pdf-2',
          location: 'Page 8',
          image: SAMPLE_PNG,
          mask: undefined,
        }),
        makeCard({
          id: 'pdf-3',
          location: 'Page 9',
          image: SAMPLE_PNG,
          mask: undefined,
        }),
      ],
    });

    const { getByTestId, queryByTestId } = await render(
      <Feed
        data={data}
        onAction={jest.fn()}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );

    // Unmasked PDF page must stay hidden before reveal and not be preloaded.
    expect(getByTestId('feed-hidden-pdf-page')).toBeTruthy();
    expect(queryByTestId('occlusion-image-frame')).toBeNull();
    expect(
      queryByTestId('feed-preload-image', { includeHiddenElements: true })
    ).toBeNull();

    // Opening Source modal displays the snapshot even before reveal.
    await fireEvent.press(getByTestId('feed-source-button'));
    expect(getByTestId('source-modal-image')).toBeTruthy();
    await fireEvent.press(getByTestId('source-modal-done'));

    // Revealing the card shows the PDF page image on the card face.
    await fireEvent.press(getByTestId('feed-reveal-button'));
    expect(queryByTestId('feed-hidden-pdf-page')).toBeNull();
    expect(getByTestId('occlusion-image-frame')).toBeTruthy();
  });

  it('respects system reduced motion preference without timers on swipe', async () => {
    jest
      .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
      .mockResolvedValue(true);

    const onAction = jest.fn();
    const { getByTestId } = await render(
      <Feed
        data={makeSnapshot({ canUndo: true })}
        onAction={onAction}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );

    await waitFor(() => {
      expect(AccessibilityInfo.isReduceMotionEnabled).toHaveBeenCalled();
    });

    await fireEvent.press(getByTestId('feed-reveal-button'));
    await act(async () => {
      getLatestGesture('pan').handlers.onEnd?.({
        translationX: 150,
        translationY: 0,
        velocityX: 400,
        velocityY: 0,
      });
    });

    expect(onAction).toHaveBeenCalledWith('card-1', 'good', expect.any(Number));
  });

  it('ignores diagonal drags instead of misgrading or cancelling', async () => {
    jest.useFakeTimers();
    const onAction = jest.fn();
    const { getByTestId } = await render(
      <Feed
        data={makeSnapshot({ canUndo: true })}
        onAction={onAction}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );

    await fireEvent.press(getByTestId('feed-reveal-button'));

    // Diagonal drag (130 < 110 * 1.3 and 110 < 130 * 1.15) must not grade or skip.
    await act(async () => {
      getLatestGesture('pan').handlers.onEnd?.(
        {
          translationX: 130,
          translationY: 110,
          velocityX: 300,
          velocityY: 200,
        },
        true
      );
      jest.advanceTimersByTime(250);
    });
    expect(onAction).not.toHaveBeenCalled();

    // Cancelled pan (success === false) must not fire an action.
    await act(async () => {
      getLatestGesture('pan').handlers.onEnd?.(
        {
          translationX: 200,
          translationY: 0,
          velocityX: 900,
          velocityY: 0,
        },
        false
      );
      jest.advanceTimersByTime(250);
    });
    expect(onAction).not.toHaveBeenCalled();

    // Clean horizontal drag (150 >= 20 * 1.3) does grade Good.
    await act(async () => {
      getLatestGesture('pan').handlers.onEnd?.(
        {
          translationX: 150,
          translationY: 20,
          velocityX: 400,
          velocityY: 0,
        },
        true
      );
      jest.advanceTimersByTime(250);
    });
    expect(onAction).toHaveBeenCalledWith('card-1', 'good', expect.any(Number));
  });

  it('excludes background/inactive time and caps idle elapsed duration', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-26T15:00:00.000Z'));

    let appStateListener: ((state: AppStateStatus) => void) | null = null;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type, fn) => {
      if (type === 'change') {
        appStateListener = fn as (state: AppStateStatus) => void;
      }
      return { remove: jest.fn() } as never;
    });

    const onAction = jest.fn();
    const { getByTestId } = await render(
      <Feed
        data={makeSnapshot({ canUndo: true })}
        onAction={onAction}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );

    // 4s active foreground study.
    await act(async () => {
      jest.advanceTimersByTime(4_000);
      appStateListener?.('background');
    });

    // 5 minutes in background -> must not count.
    await act(async () => {
      jest.advanceTimersByTime(300_000);
      appStateListener?.('inactive');
      jest.advanceTimersByTime(60_000);
      appStateListener?.('active');
    });

    // 3s more active foreground study -> total should be ~7000ms.
    await act(async () => {
      jest.advanceTimersByTime(3_000);
    });

    await fireEvent.press(getByTestId('feed-reveal-button'));
    await fireEvent.press(getByTestId('feed-good-button'));
    expect(onAction).toHaveBeenLastCalledWith('card-1', 'good', 7_000);

    // Now leave card idle for 10 minutes in foreground -> capped at MAX_CARD_ELAPSED_MS.
    await act(async () => {
      jest.advanceTimersByTime(600_000);
    });
    await fireEvent.press(getByTestId('feed-skip-button'));
    expect(onAction).toHaveBeenLastCalledWith(
      'card-1',
      'skip',
      MAX_CARD_ELAPSED_MS
    );
  });

  it('prevents reveal and source modal leak when content changes on the same id', async () => {
    const first = makeCard({
      id: 'same-id',
      question: 'Original question?',
      answer: 'Original answer.',
      location: 'Page 3',
      image: SAMPLE_PNG,
      mask: undefined,
    });
    const updated = makeCard({
      id: 'same-id',
      question: 'Updated question?',
      answer: 'Updated secret answer.',
      location: 'Page 3',
      image: SAMPLE_PNG,
      mask: undefined,
    });
    const bookmarkedSame = { ...first, bookmarked: true };

    const { getByTestId, queryByTestId, rerender } = await render(
      <Feed
        data={makeSnapshot({ cards: [first], queue: [first] })}
        onAction={jest.fn()}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );

    // Reveal answer and open Source modal on the original card.
    await fireEvent.press(getByTestId('feed-reveal-button'));
    expect(getByTestId('feed-answer-section')).toBeTruthy();
    await fireEvent.press(getByTestId('feed-source-button'));
    expect(getByTestId('source-modal-sheet')).toBeTruthy();

    // Metadata-only update (bookmark toggle) preserves reveal and open modal.
    await rerender(
      <Feed
        data={makeSnapshot({ cards: [bookmarkedSame], queue: [bookmarkedSame] })}
        onAction={jest.fn()}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );
    expect(getByTestId('feed-answer-section')).toBeTruthy();
    expect(getByTestId('source-modal-sheet')).toBeTruthy();

    // Content change with the same id must immediately hide answer, PDF page, and modal.
    await rerender(
      <Feed
        data={makeSnapshot({ cards: [updated], queue: [updated] })}
        onAction={jest.fn()}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );
    expect(queryByTestId('feed-answer-section')).toBeNull();
    expect(queryByTestId('source-modal-sheet')).toBeNull();
    expect(getByTestId('feed-hidden-pdf-page')).toBeTruthy();
  });

  it('renders SourceModal evidence fields, bookmark toggle, and backdrop dismiss', async () => {
    const onBookmark = jest.fn();
    const card = makeCard({
      id: 'src-card',
      source: 'Lecture 5.pdf',
      subject: 'Cardiology',
      location: 'Slide 12',
      excerpt: 'Starling law relates preload to stroke volume.',
      explanation: 'Increased venous return stretches sarcomeres.',
      generator: 'reflex-grounded-v2',
      confidence: 0.85,
      reviews: 4,
      mistakes: 1,
      bookmarked: false,
      image: 'https://example.com/blocked-remote.png',
    });

    const { getByTestId, queryByTestId, getByText, rerender } = await render(
      <Feed
        data={makeSnapshot({ cards: [card], queue: [card] })}
        onAction={jest.fn()}
        onBookmark={onBookmark}
        onImport={jest.fn()}
        dark={false}
      />
    );

    await fireEvent.press(getByTestId('feed-source-chip'));
    const sheet = getByTestId('source-modal-sheet');
    const modal = within(sheet);
    expect(sheet).toBeTruthy();
    expect(modal.getByText('Lecture 5.pdf')).toBeTruthy();
    expect(modal.getByText('Slide 12')).toBeTruthy();
    expect(
      modal.getByText('Starling law relates preload to stroke volume.')
    ).toBeTruthy();
    expect(
      modal.getByText('Increased venous return stretches sarcomeres.')
    ).toBeTruthy();
    expect(modal.getByText('85%')).toBeTruthy();
    expect(modal.getByText('reflex-grounded-v2')).toBeTruthy();
    expect(modal.getByText('4')).toBeTruthy();
    expect(modal.getByText('75%')).toBeTruthy();
    expect(queryByTestId('source-modal-image')).toBeNull();

    // Bookmark button inside SourceModal fires onBookmark and reflects saved state.
    await fireEvent.press(getByTestId('source-modal-bookmark'));
    expect(onBookmark).toHaveBeenCalledWith('src-card');

    const savedCard = { ...card, bookmarked: true };
    await rerender(
      <Feed
        data={makeSnapshot({ cards: [savedCard], queue: [savedCard] })}
        onAction={jest.fn()}
        onBookmark={onBookmark}
        onImport={jest.fn()}
        dark={false}
      />
    );
    expect(getByText('Saved')).toBeTruthy();
    expect(
      getByTestId('source-modal-bookmark').props.accessibilityState.selected
    ).toBe(true);

    // Backdrop press closes the modal cleanly (hidden from a11y tree due to accessibilityViewIsModal).
    await fireEvent.press(
      getByTestId('source-modal-backdrop', { includeHiddenElements: true })
    );
    expect(queryByTestId('source-modal-sheet')).toBeNull();
  });

  it('keeps short cards uncluttered and offers Read full card for long text or high font scale', async () => {
    const shortCard = makeCard({
      id: 'short-1',
      question: 'Short prompt?',
      answer: 'Short answer.',
      explanation: undefined,
    });
    const longCard = makeCard({
      id: 'long-1',
      question:
        'Explain in complete physiological detail how voltage-gated calcium channel opening couples presynaptic action potential arrival to rapid synchronous neurotransmitter vesicle fusion at the active zone.',
      answer:
        'Calcium ions enter down their electrochemical gradient, bind the C2 domains of synaptotagmin, and trigger SNARE complex zippering that fuses the vesicle membrane with the plasma membrane.',
      explanation:
        'Complexin normally clamps partially zippered SNAREs until Ca2+-bound synaptotagmin displaces the clamp.',
    });

    // Helper checks.
    expect(shouldOfferFullCardReader(shortCard, false, 1)).toBe(false);
    expect(
      shouldOfferFullCardReader(shortCard, false, HIGH_FONT_SCALE_THRESHOLD)
    ).toBe(true);
    expect(shouldOfferFullCardReader(longCard, false, 1)).toBe(true);

    // Short card at normal font scale does not render Read full card button.
    // (jest-expo defaults window fontScale to 2, so set standard 1x explicitly.)
    const dimSpy = jest.spyOn(Dimensions, 'get').mockReturnValue({
      width: 390,
      height: 844,
      scale: 3,
      fontScale: 1,
    });
    const onAction = jest.fn();
    const { queryByTestId, getByTestId, rerender } = await render(
      <Feed
        data={makeSnapshot({ cards: [shortCard], queue: [shortCard] })}
        onAction={onAction}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );
    expect(queryByTestId('feed-read-full-button')).toBeNull();

    // Long card shows Read full card button; answer remains hidden inside modal before reveal.
    await rerender(
      <Feed
        data={makeSnapshot({ cards: [longCard], queue: [longCard] })}
        onAction={onAction}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );
    await fireEvent.press(getByTestId('feed-read-full-button'));
    const sheet = getByTestId('full-card-modal-sheet');
    const modal = within(sheet);
    expect(modal.getByTestId('full-card-modal-scroll')).toBeTruthy();
    expect(modal.getByText(longCard.question)).toBeTruthy();
    expect(modal.queryByTestId('full-card-modal-answer')).toBeNull();
    expect(modal.getByTestId('full-card-modal-hidden-notice')).toBeTruthy();

    // Reveal from inside modal exposes full answer, then Done returns to main screen to grade.
    await fireEvent.press(modal.getByTestId('full-card-modal-reveal'));
    expect(modal.getByTestId('full-card-modal-answer')).toBeTruthy();
    expect(modal.getByText(longCard.answer)).toBeTruthy();
    expect(modal.getByText(longCard.explanation as string)).toBeTruthy();

    await fireEvent.press(modal.getByTestId('full-card-modal-done'));
    expect(queryByTestId('full-card-modal-sheet')).toBeNull();

    // Main-screen grading buttons still grade the card cleanly.
    await fireEvent.press(getByTestId('feed-good-button'));
    expect(onAction).toHaveBeenCalledWith('long-1', 'good', expect.any(Number));
  });

  it('offers Read full card on short cards when Dynamic Type fontScale is elevated', async () => {
    const dimSpy = jest.spyOn(Dimensions, 'get').mockReturnValue({
      width: 390,
      height: 844,
      scale: 3,
      fontScale: 1.4,
    });

    const shortCard = makeCard({
      id: 'scaled-1',
      question: 'Short?',
      answer: 'Yes.',
      explanation: undefined,
    });

    const { getByTestId, queryByTestId } = await render(
      <Feed
        data={makeSnapshot({ cards: [shortCard], queue: [shortCard] })}
        onAction={jest.fn()}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark
      />
    );

    expect(getByTestId('feed-read-full-button')).toBeTruthy();
    await fireEvent.press(getByTestId('feed-read-full-button'));
    expect(queryByTestId('full-card-modal-answer')).toBeNull();
    dimSpy.mockRestore();
  });

  it('closes FullCardModal without leaking when content changes on the same id', async () => {
    const first = makeCard({
      id: 'long-same-id',
      question: 'A'.repeat(180),
      answer: 'Original answer.',
      location: 'Page 5',
      image: SAMPLE_PNG,
      mask: undefined,
    });
    const edited = makeCard({
      id: 'long-same-id',
      question: 'B'.repeat(180),
      answer: 'New secret answer.',
      location: 'Page 5',
      image: SAMPLE_PNG,
      mask: undefined,
    });

    const { getByTestId, queryByTestId, rerender } = await render(
      <Feed
        data={makeSnapshot({ cards: [first], queue: [first] })}
        onAction={jest.fn()}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );

    await fireEvent.press(getByTestId('feed-reveal-button'));
    await fireEvent.press(getByTestId('feed-read-full-button'));
    expect(getByTestId('full-card-modal-answer')).toBeTruthy();

    await rerender(
      <Feed
        data={makeSnapshot({ cards: [edited], queue: [edited] })}
        onAction={jest.fn()}
        onBookmark={jest.fn()}
        onImport={jest.fn()}
        dark={false}
      />
    );
    expect(queryByTestId('full-card-modal-sheet')).toBeNull();
    expect(queryByTestId('feed-answer-section')).toBeNull();
    expect(getByTestId('feed-hidden-pdf-page')).toBeTruthy();
  });
});

export type _ExpectedAction = Action;
