import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';
import { snapshot as engineSnapshot } from './engine';
import {
  archiveRemovedSources,
  getDefaultSyncDb,
  getServerState,
  listSavedServers,
  syncNow,
  validateSyncUrl,
  type RemovedSourceGroup,
  type SavedSyncServer,
  type SyncResult,
} from './sync';

export type PairingProps = { dark: boolean; onRefresh: () => void };

function formatTimestamp(ms: number | null): string {
  if (!ms) return 'Never synced';
  const d = new Date(ms);
  if (!Number.isFinite(d.valueOf())) return 'Never synced';
  return d.toLocaleString();
}

export default function Pairing({ dark, onRefresh }: PairingProps) {
  const [serverUrl, setServerUrl] = useState('');
  const [token, setToken] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<SyncResult | null>(null);
  const [removedGroups, setRemovedGroups] = useState<RemovedSourceGroup[]>([]);
  const [savedServers, setSavedServers] = useState<SavedSyncServer[]>([]);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const color = dark ? '#F5F6F2' : '#19261F';
  const accent = dark ? '#90DEBC' : '#196B52';
  const accentText = dark ? '#111513' : '#FFFFFF';
  const muted = dark ? '#AFB9B3' : '#56645A';
  const danger = dark ? '#F29A9A' : '#A62D2D';
  const surface = dark ? '#29372F' : '#FFFFFF';
  const panel = {
    backgroundColor: dark ? '#1D2521' : '#EFEEE8',
    padding: 17,
    borderRadius: 18,
    gap: 14,
  };
  const row = {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  } as const;
  const title = { color, fontWeight: '600', fontSize: 17 } as const;
  const label = { color: muted, fontSize: 14, lineHeight: 20 };

  function loadSavedServers() {
    try {
      const db = getDefaultSyncDb();
      setSavedServers(listSavedServers(db));
    } catch {
      // Defer storage errors until the user initiates sync.
    }
  }

  useEffect(() => {
    loadSavedServers();
    return () => {
      abortRef.current?.abort();
      setToken('');
    };
  }, []);

  const currentServerSummary = useMemo(() => {
    if (!serverUrl.trim()) return null;
    try {
      const key = validateSyncUrl(serverUrl);
      const db = getDefaultSyncDb();
      const state = getServerState(db, key);
      const snap = engineSnapshot();
      const unsent = snap.reviews.filter((r) => !state.acceptedIds.has(r.id)).length;
      return {
        serverKey: key,
        cursor: state.cursor,
        acceptedCount: state.acceptedIds.size,
        unsentCount: unsent,
        lastSyncAt: state.lastSyncAt,
      };
    } catch {
      return null;
    }
  }, [serverUrl, lastResult, savedServers]);

  async function handleSync() {
    if (syncing) return;
    setError(null);
    setStatusNote(null);

    const controller = new AbortController();
    abortRef.current = controller;
    setSyncing(true);
    try {
      const result = await syncNow({
        serverUrl,
        token,
        signal: controller.signal,
      });
      setLastResult(result);
      setRemovedGroups(result.removedGroups);
      loadSavedServers();
      onRefresh();
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Sync failed. Please try again.';
      setError(message);
      loadSavedServers();
      onRefresh();
    } finally {
      abortRef.current = null;
      setSyncing(false);
    }
  }

  function handleCancel() {
    abortRef.current?.abort();
  }

  function handleArchiveSources(sources: string[]) {
    try {
      const { archivedCount } = archiveRemovedSources(sources);
      setRemovedGroups((prev) => prev.filter((g) => !sources.includes(g.source)));
      setStatusNote(
        `Archived ${archivedCount} card${archivedCount === 1 ? '' : 's'}. Review history was kept. Restore anytime in Library.`,
      );
      onRefresh();
    } catch (e) {
      Alert.alert(
        'Could not archive',
        e instanceof Error ? e.message : 'Please try again.',
      );
    }
  }

  function confirmArchiveAll() {
    const sources = removedGroups.map((g) => g.source);
    const totalCards = removedGroups.reduce((sum, g) => sum + g.cards.length, 0);
    Alert.alert(
      'Archive removed sources?',
      `Archive ${totalCards} card${totalCards === 1 ? '' : 's'} from ${sources.length} source${sources.length === 1 ? '' : 's'}? Reviews are never deleted, and you can restore cards in Library.`,
      [
        { text: 'Keep', style: 'cancel' },
        { text: 'Archive', onPress: () => handleArchiveSources(sources) },
      ],
    );
  }

  return (
    <View style={panel}>
      <View style={row}>
        <Text style={[title, { flex: 1 }]}>LAN sync</Text>
        <Text style={[label, { fontSize: 12, fontWeight: '600' }]}>Optional</Text>
      </View>

      <Text style={label}>
        Explicitly sync with a trusted HTTPS server on your private LAN. Your bearer token stays in
        memory for this session and is never saved.
      </Text>

      {savedServers.length > 0 && (
        <View style={{ gap: 8 }}>
          <Text style={[label, { fontSize: 12 }]}>Recent servers (no credentials saved)</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {savedServers.map((srv) => {
              const selected = serverUrl.trim() === srv.serverKey;
              return (
                <Pressable
                  key={srv.serverKey}
                  accessibilityRole="button"
                  accessibilityLabel={`Select server ${srv.serverKey}`}
                  onPress={() => {
                    setServerUrl(srv.serverKey);
                    setError(null);
                  }}
                  style={{
                    paddingVertical: 7,
                    paddingHorizontal: 11,
                    borderRadius: 10,
                    backgroundColor: selected ? accent : surface,
                  }}
                >
                  <Text
                    style={{
                      color: selected ? accentText : color,
                      fontSize: 12,
                      fontWeight: '600',
                      fontVariant: ['tabular-nums'],
                    }}
                  >
                    {srv.serverKey.replace(/^https:\/\//i, '')}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}

      <View style={{ gap: 10 }}>
        <TextInput
          accessibilityLabel="Sync server URL"
          placeholder="https://192.168.1.10:8443"
          placeholderTextColor={muted}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          keyboardType="url"
          textContentType="none"
          editable={!syncing}
          value={serverUrl}
          onChangeText={(value) => {
            setServerUrl(value);
            if (error) setError(null);
          }}
          style={{
            color,
            borderBottomWidth: 0.5,
            borderColor: muted,
            paddingVertical: 12,
            fontSize: 16,
          }}
        />

        <View style={row}>
          <TextInput
            accessibilityLabel="Session bearer token"
            placeholder="Bearer token (this session only)"
            placeholderTextColor={muted}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            textContentType="none"
            editable={!syncing}
            value={token}
            onChangeText={(value) => {
              setToken(value);
              if (error) setError(null);
            }}
            style={{
              flex: 1,
              color,
              borderBottomWidth: 0.5,
              borderColor: muted,
              paddingVertical: 12,
              fontSize: 16,
            }}
          />
          {token.length > 0 && !syncing && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear bearer token"
              onPress={() => setToken('')}
              style={{ paddingVertical: 10, paddingHorizontal: 8 }}
            >
              <Text style={{ color: accent, fontWeight: '600', fontSize: 14 }}>Clear</Text>
            </Pressable>
          )}
        </View>
      </View>

      {currentServerSummary && (
        <Text style={[label, { fontSize: 13, fontVariant: ['tabular-nums'] }]}>
          Cursor {currentServerSummary.cursor} · {currentServerSummary.unsentCount} unsent ·{' '}
          {currentServerSummary.acceptedCount} accepted ·{' '}
          {formatTimestamp(currentServerSummary.lastSyncAt)}
        </Text>
      )}

      <View style={row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Sync now"
          disabled={syncing || !serverUrl.trim() || !token.trim()}
          onPress={handleSync}
          style={{
            flex: 1,
            paddingVertical: 13,
            borderRadius: 12,
            backgroundColor: accent,
            opacity: syncing || !serverUrl.trim() || !token.trim() ? 0.55 : 1,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
          }}
        >
          {syncing && <ActivityIndicator size="small" color={accentText} />}
          <Text style={{ color: accentText, fontWeight: '700', fontSize: 15 }}>
            {syncing ? 'Syncing…' : 'Sync now'}
          </Text>
        </Pressable>

        {syncing && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel sync"
            onPress={handleCancel}
            style={{
              paddingVertical: 13,
              paddingHorizontal: 16,
              borderRadius: 12,
              backgroundColor: surface,
            }}
          >
            <Text style={{ color, fontWeight: '600', fontSize: 15 }}>Cancel</Text>
          </Pressable>
        )}
      </View>

      {error && (
        <Text accessibilityRole="alert" style={{ color: danger, fontSize: 14, lineHeight: 20 }}>
          {error}
        </Text>
      )}

      {lastResult && !error && (
        <Text style={[label, { color: accent, fontWeight: '600', fontVariant: ['tabular-nums'] }]}>
          Synced · {lastResult.cardsChanged} card{lastResult.cardsChanged === 1 ? '' : 's'} changed
          · {lastResult.reviewsAccepted} review{lastResult.reviewsAccepted === 1 ? '' : 's'} accepted
          {removedGroups.length > 0
            ? ` · ${removedGroups.length} removed source${removedGroups.length === 1 ? '' : 's'} to review`
            : ''}
        </Text>
      )}

      {statusNote && (
        <Text style={[label, { color: accent, fontSize: 13 }]}>{statusNote}</Text>
      )}

      {removedGroups.length > 0 && (
        <View
          style={{
            gap: 10,
            paddingTop: 12,
            borderTopWidth: 0.5,
            borderColor: muted,
          }}
        >
          <Text style={title}>Sources removed on server</Text>
          <Text style={label}>
            Choose whether to archive these cards. Reviews are never deleted, and archived cards can
            be restored in Library.
          </Text>

          {removedGroups.map((group) => (
            <View key={group.source} style={[row, { paddingVertical: 4 }]}>
              <View style={{ flex: 1 }}>
                <Text style={{ color, fontSize: 14, fontWeight: '600' }} numberOfLines={1}>
                  {group.source}
                </Text>
                <Text style={[label, { fontSize: 12 }]}>
                  {group.cards.length} card{group.cards.length === 1 ? '' : 's'}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Archive ${group.source}`}
                onPress={() => handleArchiveSources([group.source])}
                style={{
                  paddingVertical: 8,
                  paddingHorizontal: 12,
                  borderRadius: 10,
                  backgroundColor: surface,
                }}
              >
                <Text style={{ color: danger, fontWeight: '600', fontSize: 13 }}>Archive</Text>
              </Pressable>
            </View>
          ))}

          <View style={row}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Archive all removed sources"
              onPress={confirmArchiveAll}
              style={{ paddingVertical: 10 }}
            >
              <Text style={{ color: danger, fontWeight: '700', fontSize: 14 }}>Archive all</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Keep all removed sources"
              onPress={() => setRemovedGroups([])}
              style={{ paddingVertical: 10 }}
            >
              <Text style={{ color: accent, fontWeight: '600', fontSize: 14 }}>Keep all</Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}
