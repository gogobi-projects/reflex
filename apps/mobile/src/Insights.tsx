import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Review, Snapshot } from './types';

type Totals = { count: number; correct: number; ms: number };
const zero = (): Totals => ({ count: 0, correct: 0, ms: 0 });
function add(t: Totals, event: Review) {
  t.count++;
  if (event.good) t.correct++;
  t.ms += event.ms;
}
function accuracy(t: Totals) {
  return t.count ? Math.round(100 * t.correct / t.count) + '%' : '—';
}
function duration(ms: number) {
  if (!ms) return '0m';
  if (ms < 60_000) return Math.max(1, Math.floor(ms / 1000)) + 's';
  const minutes = Math.floor(ms / 60_000);
  return minutes < 60 ? minutes + 'm' : Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm';
}
function dayAt(today: number, offset: number) {
  const date = new Date(today);
  date.setDate(date.getDate() + offset);
  return date;
}
function summarize(data: Snapshot, today: number) {
  const todayStats = zero();
  const week = zero();
  const previous = zero();
  const all = zero();
  const subjects = new Map<string, Totals>();
  const sources = new Map<string, Totals>();
  const weekStart = dayAt(today, -6).getTime();
  const lastWeekStart = dayAt(today, -13).getTime();
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = dayAt(today, i - 6);
    return { date, end: dayAt(today, i - 5).getTime(), ...zero() };
  });
  const forecast = Array.from({ length: 7 }, (_, i) => ({
    date: dayAt(today, i), end: dayAt(today, i + 1).getTime(), count: 0,
  }));
  const reviewed = new Set<string>();
  for (const r of data.reviews) {
    add(all, r);
    if (r.at < lastWeekStart || r.at >= days[6].end) continue;
    if (r.at < weekStart) {
      add(previous, r);
      continue;
    }
    if (r.at >= today) add(todayStats, r);
    add(week, r);
    reviewed.add(r.cardId);
    const bucket = days.find(d => r.at < d.end);
    if (bucket) add(bucket, r);
    for (const [map, name] of [[subjects, r.subject], [sources, r.source]] as const) {
      const totals = map.get(name) ?? zero();
      add(totals, r);
      map.set(name, totals);
    }
  }
  for (const card of data.cards) {
    if (!card.reviews) continue;
    const bucket = forecast.find(d => card.due < d.end);
    if (bucket) bucket.count++;
  }
  const topics = [...subjects].sort((a, b) => (b[1].count - b[1].correct) - (a[1].count - a[1].correct));
  const files = [...sources].sort((a, b) => b[1].count - a[1].count);
  return { days, forecast, reviewed: reviewed.size, week, previous, todayStats, all, topics, files };
}

