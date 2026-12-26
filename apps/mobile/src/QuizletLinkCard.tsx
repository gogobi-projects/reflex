import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { ValidatedQuizletLink } from './quizletLink';

type Palette = {
  bg: string;
  surface: string;
  surfaceMuted: string;
  border: string;
  borderStrong: string;
  text: string;
  textMuted: string;
  textSubtle: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  danger: string;
  dangerSoft: string;
};

type Props = {
  palette: Palette;
  urlInput: string;
  onChangeUrl: (val: string) => void;
  linked: ValidatedQuizletLink | null;
  validationError: string | null;
  routeNotice: string | null;
  openError: string | null;
  openingBrowser: boolean;
  onOpenBrowser: () => void;
  onClearLink: () => void;
  effectiveSource: string;
  sourceEdited: boolean;
  hasJsonIdentity: boolean;
  pasteButtonAvailable: boolean;
};

export default function QuizletLinkCard({
  palette: c,
  urlInput,
  onChangeUrl,
  linked,
  validationError,
  routeNotice,
  openError,
  openingBrowser,
  onOpenBrowser,
  onClearLink,
  effectiveSource,
  sourceEdited,
  hasJsonIdentity,
  pasteButtonAvailable,
}: Props) {
  const showError = urlInput.trim().length > 0 && validationError;

  return (
    <View
      testID="quizlet-link-card"
      style={[styles.card, { backgroundColor: c.surface, borderColor: c.border }]}
    >
      <View style={styles.header}>
        <Text style={[styles.title, { color: c.text }]}>Quizlet import</Text>
        {(urlInput.length > 0 || linked !== null) && (
          <Pressable
            onPress={onClearLink}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Clear Quizlet link"
          >
            <Text style={[styles.clearText, { color: c.textMuted }]}>Clear link</Text>
          </Pressable>
        )}
      </View>

      {routeNotice && (
        <View
          style={[
            styles.noticeBox,
            { backgroundColor: c.accentSoft, borderColor: c.accent },
          ]}
        >
          <Ionicons name="link-outline" size={14} color={c.accent} />
          <Text style={[styles.noticeText, { color: c.accent }]}>{routeNotice}</Text>
        </View>
      )}

      <View style={styles.field}>
        <Text style={[styles.label, { color: c.textMuted }]}>Quizlet set URL</Text>
        <TextInput
          testID="quizlet-url-input"
          value={urlInput}
          onChangeText={onChangeUrl}
          placeholder="https://quizlet.com/123456789/set-name/"
          placeholderTextColor={c.textSubtle}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          accessibilityLabel="Quizlet set URL"
          style={[
            styles.input,
            {
              backgroundColor: c.bg,
              borderColor: showError ? c.danger : linked ? c.accent : c.border,
              color: c.text,
            },
          ]}
        />
      </View>

      {showError && (
        <View
          testID="quizlet-url-error"
          accessibilityRole="alert"
          style={[
            styles.errorBox,
            { backgroundColor: c.dangerSoft, borderColor: c.danger },
          ]}
        >
          <Ionicons name="alert-circle-outline" size={15} color={c.danger} />
          <Text style={[styles.errorText, { color: c.danger }]}>{validationError}</Text>
        </View>
      )}

      {openError && (
        <View
          testID="quizlet-open-error"
          accessibilityRole="alert"
          style={[
            styles.errorBox,
            { backgroundColor: c.dangerSoft, borderColor: c.danger },
          ]}
        >
          <Ionicons name="alert-circle-outline" size={15} color={c.danger} />
          <Text style={[styles.errorText, { color: c.danger }]}>{openError}</Text>
        </View>
      )}

      <Pressable
        testID="quizlet-open-browser-button"
        onPress={onOpenBrowser}
        disabled={!linked || openingBrowser}
        accessibilityRole="button"
        accessibilityLabel="Open in browser"
        accessibilityHint="Opens this set on the Quizlet website"
        style={({ pressed }) => [
          styles.openBtn,
          {
            backgroundColor: linked ? c.accent : c.surfaceMuted,
            opacity: pressed || openingBrowser ? 0.82 : 1,
          },
        ]}
      >
        {openingBrowser ? (
          <ActivityIndicator size="small" color={linked ? c.accentText : c.textSubtle} />
        ) : (
          <Ionicons
            name="open-outline"
            size={16}
            color={linked ? c.accentText : c.textSubtle}
          />
        )}
        <Text
          style={[
            styles.openBtnText,
            { color: linked ? c.accentText : c.textSubtle },
          ]}
        >
          Open in browser
        </Text>
      </Pressable>

      <Text style={[styles.guideText, { color: c.textMuted }]}>
        {pasteButtonAvailable
          ? 'On the Quizlet website, choose More → Export (Tab / New line) → Copy text. Return here and tap Paste. Export is only available for sets you created.'
          : 'On the Quizlet website, choose More → Export (Tab / New line) → Copy text. Return here and paste below. Export is only available for sets you created.'}
      </Text>

      {linked && hasJsonIdentity && !sourceEdited && (
        <Text style={[styles.metaNote, { color: c.textSubtle }]}>
          Batch JSON keeps “{effectiveSource}” unless you edit Stable source.
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    gap: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: {
    fontSize: 15,
    fontWeight: '700',
  },
  clearText: {
    fontSize: 12,
    fontWeight: '600',
    paddingVertical: 2,
  },
  noticeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  noticeText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
  },
  field: {
    gap: 5,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
    fontSize: 14,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '500',
    lineHeight: 16,
  },
  openBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 10,
    paddingVertical: 11,
  },
  openBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  guideText: {
    fontSize: 12,
    lineHeight: 17,
  },
  metaNote: {
    fontSize: 11,
    lineHeight: 15,
  },
});
