import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  AppState,
  Image,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import type { Action, Snapshot } from './types';
import { FeedCard } from './feed/FeedCard';
import { FullCardModal } from './feed/FullCardModal';
import { SourceModal } from './feed/SourceModal';
import {
  clampCardElapsedMs,
  computeEmptyQueueStatus,
  computeProgress,
  getCardContentKey,
  getPalette,
  isValidDataImageUri,
  shouldHideImageBeforeReveal,
  shouldOfferFullCardReader,
} from './feed/theme';
import {
  hapticAgain,
  hapticBlocked,
  hapticBookmark,
  hapticGood,
  hapticReveal,
  hapticSkip,
  hapticSource,
  hapticThreshold,
  hapticUndo,
} from './feed/haptics';

export type FeedProps = {
  data: Snapshot;
  onAction: (id: string, action: Action, ms: number) => void;
  onBookmark: (id: string) => void;
  onImport: () => void;
  dark: boolean;
};

const EXIT_DISTANCE_Y = 640;
const VERTICAL_THRESHOLD = 90;
const VELOCITY_THRESHOLD = 750;
const SPRING_CONFIG = { damping: 20, stiffness: 260, mass: 0.75 };

function isAppStateActive(state: string | null | undefined): boolean {
  return state !== 'background' && state !== 'inactive';
}