export default function Insights({ data, dark }: { data: Snapshot; dark: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const today = new Date().setHours(0, 0, 0, 0);
  const stats = useMemo(() => summarize(data, today), [data, today]);
  const c = dark
    ? { bg: '#111513', ink: '#F0F4EF', muted: '#B2BCB6', accent: '#90DEBC', panel: '#1D2420', line: '#303934', soft: '#527E6C' }
    : { bg: '#F9F8F3', ink: '#18211C', muted: '#59665E', accent: '#196B52', panel: '#EFEEE8', line: '#DEDFD8', soft: '#6A9783' };
  const ink = { color: c.ink };
  const muted = { color: c.muted };
  const accent = { color: c.accent };
  const exam = data.prefs.examDate ? new Date(data.prefs.examDate + 'T00:00:00') : undefined;
  const heading = (label: string) => <Text accessibilityRole="header" style={[s.heading, ink]}>{label}</Text>;
  const metric = (label: string, value: string | number) => (
    <View style={s.metric} accessible>
      <Text style={[s.value, ink]}>{value}</Text>
      <Text style={[s.caption, muted]}>{label}</Text>
    </View>
  );
  const chart = (entries: { date: Date; count: number }[], forecast: boolean) => {
    const max = Math.max(1, ...entries.map(d => d.count));
    return <View style={s.chart}>
      {entries.map(day => {
        const isToday = day.date.getTime() === today;
        return (
          <View style={s.column} key={day.date.getTime()} accessible accessibilityLabel={
            day.date.toLocaleDateString() + ', ' + day.count + (forecast ? ' scheduled' : ' reviews')}>
            <Text style={[s.number, isToday ? accent : muted]}>{day.count}</Text>
            <View style={[s.bar, {
              height: day.count ? Math.max(4, Math.round(day.count / max * 76)) : 2,
              backgroundColor: !day.count ? c.line : isToday ? c.accent : c.soft,
            }]} />
            <Text style={[s.day, isToday ? accent : muted]}>
              {isToday ? 'Today' : day.date.toLocaleDateString(undefined, { weekday: 'short' })}
            </Text>
          </View>
        );
      })}
    </View>;
  };
  const row = ([name, totals]: [string, Totals], topic = false) => (
    <View key={name} style={[s.row, { borderColor: c.line }]} accessible>
      <View style={s.name}>
        <Text selectable style={[s.body, ink]}>{name}</Text>
        <Text style={[s.caption, muted]}>{totals.count} {totals.count === 1 ? 'review' : 'reviews'}
          {topic ? ' · ' + (totals.count - totals.correct) + ' forgotten' : ''}</Text>
      </View>
      <Text style={[s.rate, accent]}>{accuracy(totals)}</Text>
    </View>
  );
  return (
    <ScrollView style={{ backgroundColor: c.bg }} contentContainerStyle={s.page}>
      <Text accessibilityRole="header" style={[s.title, ink]}>Insights</Text>
      <View style={[s.panel, { backgroundColor: c.panel }]}>
        <Text style={[s.eyebrow, accent]}>Today</Text>
        <View style={s.metrics}>
          {metric('Reviews', stats.todayStats.count)}
          {metric('Recall', accuracy(stats.todayStats))}
          {metric('Study time', duration(stats.todayStats.ms))}
        </View>
      </View>
      {!stats.all.count && <Text style={[s.note, muted]}>Your first graded answer starts your review history. Skips don’t count.</Text>}
      {exam && exam.getTime() >= today && !!data.prefs.examSubject && <>
        {heading('Upcoming exam')}
        <Text style={[s.body, ink]}>{data.prefs.examSubject} · {exam.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}</Text>
      </>}
      {heading('Last 7 days')}
      <Text style={[s.caption, muted]}>{stats.week.count} reviews · {stats.reviewed} distinct cards · {duration(stats.week.ms)} studied</Text>
      {chart(stats.days, false)}
      {heading('Recall by week')}
      <View style={s.metrics}>
        {metric('Last 7 days', accuracy(stats.week))}
        {metric('Prior 7 days', accuracy(stats.previous))}
        {metric('All time', accuracy(stats.all))}
      </View>
      <Text style={[s.note, muted]}>Recall is the share of graded answers marked Remembered. A dash means there were no reviews.</Text>
      {!!stats.topics.length && <>
        {heading('Topics')}
        <Text style={[s.caption, muted]}>Last 7 days, most forgotten answers first</Text>
        {stats.topics.map(entry => row(entry, true))}
        {heading('Recall by source')}
        <Text style={[s.caption, muted]}>Last 7 days</Text>
        {stats.files.slice(0, expanded ? undefined : 5).map(entry => row(entry))}
        {stats.files.length > 5 && <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)} style={s.more}>
          <Text style={[s.body, accent]}>{expanded ? 'Show fewer' : 'Show all ' + stats.files.length + ' sources'}</Text>
        </Pressable>}
      </>}
      {heading('Scheduled reviews')}
      <Text style={[s.caption, muted]}>Next 7 days · {stats.forecast.reduce((sum, day) => sum + day.count, 0)} cards</Text>
      {chart(stats.forecast, true)}
      <Text style={[s.note, muted]}>Today includes overdue cards. Each reviewed card appears once at its next due date. New cards and future repeats are excluded.</Text>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { paddingHorizontal: 22, paddingTop: 16, paddingBottom: 44 },
  title: { fontSize: 34, fontWeight: '700', letterSpacing: -1, marginBottom: 20 },
  panel: { borderRadius: 20, padding: 18, gap: 12 },
  eyebrow: { fontSize: 16, fontWeight: '600' },
  heading: { fontSize: 22, fontWeight: '600', letterSpacing: -0.4, marginTop: 30, marginBottom: 8 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metric: { flex: 1, minWidth: 76, gap: 4 },
  value: { fontSize: 26, letterSpacing: -0.5, fontWeight: '600', fontVariant: ['tabular-nums'] },
  caption: { fontSize: 14, lineHeight: 20 },
  chart: { flexDirection: 'row', alignItems: 'flex-end', marginTop: 18, gap: 3 },
  column: { flex: 1, alignItems: 'center', gap: 7 },
  bar: { width: '58%', borderRadius: 6 },
  day: { fontSize: 12, fontWeight: '500', textAlign: 'center' },
  number: { fontSize: 13, fontWeight: '600', textAlign: 'center', fontVariant: ['tabular-nums'] },
  body: { fontSize: 17, fontWeight: '500', lineHeight: 23 },
  note: { fontSize: 15, lineHeight: 22, marginTop: 14 },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 14 },
  name: { flex: 1, gap: 4 },
  rate: { fontSize: 18, fontWeight: '600', fontVariant: ['tabular-nums'] },
  more: { minHeight: 48, justifyContent: 'center' },
});
