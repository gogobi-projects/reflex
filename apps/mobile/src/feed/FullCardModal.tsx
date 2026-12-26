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
import { OcclusionImage } from './OcclusionImage';
import {
  type FeedPalette,
  isValidDataImageUri,
  shouldHideImageBeforeReveal,
} from './theme';

export type FullCardModalProps = {
  visible: boolean;
  card: StudyCard | null;
  revealed: boolean;
  palette: FeedPalette;
  reducedMotion: boolean;
  onReveal: () => void;
  onClose: () => void;
};

export function FullCardModal({
  visible,
  card,
  revealed,
  palette,
  reducedMotion,
  onReveal,
  onClose,
}: FullCardModalProps) {
  if (!card) return null;

  const hasValidImage = isValidDataImageUri(card.image);
  const hidePdfBeforeReveal =
    hasValidImage &&
    !revealed &&
    shouldHideImageBeforeReveal(card.location, card.mask);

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
          testID="full-card-modal-backdrop"
          style={[styles.backdrop, { backgroundColor: palette.backdrop }]}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close full card reader"
        />

        <View
          testID="full-card-modal-sheet"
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
                FULL CARD
              </Text>
              <Text
                style={[styles.title, { color: palette.text }]}
                numberOfLines={2}
              >
                {card.subject || 'Study card'}
              </Text>
            </View>

            <Pressable
              testID="full-card-modal-close"
              onPress={onClose}
              style={[
                styles.closeButton,
                { backgroundColor: palette.surfaceSubtle },
              ]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Close full card"
            >
              <Ionicons name="close" size={20} color={palette.text} />
            </Pressable>
          </View>

          <ScrollView
            testID="full-card-modal-scroll"
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator
          >
            <View style={styles.section}>
              <Text style={[styles.sectionLabel, { color: palette.textMuted }]}>
                PROMPT
              </Text>
              <Text style={[styles.questionText, { color: palette.text }]}>
                {card.question}
              </Text>
            </View>

            {hasValidImage ? (
              hidePdfBeforeReveal ? (
                <View
                  testID="full-card-hidden-pdf-page"
                  style={[
                    styles.hiddenBox,
                    {
                      backgroundColor: palette.surfaceSubtle,
                      borderColor: palette.border,
                    },
                  ]}
                >
                  <Ionicons
                    name="document-text-outline"
                    size={20}
                    color={palette.accent}
                  />
                  <Text
                    style={[
                      styles.hiddenBoxText,
                      { color: palette.textSecondary },
                    ]}
                  >
                    {card.location || 'Source page'} hidden until reveal
                  </Text>
                </View>
              ) : (
                <OcclusionImage
                  uri={card.image as string}
                  mask={card.mask}
                  revealed={revealed}
                  reducedMotion={reducedMotion}
                  palette={palette}
                  compact
                />
              )
            ) : null}

            <View
              style={[styles.divider, { backgroundColor: palette.border }]}
            />

            {revealed ? (
              <View
                testID="full-card-modal-answer"
                style={styles.section}
              >
                <Text style={[styles.sectionLabel, { color: palette.accent }]}>
                  ANSWER
                </Text>
                <Text style={[styles.answerText, { color: palette.text }]}>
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
              </View>
            ) : (
              <View
                testID="full-card-modal-hidden-notice"
                style={[
                  styles.hiddenBox,
                  {
                    backgroundColor: palette.surfaceSubtle,
                    borderColor: palette.border,
                  },
                ]}
              >
                <Ionicons
                  name="eye-off-outline"
                  size={18}
                  color={palette.accent}
                />
                <Text
                  style={[
                    styles.hiddenBoxText,
                    { color: palette.textSecondary },
                  ]}
                >
                  Answer stays hidden until you reveal it.
                </Text>
              </View>
            )}
          </ScrollView>

          <View style={[styles.footer, { borderTopColor: palette.border }]}>
            {!revealed ? (
              <>
                <Pressable
                  testID="full-card-modal-done"
                  onPress={onClose}
                  style={[
                    styles.secondaryAction,
                    {
                      backgroundColor: palette.surfaceSubtle,
                      borderColor: palette.border,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Done reading full card"
                >
                  <Text
                    style={[
                      styles.secondaryActionText,
                      { color: palette.text },
                    ]}
                  >
                    Done
                  </Text>
                </Pressable>

                <Pressable
                  testID="full-card-modal-reveal"
                  onPress={onReveal}
                  style={[
                    styles.primaryAction,
                    { backgroundColor: palette.accent },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Reveal answer"
                >
                  <Ionicons
                    name="eye-outline"
                    size={18}
                    color={palette.onAccent}
                  />
                  <Text
                    style={[
                      styles.primaryActionText,
                      { color: palette.onAccent },
                    ]}
                  >
                    Reveal answer
                  </Text>
                </Pressable>
              </>
            ) : (
              <Pressable
                testID="full-card-modal-done"
                onPress={onClose}
                style={[
                  styles.primaryAction,
                  { backgroundColor: palette.accent },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Done reading, return to grade"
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
            )}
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
    maxHeight: '86%',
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
    gap: 16,
  },
  section: {
    gap: 8,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
  },
  questionText: {
    fontSize: 21,
    lineHeight: 30,
    fontWeight: '600',
    letterSpacing: -0.25,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
  },
  answerText: {
    fontSize: 19,
    lineHeight: 27,
    fontWeight: '600',
    letterSpacing: -0.15,
  },
  explanationBox: {
    marginTop: 4,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  explanationText: {
    fontSize: 15,
    lineHeight: 22,
  },
  hiddenBox: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: 'dashed',
    paddingVertical: 16,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  hiddenBoxText: {
    flex: 1,
    fontSize: 14,
    fontWeight: '500',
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
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryActionText: {
    fontSize: 15,
    fontWeight: '600',
  },
  primaryAction: {
    flex: 1,
    minHeight: 48,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  primaryActionText: {
    fontSize: 15,
    fontWeight: '700',
  },
});
