import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  FadeIn,
  interpolate,
  type SharedValue,
  useAnimatedStyle,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import type { StudyCard } from '../types';
import { OcclusionImage } from './OcclusionImage';
import {
  type FeedPalette,
  isValidDataImageUri,
  shouldHideImageBeforeReveal,
} from './theme';

export type FeedCardProps = {
  card: StudyCard;
  palette: FeedPalette;
  revealed: boolean;
  reducedMotion: boolean;
  canUndo: boolean;
  blockedHint?: string | null;
  isPreview?: boolean;
  translateX?: SharedValue<number>;
  translateY?: SharedValue<number>;
};

export function FeedCard({
  card,
  palette,
  revealed,
  reducedMotion,
  canUndo,
  blockedHint,
  isPreview = false,
  translateX,
  translateY,
}: FeedCardProps) {
  const isNew = card.reviews === 0;
  const statusLabel = isNew
    ? 'New'
    : card.mistakes > 0
      ? `Missed ×${card.mistakes}`
      : `Reviewed ${card.reviews}×`;

  const goodStampStyle = useAnimatedStyle(() => {
    if (!translateX || !translateY || isPreview) return { opacity: 0 };
    const isHorizontal =
      Math.abs(translateX.value) >= Math.abs(translateY.value) * 1.3;
    const opacity =
      isHorizontal && translateX.value > 18
        ? interpolate(translateX.value, [18, 92], [0, 1], 'clamp')
        : 0;
    return { opacity };
  });

  const againStampStyle = useAnimatedStyle(() => {
    if (!translateX || !translateY || isPreview) return { opacity: 0 };
    const isHorizontal =
      Math.abs(translateX.value) >= Math.abs(translateY.value) * 1.3;
    const opacity =
      isHorizontal && translateX.value < -18
        ? interpolate(translateX.value, [-18, -92], [0, 1], 'clamp')
        : 0;
    return { opacity };
  });

  const skipStampStyle = useAnimatedStyle(() => {
    if (!translateX || !translateY || isPreview) return { opacity: 0 };
    const isVertical =
      Math.abs(translateY.value) >= Math.abs(translateX.value) * 1.15;
    const opacity =
      isVertical && translateY.value < -18
        ? interpolate(translateY.value, [-18, -80], [0, 1], 'clamp')
        : 0;
    return { opacity };
  });

  const undoStampStyle = useAnimatedStyle(() => {
    if (!translateX || !translateY || isPreview) return { opacity: 0 };
    const isVertical =
      Math.abs(translateY.value) >= Math.abs(translateX.value) * 1.15;
    const opacity =
      isVertical && translateY.value > 18
        ? interpolate(translateY.value, [18, 80], [0, 1], 'clamp')
        : 0;
    return { opacity };
  });

  return (
    <View
      testID={isPreview ? 'feed-next-card' : 'feed-active-card'}
      accessible={!isPreview}
      accessibilityElementsHidden={isPreview}
      importantForAccessibility={isPreview ? 'no-hide-descendants' : 'yes'}
      accessibilityLabel={
        isPreview
          ? undefined
          : revealed
            ? `Question: ${card.question}. Answer: ${card.answer}`
            : `Question: ${card.question}. Tap to reveal answer. Long press for source.`
      }
      style={[
        styles.card,
        {
          backgroundColor: palette.surface,
          borderColor: palette.border,
          shadowColor: palette.shadow,
        },
        palette.dark ? styles.cardShadowDark : styles.cardShadowLight,
      ]}
    >
      {/* Top card metadata row */}
      <View style={styles.metaRow}>
        <View style={styles.metaLeft}>
          <View
            style={[
              styles.subjectPill,
              {
                backgroundColor: palette.accentSoft,
                borderColor: palette.accentBorder,
              },
            ]}
          >
            <Text
              style={[styles.subjectText, { color: palette.accent }]}
              numberOfLines={1}
            >
              {card.subject || 'General'}
            </Text>
          </View>

          <View
            style={[
              styles.statusPill,
              {
                backgroundColor: palette.surfaceSubtle,
              },
            ]}
          >
            <Text
              style={[styles.statusText, { color: palette.textSecondary }]}
              numberOfLines={1}
            >
              {statusLabel}
            </Text>
          </View>
        </View>

        <View style={styles.metaRight}>
          {card.location ? (
            <Text
              style={[styles.locationText, { color: palette.textMuted }]}
              numberOfLines={1}
            >
              {card.location}
            </Text>
          ) : null}
          {card.bookmarked ? (
            <Ionicons
              name="bookmark"
              size={14}
              color={palette.bookmark}
            />
          ) : null}
        </View>
      </View>

      {/* Main question area */}
      <View style={styles.body}>
        <View style={styles.promptBlock}>
          <Text style={[styles.sectionLabel, { color: palette.textMuted }]}>
            PROMPT
          </Text>
          <Text style={[styles.question, { color: palette.text }]}>
            {card.question}
          </Text>
        </View>

        {isValidDataImageUri(card.image) ? (
          shouldHideImageBeforeReveal(card.location, card.mask) &&
          !revealed ? (
            <View
              testID={isPreview ? undefined : 'feed-hidden-pdf-page'}
              style={[
                styles.hiddenPageBox,
                {
                  backgroundColor: palette.surfaceSubtle,
                  borderColor: palette.border,
                },
              ]}
              accessible={!isPreview}
              accessibilityLabel={
                card.location
                  ? `Source page hidden until reveal (${card.location})`
                  : 'Source page hidden until reveal'
              }
            >
              <Ionicons
                name="document-text-outline"
                size={22}
                color={palette.accent}
              />
              <View style={styles.hiddenPageText}>
                <Text
                  style={[styles.hiddenPageTitle, { color: palette.text }]}
                >
                  {card.location || 'Source page'} hidden until reveal
                </Text>
                <Text
                  style={[
                    styles.hiddenPageSubtitle,
                    { color: palette.textMuted },
                  ]}
                >
                  Tap to reveal answer or open Source
                </Text>
              </View>
            </View>
          ) : (
            <OcclusionImage
              uri={card.image}
              mask={card.mask}
              revealed={revealed}
              reducedMotion={reducedMotion}
              palette={palette}
              compact={revealed}
            />
          )
        ) : null}

        {/* Reveal or Answer area */}
        <View
          style={[
            styles.divider,
            { backgroundColor: palette.border },
          ]}
        />

        {revealed && !isPreview ? (
          <Animated.View
            testID="feed-answer-section"
            entering={reducedMotion ? undefined : FadeIn.duration(180)}
            style={styles.answerBlock}
          >
            <Text style={[styles.sectionLabel, { color: palette.accent }]}>
              ANSWER
            </Text>
            <Text style={[styles.answer, { color: palette.text }]}>
              {card.answer}
            </Text>
            {card.explanation ? (
              <View
                style={[
                  styles.explanationBox,
                  {
                    backgroundColor: palette.surfaceSubtle,
                    borderColor: palette.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.explanationText,
                    { color: palette.textSecondary },
                  ]}
                >
                  {card.explanation}
                </Text>
              </View>
            ) : null}
          </Animated.View>
        ) : (
          <View
            testID={isPreview ? undefined : 'feed-reveal-prompt'}
            style={[
              styles.revealPrompt,
              {
                backgroundColor: palette.surfaceSubtle,
                borderColor: palette.border,
              },
            ]}
          >
            <Ionicons
              name="eye-outline"
              size={19}
              color={palette.accent}
            />
            <Text
              style={[
                styles.revealPromptText,
                { color: palette.textSecondary },
              ]}
            >
              Tap card to reveal answer
            </Text>
          </View>
        )}
      </View>

      {/* Bottom quiet footer */}
      <View style={styles.footerRow}>
        {blockedHint && !isPreview ? (
          <View
            testID="feed-blocked-hint"
            style={[
              styles.hintBanner,
              {
                backgroundColor: palette.bookmarkSoft,
                borderColor: palette.bookmark,
              },
            ]}
            accessibilityLiveRegion="polite"
          >
            <Ionicons
              name="information-circle-outline"
              size={14}
              color={palette.bookmark}
            />
            <Text style={[styles.hintBannerText, { color: palette.bookmark }]}>
              {blockedHint}
            </Text>
          </View>
        ) : (
          <View style={styles.sourceHintRow}>
            <Ionicons
              name="document-text-outline"
              size={13}
              color={palette.textMuted}
            />
            <Text
              style={[styles.sourceHintText, { color: palette.textMuted }]}
              numberOfLines={1}
            >
              {card.source
                ? `Hold for source · ${card.source}`
                : 'Hold card for source'}
            </Text>
          </View>
        )}
      </View>

      {/* Gesture direction stamps (driven on UI thread) */}
      {!isPreview ? (
        <>
          <Animated.View
            pointerEvents="none"
            style={[
              styles.stamp,
              styles.stampRight,
              {
                backgroundColor: revealed
                  ? palette.accentSoft
                  : palette.bookmarkSoft,
                borderColor: revealed ? palette.accent : palette.bookmark,
              },
              goodStampStyle,
            ]}
          >
            <Ionicons
              name={revealed ? 'checkmark-circle' : 'eye-outline'}
              size={16}
              color={revealed ? palette.accent : palette.bookmark}
            />
            <Text
              style={[
                styles.stampText,
                { color: revealed ? palette.accent : palette.bookmark },
              ]}
            >
              {revealed ? 'GOOD' : 'REVEAL FIRST'}
            </Text>
          </Animated.View>

          <Animated.View
            pointerEvents="none"
            style={[
              styles.stamp,
              styles.stampLeft,
              {
                backgroundColor: revealed
                  ? palette.againSoft
                  : palette.bookmarkSoft,
                borderColor: revealed ? palette.again : palette.bookmark,
              },
              againStampStyle,
            ]}
          >
            <Ionicons
              name={revealed ? 'refresh-circle' : 'eye-outline'}
              size={16}
              color={revealed ? palette.again : palette.bookmark}
            />
            <Text
              style={[
                styles.stampText,
                { color: revealed ? palette.again : palette.bookmark },
              ]}
            >
              {revealed ? 'AGAIN' : 'REVEAL FIRST'}
            </Text>
          </Animated.View>

          <View pointerEvents="none" style={styles.stampCenterTop}>
            <Animated.View
              style={[
                styles.stamp,
                {
                  backgroundColor: palette.skipSoft,
                  borderColor: palette.skip,
                },
                skipStampStyle,
              ]}
            >
              <Ionicons
                name="arrow-up-circle"
                size={16}
                color={palette.skip}
              />
              <Text style={[styles.stampText, { color: palette.skip }]}>
                SKIP
              </Text>
            </Animated.View>
          </View>

          <View pointerEvents="none" style={styles.stampCenterBottom}>
            <Animated.View
              style={[
                styles.stamp,
                {
                  backgroundColor: palette.undoSoft,
                  borderColor: canUndo ? palette.undo : palette.borderStrong,
                },
                undoStampStyle,
              ]}
            >
              <Ionicons
                name="arrow-undo-circle"
                size={16}
                color={canUndo ? palette.undo : palette.textMuted}
              />
              <Text
                style={[
                  styles.stampText,
                  { color: canUndo ? palette.undo : palette.textMuted },
                ]}
              >
                {canUndo ? 'UNDO' : 'NO UNDO'}
              </Text>
            </Animated.View>
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flex: 1,
    borderRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 22,
    paddingTop: 18,
    paddingBottom: 16,
    justifyContent: 'space-between',
    overflow: 'hidden',
  },
  cardShadowLight: {
    shadowOpacity: 0.08,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
    elevation: 4,
  },
  cardShadowDark: {
    shadowOpacity: 0.34,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 10 },
    elevation: 6,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginBottom: 14,
  },
  metaLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  metaRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  subjectPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 160,
  },
  subjectText: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.1,
  },
  statusPill: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
  },
  statusText: {
    fontSize: 11,
    fontWeight: '600',
  },
  locationText: {
    fontSize: 12,
    fontWeight: '500',
    maxWidth: 88,
  },
  body: {
    flex: 1,
    justifyContent: 'center',
    gap: 16,
  },
  promptBlock: {
    gap: 8,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.15,
  },
  question: {
    fontSize: 23,
    lineHeight: 31,
    fontWeight: '600',
    letterSpacing: -0.35,
  },
  hiddenPageBox: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: 'dashed',
    paddingVertical: 20,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  hiddenPageText: {
    flex: 1,
    gap: 2,
  },
  hiddenPageTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  hiddenPageSubtitle: {
    fontSize: 12,
    fontWeight: '500',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
  },
  answerBlock: {
    gap: 8,
  },
  answer: {
    fontSize: 19,
    lineHeight: 27,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  explanationBox: {
    marginTop: 4,
    paddingHorizontal: 13,
    paddingVertical: 11,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  explanationText: {
    fontSize: 14,
    lineHeight: 20,
  },
  revealPrompt: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: 'dashed',
    paddingVertical: 18,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  revealPromptText: {
    fontSize: 15,
    fontWeight: '600',
  },
  footerRow: {
    marginTop: 14,
    minHeight: 26,
    justifyContent: 'center',
  },
  sourceHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  sourceHintText: {
    fontSize: 12,
    fontWeight: '500',
  },
  hintBanner: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  hintBannerText: {
    fontSize: 12,
    fontWeight: '600',
  },
  stamp: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1.5,
  },
  stampRight: {
    top: 22,
    left: 20,
  },
  stampLeft: {
    top: 22,
    right: 20,
  },
  stampCenterTop: {
    position: 'absolute',
    bottom: 24,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  stampCenterBottom: {
    position: 'absolute',
    top: 22,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  stampText: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.7,
  },
});