export default function Feed({
  data,
  onAction,
  onBookmark,
  onImport,
  dark,
}: FeedProps) {
  const palette = useMemo(() => getPalette(dark), [dark]);
  const { width: screenWidth, fontScale } = useWindowDimensions();
  const horizontalThreshold = Math.min(112, Math.round(screenWidth * 0.28));

  const { canUndo, cards, pending, prefs, queue, reviews } = data;
  const activeCard = queue[0] ?? null;
  const nextCard = queue[1] ?? null;
  const preloadCard = queue[2] ?? null;

  const activeCardKey = useMemo(
    () => getCardContentKey(activeCard),
    [
      activeCard?.id,
      activeCard?.question,
      activeCard?.answer,
      activeCard?.explanation,
      activeCard?.excerpt,
      activeCard?.source,
      activeCard?.location,
      activeCard?.image,
      activeCard?.mask?.x,
      activeCard?.mask?.y,
      activeCard?.mask?.width,
      activeCard?.mask?.height,
    ]
  );

  // Keying reveal/modal state to the card content fingerprint guarantees zero
  // single-frame leak even if a card keeps the same `id` with updated content.
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [sourceOpenKey, setSourceOpenKey] = useState<string | null>(null);
  const [fullCardOpenKey, setFullCardOpenKey] = useState<string | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [blockedHint, setBlockedHint] = useState<string | null>(null);

  const revealed = activeCardKey !== null && revealedKey === activeCardKey;
  const sourceOpen = activeCardKey !== null && sourceOpenKey === activeCardKey;
  const fullCardOpen =
    activeCardKey !== null && fullCardOpenKey === activeCardKey;
  const showReadFullButton = shouldOfferFullCardReader(
    activeCard,
    revealed,
    fontScale
  );

  const accumulatedMsRef = useRef<number>(0);
  const activeStartedAtRef = useRef<number | null>(
    isAppStateActive(AppState.currentState) ? Date.now() : null
  );
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isExitingRef = useRef(false);
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;

  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const cardOpacity = useSharedValue(1);
  const progressValue = useSharedValue(0);
  const crossedThreshold = useSharedValue(false);

  const progress = useMemo(
    () => computeProgress(reviews, queue.length),
    [queue.length, reviews]
  );

  // Track system Reduced Motion setting across Expo / RN versions.
  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted) setReducedMotion(Boolean(enabled));
      })
      .catch(() => {});

    const subscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      (enabled) => {
        setReducedMotion(Boolean(enabled));
      }
    );

    return () => {
      mounted = false;
      subscription?.remove();
    };
  }, []);

  // Animate top progress bar cleanly.
  useEffect(() => {
    progressValue.value = withTiming(progress.ratio, {
      duration: reducedMotion ? 0 : 280,
    });
  }, [progress.ratio, progressValue, reducedMotion]);

  // Track foreground/background transitions so inactive time is excluded from
  // the elapsed study duration reported to the daily budget.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      const now = Date.now();
      if (isAppStateActive(nextState)) {
        if (activeStartedAtRef.current === null) {
          activeStartedAtRef.current = now;
        }
      } else if (activeStartedAtRef.current !== null) {
        accumulatedMsRef.current += Math.max(0, now - activeStartedAtRef.current);
        activeStartedAtRef.current = null;
      }
    });

    return () => {
      subscription?.remove();
    };
  }, []);

  const getElapsedMs = useCallback((): number => {
    const live =
      activeStartedAtRef.current !== null
        ? Math.max(0, Date.now() - activeStartedAtRef.current)
        : 0;
    return clampCardElapsedMs(accumulatedMsRef.current + live);
  }, []);

  // Reset per-card state whenever the top queued card or its content changes.
  useEffect(() => {
    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (hintTimerRef.current) {
      clearTimeout(hintTimerRef.current);
      hintTimerRef.current = null;
    }
    isExitingRef.current = false;
    setRevealedKey(null);
    setSourceOpenKey(null);
    setFullCardOpenKey(null);
    setBlockedHint(null);
    accumulatedMsRef.current = 0;
    activeStartedAtRef.current = isAppStateActive(AppState.currentState)
      ? Date.now()
      : null;

    translateX.value = 0;
    translateY.value = 0;
    if (reducedMotionRef.current) {
      cardOpacity.value = 1;
    } else {
      cardOpacity.value = 0.92;
      cardOpacity.value = withTiming(1, { duration: 160 });
    }
    // Intentionally reset only when the active card content fingerprint changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCardKey]);

  // Preload note: strictly offline — no remote Image.prefetch calls.
  // Adjacent card images render inside the tucked preview card (queue[1]) or
  // hidden 1x1 decoder (queue[2]) only when they are validated data:image URIs.
  const canPreloadThirdImage =
    isValidDataImageUri(preloadCard?.image) &&
    !shouldHideImageBeforeReveal(preloadCard?.location, preloadCard?.mask);

  useEffect(() => {
    return () => {
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
    };
  }, []);

  const showBlockedHint = useCallback((message: string) => {
    setBlockedHint(message);
    hapticBlocked();
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    hintTimerRef.current = setTimeout(() => {
      setBlockedHint(null);
    }, 1800);
  }, []);

  const triggerHapticForAction = useCallback((action: Action) => {
    if (action === 'good') hapticGood();
    else if (action === 'again') hapticAgain();
    else if (action === 'skip') hapticSkip();
    else hapticUndo();
  }, []);

  const dispatchAction = useCallback(
    (action: Action, cardIdOverride?: string) => {
      const targetId =
        cardIdOverride ??
        activeCard?.id ??
        reviews[reviews.length - 1]?.cardId ??
        cards[0]?.id ??
        '';
      if (!targetId && action !== 'undo') return;
      if ((action === 'good' || action === 'again') && !revealed) {
        showBlockedHint('Reveal the answer before grading');
        return;
      }
      if (action === 'undo' && !canUndo) {
        showBlockedHint('Nothing to undo yet');
        return;
      }

      const elapsed = getElapsedMs();
      triggerHapticForAction(action);
      onAction(targetId, action, elapsed);
    },
    [
      activeCard?.id,
      canUndo,
      cards,
      getElapsedMs,
      onAction,
      revealed,
      reviews,
      showBlockedHint,
      triggerHapticForAction,
    ]
  );

  const commitGestureAction = useCallback(
    (action: Action) => {
      if (!activeCard || isExitingRef.current) return;
      isExitingRef.current = true;
      const cardId = activeCard.id;

      const finish = () => {
        isExitingRef.current = false;
        dispatchAction(action, cardId);
      };

      if (reducedMotion) {
        cardOpacity.value = withTiming(0, { duration: 80 });
        finish();
        return;
      }

      const exitX =
        action === 'good'
          ? screenWidth * 1.15
          : action === 'again'
            ? -screenWidth * 1.15
            : 0;
      const exitY =
        action === 'skip'
          ? -EXIT_DISTANCE_Y
          : action === 'undo'
            ? EXIT_DISTANCE_Y
            : 0;

      translateX.value = withTiming(exitX, { duration: 170 });
      translateY.value = withTiming(exitY, { duration: 170 });
      cardOpacity.value = withTiming(0, { duration: 150 });

      exitTimerRef.current = setTimeout(() => {
        exitTimerRef.current = null;
        finish();
      }, 170);
    },
    [
      activeCard,
      cardOpacity,
      dispatchAction,
      reducedMotion,
      screenWidth,
      translateX,
      translateY,
    ]
  );

  const handleReveal = useCallback(() => {
    if (!activeCardKey || revealed) return;
    setBlockedHint(null);
    setRevealedKey(activeCardKey);
    hapticReveal();
  }, [activeCardKey, revealed]);

  const handleOpenSource = useCallback(() => {
    if (!activeCardKey) return;
    hapticSource();
    setSourceOpenKey(activeCardKey);
  }, [activeCardKey]);

  const handleCloseSource = useCallback(() => {
    setSourceOpenKey(null);
  }, []);

  const handleOpenFullCard = useCallback(() => {
    if (!activeCardKey) return;
    hapticSource();
    setFullCardOpenKey(activeCardKey);
  }, [activeCardKey]);

  const handleCloseFullCard = useCallback(() => {
    setFullCardOpenKey(null);
  }, []);

  const handleBookmark = useCallback(
    (id: string) => {
      hapticBookmark();
      onBookmark(id);
    },
    [onBookmark]
  );

  const handleThresholdCross = useCallback(() => {
    hapticThreshold();
  }, []);

  // Compose card gestures: Pan (directional swipe), LongPress (source), Tap (reveal).
  // Race resolves immediately on tap without waiting for longPress minDuration.
  const cardGesture = useMemo(() => {
    const tap = Gesture.Tap()
      .maxDuration(440)
      .maxDistance(12)
      .onEnd((_event, success) => {
        if (success) {
          runOnJS(handleReveal)();
        }
      });

    const longPress = Gesture.LongPress()
      .minDuration(450)
      .maxDistance(12)
      .onStart(() => {
        runOnJS(handleOpenSource)();
      });

    const pan = Gesture.Pan()
      .minDistance(12)
      .onBegin(() => {
        crossedThreshold.value = false;
      })
      .onUpdate((event) => {
        const dragScale = reducedMotion ? 0.35 : 1;
        translateX.value = event.translationX * dragScale;
        translateY.value = event.translationY * dragScale;

        const overHorizontal =
          Math.abs(event.translationX) >= horizontalThreshold;
        const overVertical = Math.abs(event.translationY) >= VERTICAL_THRESHOLD;
        const overAny = overHorizontal || overVertical;

        if (overAny && !crossedThreshold.value) {
          crossedThreshold.value = true;
          runOnJS(handleThresholdCross)();
        } else if (!overAny && crossedThreshold.value) {
          crossedThreshold.value = false;
        }
      })
      .onEnd((event, success) => {
        const resetPosition = () => {
          if (reducedMotion) {
            translateX.value = withTiming(0, { duration: 100 });
            translateY.value = withTiming(0, { duration: 100 });
          } else {
            translateX.value = withSpring(0, SPRING_CONFIG);
            translateY.value = withSpring(0, SPRING_CONFIG);
          }
        };

        if (success === false) {
          resetPosition();
          return;
        }

        const tx = event.translationX;
        const ty = event.translationY;
        const vx = event.velocityX;
        const vy = event.velocityY;
        // Require stronger horizontal dominance (1.3x) to avoid diagonal misgrading.
        const isHorizontal = Math.abs(tx) >= Math.abs(ty) * 1.3;
        const isVertical = Math.abs(ty) >= Math.abs(tx) * 1.15;

        if (isHorizontal) {
          const triggerRight =
            tx >= horizontalThreshold || (vx >= VELOCITY_THRESHOLD && tx > 36);
          const triggerLeft =
            tx <= -horizontalThreshold ||
            (vx <= -VELOCITY_THRESHOLD && tx < -36);

          if (triggerRight) {
            if (revealed) {
              runOnJS(commitGestureAction)('good');
            } else {
              runOnJS(showBlockedHint)('Reveal the answer before grading');
              resetPosition();
            }
            return;
          }

          if (triggerLeft) {
            if (revealed) {
              runOnJS(commitGestureAction)('again');
            } else {
              runOnJS(showBlockedHint)('Reveal the answer before grading');
              resetPosition();
            }
            return;
          }
        } else if (isVertical) {
          const triggerUp =
            ty <= -VERTICAL_THRESHOLD ||
            (vy <= -VELOCITY_THRESHOLD && ty < -32);
          const triggerDown =
            ty >= VERTICAL_THRESHOLD || (vy >= VELOCITY_THRESHOLD && ty > 32);

          if (triggerUp) {
            runOnJS(commitGestureAction)('skip');
            return;
          }

          if (triggerDown) {
            if (canUndo) {
              runOnJS(commitGestureAction)('undo');
            } else {
              runOnJS(showBlockedHint)('Nothing to undo yet');
              resetPosition();
            }
            return;
          }
        }

        resetPosition();
      });

    return Gesture.Race(pan, longPress, tap);
  }, [
    canUndo,
    commitGestureAction,
    crossedThreshold,
    handleOpenSource,
    handleReveal,
    handleThresholdCross,
    horizontalThreshold,
    reducedMotion,
    revealed,
    showBlockedHint,
    translateX,
    translateY,
  ]);

  const activeCardStyle = useAnimatedStyle(() => {
    const rotateDeg = reducedMotion
      ? 0
      : interpolate(
          translateX.value,
          [-screenWidth, 0, screenWidth],
          [-10, 0, 10],
          'clamp'
        );

    return {
      opacity: cardOpacity.value,
      transform: [
        { translateX: translateX.value },
        { translateY: translateY.value },
        { rotate: `${rotateDeg}deg` },
      ],
    };
  });

  const nextCardStyle = useAnimatedStyle(() => {
    const dragDistance = Math.hypot(translateX.value, translateY.value);
    const lift = reducedMotion
      ? 0
      : interpolate(dragDistance, [0, 140], [0, 1], 'clamp');

    return {
      opacity: interpolate(lift, [0, 1], [0.46, 0.85], 'clamp'),
      transform: [
        { scale: interpolate(lift, [0, 1], [0.95, 0.99], 'clamp') },
        { translateY: interpolate(lift, [0, 1], [12, 3], 'clamp') },
      ],
    };
  });

  const progressBarStyle = useAnimatedStyle(() => ({
    width: `${Math.round(progressValue.value * 100)}%`,
  }));

  // Empty state: no cards imported yet.
  if (cards.length === 0) {
    return (
      <View
        testID="feed-empty-state"
        style={[styles.container, { backgroundColor: palette.bg }]}
      >
        <View style={styles.stateCenter}>
          <View
            style={[
              styles.stateIconBadge,
              {
                backgroundColor: palette.accentSoft,
                borderColor: palette.accentBorder,
              },
            ]}
          >
            <Ionicons
              name="layers-outline"
              size={30}
              color={palette.accent}
            />
          </View>
          <Text style={[styles.stateTitle, { color: palette.text }]}>
            Your study feed is ready
          </Text>
          <Text
            style={[
              styles.stateSubtitle,
              { color: palette.textSecondary },
            ]}
          >
            Import notes, slides, or PDFs to build a grounded deck of active
            recall cards.
          </Text>
          <Pressable
            testID="feed-import-button"
            onPress={onImport}
            style={[
              styles.statePrimaryButton,
              { backgroundColor: palette.accent },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Import study material"
          >
            <Ionicons
              name="add-circle-outline"
              size={19}
              color={palette.onAccent}
            />
            <Text
              style={[
                styles.statePrimaryText,
                { color: palette.onAccent },
              ]}
            >
              Import study material
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // Empty-queue state: distinguishes time budget & new-card limit from caught up.
  if (!activeCard) {
    const emptyStatus = computeEmptyQueueStatus(
      cards,
      reviews,
      prefs,
      pending.length
    );
    const iconName =
      emptyStatus.reason === 'budget'
        ? 'timer-outline'
        : emptyStatus.reason === 'new_limit'
          ? 'layers-outline'
          : 'checkmark-done-outline';

    return (
      <View
        testID="feed-caught-up-state"
        style={[styles.container, { backgroundColor: palette.bg }]}
      >
        <View style={styles.stateCenter}>
          <View
            style={[
              styles.stateIconBadge,
              {
                backgroundColor: palette.accentSoft,
                borderColor: palette.accentBorder,
              },
            ]}
          >
            <Ionicons name={iconName} size={30} color={palette.accent} />
          </View>
          <Text style={[styles.stateTitle, { color: palette.text }]}>
            {emptyStatus.title}
          </Text>
          <Text
            style={[
              styles.stateSubtitle,
              { color: palette.textSecondary },
            ]}
          >
            {emptyStatus.subtitle}
          </Text>

          {emptyStatus.nextDueLabel ? (
            <View
              testID="feed-next-due-pill"
              style={[
                styles.nextDuePill,
                {
                  backgroundColor: palette.surfaceSubtle,
                  borderColor: palette.border,
                },
              ]}
            >
              <Ionicons
                name="time-outline"
                size={14}
                color={palette.accent}
              />
              <Text
                style={[styles.nextDueText, { color: palette.textSecondary }]}
              >
                Next due {emptyStatus.nextDueLabel}
              </Text>
            </View>
          ) : null}

          <View style={styles.stateActions}>
            <Pressable
              testID="feed-import-button"
              onPress={onImport}
              style={[
                styles.statePrimaryButton,
                { backgroundColor: palette.accent },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Import more study material"
            >
              <Ionicons
                name="add-circle-outline"
                size={19}
                color={palette.onAccent}
              />
              <Text
                style={[
                  styles.statePrimaryText,
                  { color: palette.onAccent },
                ]}
              >
                Import more
              </Text>
            </Pressable>

            {canUndo ? (
              <Pressable
                testID="feed-caught-up-undo"
                onPress={() => dispatchAction('undo')}
                style={[
                  styles.stateSecondaryButton,
                  {
                    backgroundColor: palette.surface,
                    borderColor: palette.border,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Undo last review"
              >
                <Ionicons
                  name="arrow-undo-outline"
                  size={18}
                  color={palette.text}
                />
                <Text
                  style={[
                    styles.stateSecondaryText,
                    { color: palette.text },
                  ]}
                >
                  Undo last
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    );
  }

  return (
    <View
      testID="feed-screen"
      style={[styles.container, { backgroundColor: palette.bg }]}
    >
      {/* Top session chrome */}
      <View style={styles.topBar}>
        <View style={styles.sessionMeta}>
          <Text
            style={[styles.sessionCount, { color: palette.text }]}
            numberOfLines={1}
          >
            {queue.length} left
          </Text>
          <Text
            style={[styles.sessionSub, { color: palette.textMuted }]}
            numberOfLines={1}
          >
            {progress.reviewedToday > 0
              ? `${progress.reviewedToday} done today`
              : `${cards.length} in deck`}
          </Text>
        </View>

        <View style={styles.topActions}>
          <Pressable
            testID="feed-bookmark-button"
            onPress={() => handleBookmark(activeCard.id)}
            style={[
              styles.iconButton,
              {
                backgroundColor: activeCard.bookmarked
                  ? palette.bookmarkSoft
                  : palette.surfaceSubtle,
                borderColor: activeCard.bookmarked
                  ? palette.bookmark
                  : palette.border,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel={
              activeCard.bookmarked ? 'Remove bookmark' : 'Bookmark card'
            }
            accessibilityState={{ selected: activeCard.bookmarked }}
          >
            <Ionicons
              name={activeCard.bookmarked ? 'bookmark' : 'bookmark-outline'}
              size={18}
              color={
                activeCard.bookmarked
                  ? palette.bookmark
                  : palette.textSecondary
              }
            />
          </Pressable>

          <Pressable
            testID="feed-source-button"
            onPress={handleOpenSource}
            style={[
              styles.iconButton,
              {
                backgroundColor: palette.surfaceSubtle,
                borderColor: palette.border,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel="View card source"
          >
            <Ionicons
              name="document-text-outline"
              size={18}
              color={palette.textSecondary}
            />
          </Pressable>

          <Pressable
            testID="feed-undo-top-button"
            onPress={() => dispatchAction('undo')}
            disabled={!canUndo}
            style={[
              styles.iconButton,
              {
                backgroundColor: palette.surfaceSubtle,
                borderColor: palette.border,
                opacity: canUndo ? 1 : 0.42,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Undo last action"
            accessibilityState={{ disabled: !canUndo }}
          >
            <Ionicons
              name="arrow-undo-outline"
              size={18}
              color={palette.textSecondary}
            />
          </Pressable>
        </View>
      </View>

      {/* Progress bar */}
      <View
        testID="feed-progress-bar"
        style={[
          styles.progressTrack,
          { backgroundColor: palette.surfaceSubtle },
        ]}
        accessibilityRole="progressbar"
        accessibilityLabel="Session progress"
        accessibilityValue={{
          min: 0,
          max: 100,
          now: Math.round(progress.ratio * 100),
        }}
      >
        <Animated.View
          style={[
            styles.progressFill,
            { backgroundColor: palette.accent },
            progressBarStyle,
          ]}
        />
      </View>

      {/* Full-screen card deck stage */}
      <View style={styles.deckStage}>
        {/* Preloaded adjacent card tucked behind */}
        {nextCard ? (
          <Animated.View
            pointerEvents="none"
            style={[styles.cardSlot, nextCardStyle]}
          >
            <FeedCard
              card={nextCard}
              palette={palette}
              revealed={false}
              reducedMotion={reducedMotion}
              canUndo={canUndo}
              isPreview
            />
          </Animated.View>
        ) : null}

        {/* Hidden preload image for queue[2] (validated local data:image only) */}
        {canPreloadThirdImage && preloadCard?.image ? (
          <Image
            testID="feed-preload-image"
            source={{ uri: preloadCard.image.trim() }}
            style={styles.hiddenPreload}
            accessibilityElementsHidden
            importantForAccessibility="no"
          />
        ) : null}

        {/* Active interactive card */}
        <GestureDetector gesture={cardGesture}>
          <Animated.View style={[styles.cardSlot, activeCardStyle]}>
            <FeedCard
              key={activeCardKey ?? activeCard.id}
              card={activeCard}
              palette={palette}
              revealed={revealed}
              reducedMotion={reducedMotion}
              canUndo={canUndo}
              blockedHint={blockedHint}
              translateX={translateX}
              translateY={translateY}
            />
          </Animated.View>
        </GestureDetector>
      </View>

      {/* Accessible action dock */}
      <View style={styles.actionDock}>
        {showReadFullButton ? (
          <Pressable
            testID="feed-read-full-button"
            onPress={handleOpenFullCard}
            style={[
              styles.readFullButton,
              {
                backgroundColor: palette.surfaceSubtle,
                borderColor: palette.border,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Read full card"
            accessibilityHint="Opens scrollable view of the card text"
          >
            <Ionicons
              name="expand-outline"
              size={16}
              color={palette.accent}
            />
            <Text style={[styles.readFullText, { color: palette.accent }]}>
              Read full card
            </Text>
          </Pressable>
        ) : null}

        {!revealed ? (
          <Pressable
            testID="feed-reveal-button"
            onPress={handleReveal}
            style={[
              styles.revealButton,
              { backgroundColor: palette.accent },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Reveal answer"
          >
            <Ionicons
              name="eye-outline"
              size={20}
              color={palette.onAccent}
            />
            <Text
              style={[
                styles.revealButtonText,
                { color: palette.onAccent },
              ]}
            >
              Reveal answer
            </Text>
          </Pressable>
        ) : (
          <View style={styles.gradeRow}>
            <Pressable
              testID="feed-again-button"
              onPress={() => dispatchAction('again')}
              style={[
                styles.gradeButton,
                {
                  backgroundColor: palette.againSoft,
                  borderColor: palette.againBorder,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Again, review soon"
              accessibilityHint="Or swipe left"
            >
              <Ionicons
                name="refresh-outline"
                size={20}
                color={palette.again}
              />
              <Text
                style={[styles.gradeLabel, { color: palette.again }]}
              >
                Again
              </Text>
              <Text
                style={[styles.gradeHint, { color: palette.again }]}
              >
                ← Swipe
              </Text>
            </Pressable>

            <Pressable
              testID="feed-good-button"
              onPress={() => dispatchAction('good')}
              style={[
                styles.gradeButton,
                {
                  backgroundColor: palette.accent,
                  borderColor: palette.accent,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Good, schedule later"
              accessibilityHint="Or swipe right"
            >
              <Ionicons
                name="checkmark-outline"
                size={21}
                color={palette.onAccent}
              />
              <Text
                style={[styles.gradeLabel, { color: palette.onAccent }]}
              >
                Good
              </Text>
              <Text
                style={[styles.gradeHint, { color: palette.onAccent }]}
              >
                Swipe →
              </Text>
            </Pressable>
          </View>
        )}

        <View style={styles.secondaryRow}>
          <Pressable
            testID="feed-skip-button"
            onPress={() => dispatchAction('skip')}
            style={[
              styles.chipButton,
              {
                backgroundColor: palette.surfaceSubtle,
                borderColor: palette.border,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Skip card"
            accessibilityHint="Or swipe up"
          >
            <Ionicons
              name="arrow-up-outline"
              size={15}
              color={palette.textSecondary}
            />
            <Text
              style={[styles.chipText, { color: palette.textSecondary }]}
            >
              Skip
            </Text>
          </Pressable>

          <Pressable
            testID="feed-undo-button"
            onPress={() => dispatchAction('undo')}
            disabled={!canUndo}
            style={[
              styles.chipButton,
              {
                backgroundColor: palette.surfaceSubtle,
                borderColor: palette.border,
                opacity: canUndo ? 1 : 0.42,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Undo"
            accessibilityHint="Or swipe down"
            accessibilityState={{ disabled: !canUndo }}
          >
            <Ionicons
              name="arrow-down-outline"
              size={15}
              color={palette.textSecondary}
            />
            <Text
              style={[styles.chipText, { color: palette.textSecondary }]}
            >
              Undo
            </Text>
          </Pressable>

          <Pressable
            testID="feed-source-chip"
            onPress={handleOpenSource}
            style={[
              styles.chipButton,
              {
                backgroundColor: palette.surfaceSubtle,
                borderColor: palette.border,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Open source details"
            accessibilityHint="Or long press card"
          >
            <Ionicons
              name="document-text-outline"
              size={15}
              color={palette.textSecondary}
            />
            <Text
              style={[styles.chipText, { color: palette.textSecondary }]}
            >
              Source
            </Text>
          </Pressable>
        </View>
      </View>

      <FullCardModal
        visible={fullCardOpen}
        card={activeCard}
        revealed={revealed}
        palette={palette}
        reducedMotion={reducedMotion}
        onReveal={handleReveal}
        onClose={handleCloseFullCard}
      />

      <SourceModal
        visible={sourceOpen}
        card={activeCard}
        palette={palette}
        reducedMotion={reducedMotion}
        onClose={handleCloseSource}
        onBookmark={handleBookmark}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 12,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    gap: 12,
  },
  sessionMeta: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
    flexShrink: 1,
  },
  sessionCount: {
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  sessionSub: {
    fontSize: 13,
    fontWeight: '500',
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    marginBottom: 14,
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
  },
  deckStage: {
    flex: 1,
    position: 'relative',
    marginBottom: 14,
  },
  cardSlot: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  hiddenPreload: {
    position: 'absolute',
    width: 1,
    height: 1,
    opacity: 0,
  },
  actionDock: {
    gap: 10,
  },
  readFullButton: {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
  },
  readFullText: {
    fontSize: 14,
    fontWeight: '600',
  },
  revealButton: {
    minHeight: 54,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  revealButtonText: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.1,
  },
  gradeRow: {
    flexDirection: 'row',
    gap: 10,
  },
  gradeButton: {
    flex: 1,
    minHeight: 58,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
  },
  gradeLabel: {
    fontSize: 15,
    fontWeight: '700',
  },
  gradeHint: {
    fontSize: 11,
    fontWeight: '500',
    opacity: 0.78,
  },
  secondaryRow: {
    flexDirection: 'row',
    gap: 8,
  },
  chipButton: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  stateCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 14,
  },
  stateIconBadge: {
    width: 64,
    height: 64,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  stateTitle: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.4,
    textAlign: 'center',
  },
  stateSubtitle: {
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
  },
  nextDuePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  nextDueText: {
    fontSize: 13,
    fontWeight: '600',
  },
  stateActions: {
    marginTop: 8,
    width: '100%',
    gap: 10,
  },
  statePrimaryButton: {
    minHeight: 52,
    width: '100%',
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 20,
  },
  statePrimaryText: {
    fontSize: 16,
    fontWeight: '700',
  },
  stateSecondaryButton: {
    minHeight: 48,
    width: '100%',
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  stateSecondaryText: {
    fontSize: 15,
    fontWeight: '600',
  },
});
