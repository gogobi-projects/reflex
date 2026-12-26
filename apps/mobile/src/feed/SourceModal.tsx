import React from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { StudyCard } from '../types';
import {
  formatConfidence,
  type FeedPalette,
  isValidDataImageUri,
} from './theme';
import { OcclusionImage } from './OcclusionImage';

export type SourceModalProps = {
  visible: boolean;
  card: StudyCard | null;
  palette: FeedPalette;
  reducedMotion: boolean;
  onClose: () => void;
  onBookmark: (id: string) => void;
};

export function SourceModal({
  visible,
  card,
  palette,
  reducedMotion,
  onClose,
  onBookmark,
}: SourceModalProps) {
  if (!card) return null;

  const accuracy =
    card.reviews > 0
      ? `${Math.round(((card.reviews - card.mistakes) / card.reviews) * 100)}%`
      : 'New';

  return (
    <Modal
      visible={visible}
      transparent
      animationType={reducedMotion ? 'none' : 'fade'}
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.root}>
        <Pressable
          testID="source-modal-backdrop"
          style={[styles.backdrop, { backgroundColor: palette.backdrop }]}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close source modal"
        />

        <View
          testID="source-modal-sheet"
          style={[
            styles.sheet,
            {
              backgroundColor: palette.surfaceElevated,
              borderColor: palette.border,
            },
          ]}
          accessibilityViewIsModal
        >
          <View style={styles.grabberRow}>
            <View
              style={[
                styles.grabber,
                { backgroundColor: palette.borderStrong },
              ]}
            />
          </View>

          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={[styles.eyebrow, { color: palette.accent }]}>
                SOURCE & EVIDENCE
              </Text>
              <Text
                style={[styles.title, { color: palette.text }]}
                numberOfLines={2}
              >
                {card.source || 'Untitled source'}
              </Text>
            </View>

            <Pressable
              testID="source-modal-close"
              onPress={onClose}
              style={[
                styles.closeButton,
                { backgroundColor: palette.surfaceSubtle },
              ]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Close source"
            >
              <Ionicons name="close" size={20} color={palette.text} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.pillRow}>
              <View
                style={[
                  styles.pill,
                  {
                    backgroundColor: palette.accentSoft,
                    borderColor: palette.accentBorder,
                  },
                ]}
              >
                <Text style={[styles.pillText, { color: palette.accent }]}>
                  {card.subject || 'General'}
                </Text>
              </View>

              {card.location ? (
                <View
                  style={[
                    styles.pill,
                    {
                      backgroundColor: palette.surfaceSubtle,
                      borderColor: palette.border,
                    },
                  ]}
                >
                  <Ionicons
                    name="location-outline"
                    size={13}
                    color={palette.textSecondary}
                  />
                  <Text
                    style={[
                      styles.pillText,
                      { color: palette.textSecondary },
                    ]}
                  >
                    {card.location}
                  </Text>
                </View>
              ) : null}
            </View>

            {isValidDataImageUri(card.image) ? (
              <View style={styles.section} testID="source-modal-image">
                <Text
                  style={[styles.sectionLabel, { color: palette.textMuted }]}
                >
                  SOURCE SNAPSHOT
                </Text>
                <OcclusionImage
                  uri={card.image}
                  mask={card.mask}
                  revealed
                  reducedMotion={reducedMotion}
                  palette={palette}
                  compact
                />
              </View>
            ) : null}

            <View style={styles.section}>
              <Text style={[styles.sectionLabel, { color: palette.textMuted }]}>
                VERBATIM EXCERPT
              </Text>
              <View
                style={[
                  styles.excerptBox,
                  {
                    backgroundColor: palette.surfaceSubtle,
                    borderLeftColor: palette.accent,
                  },
                ]}
              >
                <Text style={[styles.excerptText, { color: palette.text }]}>
                  {card.excerpt || 'No excerpt recorded for this card.'}
                </Text>
              </View>
            </View>

            {card.explanation ? (
              <View style={styles.section}>
                <Text
                  style={[styles.sectionLabel, { color: palette.textMuted }]}
                >
                  EXPLANATION
                </Text>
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

            <View
              style={[
                styles.metaGrid,
                {
                  backgroundColor: palette.surfaceSubtle,
                  borderColor: palette.border,
                },
              ]}
            >
              <View style={styles.metaCell}>
                <Text style={[styles.metaLabel, { color: palette.textMuted }]}>
                  Confidence
                </Text>
                <Text style={[styles.metaValue, { color: palette.text }]}>
                  {formatConfidence(card.confidence)}
                </Text>
              </View>

              <View
                style={[
                  styles.metaDivider,
                  { backgroundColor: palette.border },
                ]}
              />

              <View style={styles.metaCell}>
                <Text style={[styles.metaLabel, { color: palette.textMuted }]}>
                  Generator
                </Text>
                <Text
                  style={[styles.metaValue, { color: palette.text }]}
                  numberOfLines={1}
                >
                  {card.generator || '—'}
                </Text>
              </View>

              <View
                style={[
                  styles.metaDivider,
                  { backgroundColor: palette.border },
                ]}
              />

              <View style={styles.metaCell}>
                <Text style={[styles.metaLabel, { color: palette.textMuted }]}>
                  Reviews
                </Text>
                <Text style={[styles.metaValue, { color: palette.text }]}>
                  {card.reviews}
                </Text>
              </View>

              <View
                style={[
                  styles.metaDivider,
                  { backgroundColor: palette.border },
                ]}
              />

              <View style={styles.metaCell}>
                <Text style={[styles.metaLabel, { color: palette.textMuted }]}>
                  Accuracy
                </Text>
                <Text style={[styles.metaValue, { color: palette.text }]}>
                  {accuracy}
                </Text>
              </View>
            </View>
          </ScrollView>

          <View
            style={[
              styles.footer,
              { borderTopColor: palette.border },
            ]}
          >
            <Pressable
              testID="source-modal-bookmark"
              onPress={() => onBookmark(card.id)}
              style={[
                styles.secondaryAction,
                {
                  backgroundColor: card.bookmarked
                    ? palette.bookmarkSoft
                    : palette.surfaceSubtle,
                  borderColor: card.bookmarked
                    ? palette.bookmark
                    : palette.border,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={
                card.bookmarked ? 'Remove bookmark' : 'Bookmark card'
              }
              accessibilityState={{ selected: card.bookmarked }}
            >
              <Ionicons
                name={card.bookmarked ? 'bookmark' : 'bookmark-outline'}
                size={18}
                color={
                  card.bookmarked ? palette.bookmark : palette.textSecondary
                }
              />
              <Text
                style={[
                  styles.secondaryActionText,
                  {
                    color: card.bookmarked
                      ? palette.bookmark
                      : palette.text,
                  },
                ]}
              >
                {card.bookmarked ? 'Saved' : 'Save card'}
              </Text>
            </Pressable>

            <Pressable
              testID="source-modal-done"
              onPress={onClose}
              style={[
                styles.primaryAction,
                { backgroundColor: palette.accent },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Done viewing source"
            >
              <Text
                style={[
                  styles.primaryActionText,
                  { color: palette.onAccent },
                ]}
              >
                Done
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  sheet: {
    maxHeight: '82%',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderTopWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  grabberRow: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 4,
  },
  grabber: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
    paddingTop: 8,
    paddingBottom: 14,
    gap: 12,
  },
  headerText: {
    flex: 1,
    gap: 4,
  },
  eyebrow: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.1,
  },
  title: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  closeButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: {
    flexGrow: 0,
  },
  scrollContent: {
    paddingHorizontal: 22,
    paddingBottom: 20,
    gap: 18,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pillText: {
    fontSize: 12,
    fontWeight: '600',
  },
  section: {
    gap: 8,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
  },
  excerptBox: {
    borderLeftWidth: 3,
    borderTopRightRadius: 12,
    borderBottomRightRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  excerptText: {
    fontSize: 15,
    lineHeight: 23,
    fontWeight: '400',
  },
  explanationText: {
    fontSize: 15,
    lineHeight: 22,
  },
  metaGrid: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 13,
    paddingHorizontal: 8,
  },
  metaCell: {
    flex: 1,
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 4,
  },
  metaDivider: {
    width: StyleSheet.hairlineWidth,
    height: 28,
  },
  metaLabel: {
    fontSize: 11,
    fontWeight: '500',
  },
  metaValue: {
    fontSize: 14,
    fontWeight: '700',
  },
  footer: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 22,
    paddingTop: 14,
    paddingBottom: 24,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  secondaryAction: {
    flex: 1,
    minHeight: 48,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  secondaryActionText: {
    fontSize: 15,
    fontWeight: '600',
  },
  primaryAction: {
    flex: 1,
    minHeight: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryActionText: {
    fontSize: 15,
    fontWeight: '700',
  },
});
