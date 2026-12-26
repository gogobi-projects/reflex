import React, { useMemo, useState } from 'react';
import {
  Alert, FlatList, Image, KeyboardAvoidingView, Modal, Platform, Pressable,
  ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { Draft, Snapshot, StudyCard } from './types';

type Decision = 'approve' | 'reject' | 'archive' | 'restore';
type Props = {
  data: Snapshot;
  dark: boolean;
  onDecide: (id: string, decision: Decision, edit?: Draft) => void;
  onBookmark: (id: string) => void;
};
const views = ['Cards', 'Saved', 'Inbox', 'Archive'] as const;
type Section = typeof views[number];
const empty: Record<Section, string> = {
  Cards: 'Import a set to start your library.',
  Saved: 'Bookmark a card to keep it here.',
  Inbox: 'You’re caught up. Cards awaiting approval will appear here.',
  Archive: 'Archived cards can be restored here.',
};

export default function Library({ data, dark, onDecide, onBookmark }: Props) {
  const [section, setSection] = useState<Section>(data.pending.length ? 'Inbox' : 'Cards');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const c = dark
    ? { bg: '#111513', ink: '#F0F4EF', muted: '#B2BCB6', accent: '#90DEBC', panel: '#1D2420', line: '#303934', tint: '#243D32', red: '#FFACA3' }
    : { bg: '#F9F8F3', ink: '#18211C', muted: '#59665E', accent: '#196B52', panel: '#EFEEE8', line: '#DEDFD8', tint: '#DFEDE4', red: '#A6362F' };
  const ink = { color: c.ink };
  const muted = { color: c.muted };
  const accent = { color: c.accent };
  const inbox = section === 'Inbox';
  const archived = section === 'Archive';
  const collection = inbox ? data.pending : archived ? data.archived : data.cards;
  const cards = useMemo(() => {
    const phrase = query.trim().toLocaleLowerCase();
    return collection.filter(card =>
      (section !== 'Saved' || card.bookmarked) &&
      (!phrase || [card.question, card.answer, card.subject, card.source]
        .some(part => part.toLocaleLowerCase().includes(phrase)))
    );
  }, [collection, section, query]);
  const current = selected ? collection.find(card => card.id === selected) : undefined;
  const open = (card: StudyCard) => {
    setSelected(card.id);
    setQuestion(card.question);
    setAnswer(card.answer);
    setEditing(false);
  };
  const close = () => setSelected(undefined);
  const decide = (action: Decision, edit?: Draft) => {
    if (!current) return;
    onDecide(current.id, action, edit);
    close();
  };
  const save = () => {
    if (!current || !question.trim() || !answer.trim()) return;
    const { excerpt, location, generator, confidence, key, explanation, image, mask } = current;
    decide('approve', {
      question: question.trim(), answer: answer.trim(),
      excerpt, location, generator, confidence, key, explanation, image, mask,
    });
  };
  const button = (label: string, onPress: () => void, primary = false, destructive = false, disabled = false) => (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
      onPress={onPress} style={({ pressed }) => [s.action, {
        opacity: disabled ? 0.45 : pressed ? 0.72 : 1, backgroundColor: primary ? c.accent : c.panel,
      }]}>
      <Text style={[s.buttonText, { color: primary ? c.bg : destructive ? c.red : c.accent }]}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={[s.screen, { backgroundColor: c.bg }]}>
      <Text accessibilityRole="header" style={[s.title, ink]}>Library</Text>
      <View style={[s.search, { backgroundColor: c.panel }]}>
        <Ionicons name="search-outline" size={20} color={c.muted} />
        <TextInput style={[s.searchInput, ink]} placeholderTextColor={c.muted} placeholder="Search cards or sources"
          accessibilityLabel="Search cards or sources" value={query} onChangeText={setQuery}
          autoCorrect={false} autoCapitalize="none" returnKeyType="search" />
        {!!query && <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => setQuery('')} style={s.icon}>
          <Ionicons name="close-circle" size={20} color={c.muted} />
        </Pressable>}
      </View>
      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
          contentContainerStyle={s.filters}>
          {views.map(view => (
            <Pressable accessibilityRole="tab" key={view} accessibilityState={{ selected: section === view }}
              style={[s.filter, { backgroundColor: section === view ? c.tint : 'transparent' }]}
              onPress={() => setSection(view)}>
              <Text style={[s.filterText, section === view ? accent : muted]}>
                {view}{view === 'Inbox' && data.pending.length ? ' · ' + data.pending.length : ''}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      <FlatList key={section} data={cards} keyExtractor={item => item.id} keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled" contentContainerStyle={s.list}
        ListHeaderComponent={<Text style={[s.count, muted]}>{cards.length} {cards.length === 1 ? 'card' : 'cards'}</Text>}
        ListEmptyComponent={<Text style={[s.empty, muted]}>{query.trim() ? 'No matches. Try a different search.' : empty[section]}</Text>}
        renderItem={({ item }) => (
          <View style={[s.row, { borderColor: c.line }]}>
            <Pressable accessibilityRole="button" onPress={() => open(item)}
              style={({ pressed }) => [s.rowBody, { opacity: pressed ? 0.6 : 1 }]}>
              <Text numberOfLines={1} style={[s.kicker, accent]}>{item.subject}  ·  {item.source}</Text>
              <Text numberOfLines={2} style={[s.prompt, ink]}>{item.question}</Text>
              <Text numberOfLines={1} style={[s.preview, muted]}>{item.answer}</Text>
            </Pressable>
            {inbox || archived
              ? <Ionicons name="chevron-forward" size={19} color={c.muted} />
              : <Pressable accessibilityRole="button" accessibilityLabel={(item.bookmarked ? 'Unsave ' : 'Save ') + item.question}
                  accessibilityState={{ selected: item.bookmarked }} style={s.icon} onPress={() => onBookmark(item.id)}>
                  <Ionicons name={item.bookmarked ? 'bookmark' : 'bookmark-outline'} size={21}
                    color={item.bookmarked ? c.accent : c.muted} />
                </Pressable>}
          </View>
        )} />
      <Modal visible={!!current} presentationStyle="pageSheet" animationType="slide" onRequestClose={close}>
        {current && <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={[s.screen, { backgroundColor: c.bg }]}>
          <View style={[s.bar, { borderColor: c.line }]}>
            <Pressable accessibilityRole="button" onPress={close} style={s.navButton}>
              <Text style={[s.buttonText, accent]}>{editing ? 'Cancel' : 'Close'}</Text>
            </Pressable>
            {!archived && !editing && <Pressable accessibilityRole="button" onPress={() => setEditing(true)} style={s.navButton}>
              <Text style={[s.buttonText, accent]}>Edit</Text>
            </Pressable>}
          </View>
          <ScrollView contentContainerStyle={s.sheet} keyboardShouldPersistTaps="handled">
            <Text style={[s.kicker, accent]}>{current.subject}</Text>
            {editing ? <>
              <Text style={[s.label, muted]}>Question</Text>
              <TextInput multiline accessibilityLabel="Question" value={question} onChangeText={setQuestion}
                style={[s.input, ink, { backgroundColor: c.panel }]} />
              <Text style={[s.label, muted]}>Answer</Text>
              <TextInput multiline accessibilityLabel="Answer" value={answer} onChangeText={setAnswer}
                style={[s.input, ink, { backgroundColor: c.panel }]} />
              {button(inbox ? 'Save and approve' : 'Save changes', save, true, false, !question.trim() || !answer.trim())}
            </> : <>
              <Text selectable style={[s.question, ink]}>{current.question}</Text>
              <Text selectable style={[s.answer, ink]}>{current.answer}</Text>
              {!!current.explanation && <Text selectable style={[s.body, muted]}>{current.explanation}</Text>}
              {!inbox && !archived && <Text style={[s.body, muted]}>
                {current.reviews ? current.reviews + ' reviews · ' + current.mistakes + ' forgotten' : 'New card'}
              </Text>}
              {inbox && button('Approve', () => decide('approve'), true)}
              {inbox && button('Reject suggestion', () => Alert.alert('Reject this suggestion?',
                'This version will stay out of your inbox on future imports.', [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Reject', style: 'destructive', onPress: () => decide('reject') },
                ]), false, true)}
              {archived && button('Restore to library', () => decide('restore'), true)}
            </>}
            <View style={[s.source, { borderColor: c.line }]}>
              <Text accessibilityRole="header" style={[s.label, accent]}>Source</Text>
              <Text selectable style={[s.prompt, ink]}>{current.source}</Text>
              <Text selectable style={[s.body, muted]}>{current.location}</Text>
              {!!current.image && /^(?:data:image\/(?:png|jpe?g|webp);base64,|file:\/\/\/)/i.test(current.image) &&
                <Image accessibilityLabel="Original source" source={{ uri: current.image }}
                resizeMode="contain" style={s.image} />}
              <Text selectable style={[s.excerpt, ink]}>{current.excerpt}</Text>
              <Text style={[s.preview, muted]}>{current.generator} · {Math.round(current.confidence * 100)}% generation confidence</Text>
            </View>
            {!editing && !inbox && !archived && button('Archive card', () => decide('archive'))}
          </ScrollView>
        </KeyboardAvoidingView>}
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1 },
  title: { fontSize: 34, fontWeight: '700', letterSpacing: -1, marginHorizontal: 22, marginTop: 16, marginBottom: 18 },
  search: { marginHorizontal: 20, paddingLeft: 14, flexDirection: 'row', alignItems: 'center', borderRadius: 14, gap: 8 },
  searchInput: { fontSize: 16, flex: 1, minHeight: 46, paddingVertical: 10 },
  icon: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  filters: { paddingHorizontal: 16, paddingVertical: 12, gap: 2 },
  filter: { paddingHorizontal: 13, minHeight: 44, justifyContent: 'center', borderRadius: 22 },
  filterText: { fontSize: 15, fontWeight: '600' },
  list: { paddingHorizontal: 22, paddingBottom: 32 },
  row: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, gap: 8 },
  rowBody: { paddingVertical: 18, flex: 1, gap: 5 },
  count: { fontSize: 14, paddingTop: 5 },
  empty: { alignSelf: 'center', textAlign: 'center', maxWidth: 280, marginTop: 56, fontSize: 17, lineHeight: 25 },
  kicker: { fontSize: 14, fontWeight: '600' },
  prompt: { fontSize: 18, fontWeight: '600', lineHeight: 24 },
  preview: { fontSize: 15, lineHeight: 21 },
  bar: { flexDirection: 'row', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 22, paddingVertical: 6 },
  navButton: { minHeight: 44, justifyContent: 'center' },
  sheet: { paddingHorizontal: 22, paddingTop: 26, paddingBottom: 60, gap: 12 },
  question: { fontSize: 27, lineHeight: 34, fontWeight: '600', letterSpacing: -0.5 },
  answer: { fontSize: 21, lineHeight: 29, marginBottom: 8 },
  label: { fontSize: 16, fontWeight: '600' },
  input: { borderRadius: 12, minHeight: 100, padding: 14, fontSize: 18, textAlignVertical: 'top' },
  action: { minHeight: 50, padding: 12, alignItems: 'center', justifyContent: 'center', borderRadius: 14 },
  buttonText: { fontWeight: '600', fontSize: 17 },
  body: { fontSize: 16, lineHeight: 23 },
  source: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 22, marginTop: 10, gap: 6 },
  excerpt: { fontSize: 17, lineHeight: 25, marginVertical: 8 },
  image: { width: '100%', height: 240 },
});
