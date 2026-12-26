import React from 'react';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import {
  AccessibilityInfo,
  Alert,
  AppState,
  Image,
  Linking,
} from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { SQLInputValue } from 'node:sqlite';

type MockDbHandle = {
  name: string;
  execSync: (sql: string) => void;
  close: () => void;
  getAllSync: <T>(sql: string, params?: unknown[]) => T[];
};

const mockStudyDbs: MockDbHandle[] = [];
let mockSyncDbHandle: MockDbHandle | null = null;
let mockFailNextOpenDb = false;

jest.mock('expo-sqlite', () => {
  const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');

  const toSqlParams = (params?: unknown[]): SQLInputValue[] =>
    (params ?? []).map((value) => {
      if (value === undefined || value === null) return null;
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'bigint' ||
        value instanceof Uint8Array
      ) {
        return value;
      }
      if (typeof value === 'boolean') {
        return value ? 1 : 0;
      }
      return String(value);
    });

  const createAdapter = (name: string) => {
    const raw = new DatabaseSync(':memory:');
    let txDepth = 0;

    const adapter = {
      execSync(sql: string) {
        raw.exec(sql);
      },
      runSync(sql: string, params?: unknown[]) {
        const stmt = raw.prepare(sql);
        const result = stmt.run(...toSqlParams(params));
        return {
          changes: Number(result.changes),
          lastInsertRowId: Number(result.lastInsertRowid),
        };
      },
      getFirstSync<T>(sql: string, params?: unknown[]): T | null {
        const stmt = raw.prepare(sql);
        const row = stmt.get(...toSqlParams(params)) as
          | Record<string, unknown>
          | undefined;
        return row ? ({ ...row } as T) : null;
      },
      getAllSync<T>(sql: string, params?: unknown[]): T[] {
        const stmt = raw.prepare(sql);
        const rows = stmt.all(...toSqlParams(params)) as Array<
          Record<string, unknown>
        >;
        return rows.map((row) => ({ ...row } as T));
      },
      withTransactionSync(fn: () => void) {
        const depth = txDepth;
        txDepth += 1;
        if (depth === 0) {
          raw.exec('BEGIN');
        } else {
          raw.exec(`SAVEPOINT sp_${depth}`);
        }
        try {
          fn();
          if (depth === 0) {
            raw.exec('COMMIT');
          } else {
            raw.exec(`RELEASE SAVEPOINT sp_${depth}`);
          }
        } catch (error) {
          try {
            if (depth === 0) {
              raw.exec('ROLLBACK');
            } else {
              raw.exec(`ROLLBACK TO SAVEPOINT sp_${depth}`);
            }
          } catch {
            // Ignore rollback error if transaction already aborted.
          }
          throw error;
        } finally {
          txDepth -= 1;
        }
      },
      closeSync() {
        raw.close();
      },
    };

    const handle: MockDbHandle = {
      name,
      execSync: adapter.execSync.bind(adapter),
      close: () => raw.close(),
      getAllSync: adapter.getAllSync.bind(adapter),
    };

    return { adapter, handle };
  };

  return {
    openDatabaseSync: jest.fn((name: string) => {
      if (mockFailNextOpenDb) {
        mockFailNextOpenDb = false;
        throw new Error('Mock SQLite open failure');
      }

      // sync.ts caches getDefaultSyncDb() at module scope for sync.sqlite; keep that handle
      // alive across tests and reset its tables in beforeEach.
      if (name === 'sync.sqlite' && mockSyncDbHandle) {
        return mockSyncDbHandle;
      }

      const { adapter, handle } = createAdapter(name);
      if (name === 'sync.sqlite') {
        mockSyncDbHandle = handle;
      } else {
        mockStudyDbs.push(handle);
      }
      return adapter;
    }),
  };
});

jest.mock('expo-status-bar', () => ({
  StatusBar: () => null,
}));

jest.mock('react-native-safe-area-context', () => {
  const ReactActual = require('react');
  const { View } = require('react-native');
  return {
    SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
    SafeAreaView: ({ children, ...props }: Record<string, unknown>) =>
      ReactActual.createElement(View, props, children),
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  };
});

jest.mock('@expo/vector-icons', () => {
  const ReactActual = require('react');
  const { Text } = require('react-native');
  return {
    Ionicons: ({ name }: { name: string }) =>
      ReactActual.createElement(
        Text,
        { accessibilityElementsHidden: true },
        name,
      ),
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

jest.mock('react-native-gesture-handler', () => {
  const ReactActual = require('react');
  const { View } = require('react-native');

  const makeGesture = () => {
    const api: Record<string, unknown> = {};
    const chain = () => api;
    api.minDistance = chain;
    api.maxDistance = chain;
    api.maxDuration = chain;
    api.minDuration = chain;
    api.onBegin = chain;
    api.onStart = chain;
    api.onUpdate = chain;
    api.onEnd = chain;
    return api;
  };

  return {
    GestureHandlerRootView: ({ children, ...props }: Record<string, unknown>) =>
      ReactActual.createElement(View, props, children),
    Gesture: {
      Tap: makeGesture,
      Pan: makeGesture,
      LongPress: makeGesture,
      Race: (...gestures: unknown[]) => ({ type: 'race', gestures }),
    },
    GestureDetector: ({ children }: { children: React.ReactNode }) =>
      ReactActual.createElement(View, null, children),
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
    useSharedValue: <T,>(initial: T) =>
      ReactActual.useRef({ value: initial }).current,
    withSpring: <T,>(val: T) => val,
    withTiming: <T,>(val: T) => val,
  };
});

type PickedAsset = {
  uri: string;
  name?: string;
  mimeType?: string;
};
const mockPickDocument =
  jest.fn<() => Promise<{ canceled: boolean; assets?: PickedAsset[] }>>();
const mockShareAsync = jest.fn(() => Promise.resolve());
const mockVirtualFiles = new Map<string, string>();
const mockExpoFetch =
  jest.fn<(url: string, init: Record<string, unknown>) => Promise<unknown>>();
let mockPasteButtonAvailable = true;
type MockClipboardPastePayload =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      data: string;
      size: { width: number; height: number };
    };
let mockClipboardPastePayload: MockClipboardPastePayload = {
  type: 'text',
  text: '',
};
const mockClipboardGetString = jest.fn(() => Promise.resolve(''));
const mockClipboardHasString = jest.fn(() => Promise.resolve(false));
const mockClipboardGetUrl = jest.fn(() => Promise.resolve(null));
const mockClipboardHasUrl = jest.fn(() => Promise.resolve(false));
const mockClipboardGetImage = jest.fn(() => Promise.resolve(null));
const mockClipboardAddListener = jest.fn(() => ({ remove: jest.fn() }));

jest.mock('expo-clipboard', () => {
  const ReactActual = require('react');
  const { Pressable, Text } = require('react-native');
  return {
    get isPasteButtonAvailable() {
      return mockPasteButtonAvailable;
    },
    getStringAsync: (...args: unknown[]) =>
      mockClipboardGetString(...(args as [])),
    hasStringAsync: (...args: unknown[]) =>
      mockClipboardHasString(...(args as [])),
    getUrlAsync: (...args: unknown[]) => mockClipboardGetUrl(...(args as [])),
    hasUrlAsync: (...args: unknown[]) => mockClipboardHasUrl(...(args as [])),
    getImageAsync: (...args: unknown[]) =>
      mockClipboardGetImage(...(args as [])),
    addClipboardListener: (...args: unknown[]) =>
      mockClipboardAddListener(...(args as [])),
    ClipboardPasteButton: ({
      onPress,
      testID,
      accessibilityLabel,
    }: {
      onPress: (payload: MockClipboardPastePayload) => void;
      testID?: string;
      accessibilityLabel?: string;
    }) =>
      ReactActual.createElement(
        Pressable,
        {
          testID,
          accessibilityLabel,
          accessibilityRole: 'button',
          onPress: () => onPress(mockClipboardPastePayload),
        },
        ReactActual.createElement(Text, null, 'Paste'),
      ),
  };
});

jest.mock('expo/fetch', () => ({
  fetch: (...args: unknown[]) =>
    mockExpoFetch(...(args as [string, Record<string, unknown>])),
}));

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: (...args: unknown[]) => mockPickDocument(...(args as [])),
}));

jest.mock('expo-file-system', () => {
  class MockFile {
    uri: string;
    constructor(...parts: Array<string | { uri: string }>) {
      this.uri = parts
        .map((part) => (typeof part === 'string' ? part : part.uri))
        .reduce((acc, seg) => {
          if (!acc) return seg;
          return `${acc.replace(/\/+$/, '')}/${seg.replace(/^\/+/, '')}`;
        }, '');
    }
    get exists() {
      return mockVirtualFiles.has(this.uri);
    }
    create() {
      if (!mockVirtualFiles.has(this.uri)) {
        mockVirtualFiles.set(this.uri, '');
      }
    }
    write(content: string) {
      mockVirtualFiles.set(this.uri, content);
    }
    async text() {
      return mockVirtualFiles.get(this.uri) ?? '';
    }
    async base64() {
      return mockVirtualFiles.get(this.uri) ?? '';
    }
    delete() {
      mockVirtualFiles.delete(this.uri);
    }
  }

  return {
    File: MockFile,
    Paths: { cache: 'file:///cache' },
  };
});

jest.mock('expo-sharing', () => ({
  shareAsync: (...args: unknown[]) => mockShareAsync(...(args as [])),
}));

import Home from '../../app/index';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('Home integration smoke test (app/index.tsx + node:sqlite)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockVirtualFiles.clear();
    mockFailNextOpenDb = false;
    mockPasteButtonAvailable = true;
    mockClipboardPastePayload = { type: 'text', text: '' };
    if (mockSyncDbHandle) {
      try {
        mockSyncDbHandle.execSync(`
          DELETE FROM sync_accepted_reviews;
          DELETE FROM sync_servers;
        `);
      } catch {
        // Ignore if sync tables have not been initialized yet.
      }
    }
    jest.useRealTimers();
    jest
      .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
      .mockResolvedValue(false);
    jest
      .spyOn(AccessibilityInfo, 'addEventListener')
      .mockReturnValue({ remove: jest.fn() } as never);
    jest.spyOn(Image, 'prefetch').mockResolvedValue(true);
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    while (mockStudyDbs.length > 0) {
      const db = mockStudyDbs.pop();
      try {
        db?.close();
      } catch {
        // Ignore already-closed handles.
      }
    }
  });

  afterAll(() => {
    if (mockSyncDbHandle) {
      try {
        mockSyncDbHandle.close();
      } catch {
        // Ignore already-closed handle.
      }
      mockSyncDbHandle = null;
    }
  });

  it('recovers via Retry when SQLite fails on boot, then runs Feed -> Import -> Insights -> Settings/Pairing -> Library flows', async () => {
    mockFailNextOpenDb = true;
    const screen = await render(<Home />);

    // 0. Boot failure shows error message & Retry button; tapping Retry initializes SQLite.
    await waitFor(() => {
      expect(screen.getByText('Mock SQLite open failure')).toBeTruthy();
    });
    await fireEvent.press(screen.getByText('Retry'));

    // 1. Initial boot seeds sample osmosis card and displays Feed.
    await waitFor(() => {
      expect(
        screen.getByText('What moves across a membrane during osmosis?'),
      ).toBeTruthy();
    });
    expect(mockStudyDbs.length).toBe(1);

    // Inspect Source modal on sample card.
    await fireEvent.press(screen.getByTestId('feed-source-button'));
    expect(screen.getByText('SOURCE & EVIDENCE')).toBeTruthy();
    expect(screen.getByText('Sample · Cell biology')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('source-modal-done'));

    // Bookmark, reveal, and grade Good -> queue becomes caught up.
    await fireEvent.press(screen.getByTestId('feed-bookmark-button'));
    await fireEvent.press(screen.getByTestId('feed-reveal-button'));
    expect(screen.getByText('Water')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('feed-good-button'));

    await waitFor(() => {
      expect(screen.getByText('All caught up')).toBeTruthy();
    });

    // Undo last review -> osmosis card comes right back.
    await fireEvent.press(screen.getByTestId('feed-caught-up-undo'));
    await waitFor(() => {
      expect(
        screen.getByText('What moves across a membrane during osmosis?'),
      ).toBeTruthy();
    });

    // Grade Again -> FSRS schedules learning step (+1m), so queue is temporarily caught up.
    await fireEvent.press(screen.getByTestId('feed-reveal-button'));
    await fireEvent.press(screen.getByTestId('feed-again-button'));
    await waitFor(() => {
      expect(screen.getByText('All caught up')).toBeTruthy();
    });
    expect(screen.getByText('1 reviewed · 0% accuracy')).toBeTruthy();

    // 2. Navigate to Import tab and import TSV sample (autoApprove=true -> returns to Feed).
    await fireEvent.press(screen.getByRole('tab', { name: 'Import' }));
    expect(
      screen.getByText('Paste, pick a file, or mask an image · runs offline'),
    ).toBeTruthy();

    await fireEvent.press(screen.getByText('TSV'));
    expect(screen.getByText('TSV / Quizlet')).toBeTruthy();
    expect(screen.getByText('Import 3')).toBeTruthy();

    await fireEvent.press(screen.getByText('Import 3'));
    expect(Alert.alert).toHaveBeenCalledWith(
      'Import saved',
      expect.stringContaining('new or updated'),
    );

    // Since autoApprove=true, Home switches to Feed with newly imported cards.
    await waitFor(() => {
      expect(screen.getByTestId('feed-screen')).toBeTruthy();
    });
    // Grade one imported card Good so Insights has 1 good + 1 again = 50% accuracy.
    await fireEvent.press(screen.getByTestId('feed-reveal-button'));
    await fireEvent.press(screen.getByTestId('feed-good-button'));

    // 3. Navigate to Insights tab and check live review stats.
    await fireEvent.press(screen.getByRole('tab', { name: 'Insights' }));
    expect(screen.getByText('Recall by week')).toBeTruthy();
    expect(screen.getByText('Scheduled reviews')).toBeTruthy();
    expect(screen.getAllByText('50%').length).toBeGreaterThanOrEqual(1);

    // 4. Navigate to Settings tab (which mounts Pairing and opens sync.sqlite).
    await fireEvent.press(screen.getByRole('tab', { name: 'Settings' }));
    expect(screen.getByText('Appearance')).toBeTruthy();
    expect(screen.getByText('LAN sync')).toBeTruthy();
    expect(mockSyncDbHandle).not.toBeNull();

    await fireEvent.press(screen.getByLabelText('Increase New cards per day'));
    await fireEvent.press(screen.getByLabelText('Decrease Daily minutes'));
    await fireEvent.press(screen.getByLabelText('Decrease Target retention'));

    // Invalid exam triggers validation Alert without crashing.
    await fireEvent.changeText(
      screen.getByLabelText('Exam date'),
      '2027-02-30',
    );
    await fireEvent.press(screen.getByText('Save exam'));
    expect(Alert.alert).toHaveBeenCalledWith(
      'Check exam details',
      expect.any(String),
    );

    // Exercise Pairing validation error & real LAN sync roundtrip against sync.sqlite.
    await fireEvent.changeText(
      screen.getByLabelText('Sync server URL'),
      'http://192.168.1.10:8443',
    );
    await fireEvent.changeText(
      screen.getByLabelText('Session bearer token'),
      'secret-session-token',
    );
    await fireEvent.press(screen.getByLabelText('Sync now'));
    await waitFor(() => {
      expect(screen.getByText('Sync server must use https://.')).toBeTruthy();
    });

    await fireEvent.changeText(
      screen.getByLabelText('Sync server URL'),
      'https://192.168.1.10:8443',
    );
    await waitFor(() => {
      expect(screen.getByText(/Cursor 0 · 2 unsent · 0 accepted/)).toBeTruthy();
    });

    mockExpoFetch.mockImplementationOnce(async (_url, init) => {
      const sent = JSON.parse(String(init.body)) as {
        cursor: number;
        reviews: Array<{ id: string }>;
      };
      return {
        ok: true,
        status: 200,
        redirected: false,
        headers: { get: () => 'false' },
        json: async () => ({
          cursor: 1,
          accepted: sent.reviews.map((r) => r.id),
          removed: ['quizlet-cells.tsv'],
          hasMore: false,
          batches: [
            {
              version: 1,
              source: 'lan-deck.md',
              subject: 'Biology',
              cards: [
                {
                  question: 'Which organelle synthesizes lipids?',
                  answer: 'Smooth endoplasmic reticulum',
                  excerpt: 'Smooth ER synthesizes lipids and detoxifies.',
                  location: 'ch:2',
                  generator: 'lan-sync',
                  confidence: 0.95,
                  key: 'bio-smooth-er',
                },
              ],
            },
          ],
        }),
      };
    });

    await fireEvent.press(screen.getByLabelText('Sync now'));
    await waitFor(() => {
      expect(
        screen.getByText(
          /Synced · 1 card changed · 2 reviews accepted · 1 removed source to review/,
        ),
      ).toBeTruthy();
    });
    expect(mockExpoFetch).toHaveBeenCalledWith(
      'https://192.168.1.10:8443/v1/sync',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        headers: expect.objectContaining({
          Authorization: 'Bearer secret-session-token',
        }),
      }),
    );
    expect(
      screen.getByText('Recent servers (no credentials saved)'),
    ).toBeTruthy();
    expect(screen.getByText('Sources removed on server')).toBeTruthy();

    // Keep removed sources (dismiss prompt without deleting reviews).
    await fireEvent.press(screen.getByLabelText('Keep all removed sources'));
    expect(screen.queryByText('Sources removed on server')).toBeNull();

    // Toggle autoApprove off so next import routes to Library Inbox.
    await fireEvent(
      screen.getByLabelText('Accept confident imports'),
      'valueChange',
      false,
    );

    // Switch theme to dark then back to light.
    await fireEvent.press(screen.getByText('dark'));
    await fireEvent.press(screen.getByText('light'));

    // Save a valid upcoming exam and check Insights picks it up.
    await fireEvent.changeText(
      screen.getByLabelText('Exam subject'),
      'Biology',
    );
    await fireEvent.changeText(
      screen.getByLabelText('Exam date'),
      '2027-05-15',
    );
    await fireEvent.press(screen.getByText('Save exam'));
    expect(screen.getByText('Exam saved')).toBeTruthy();

    // Export backup via Settings.
    await fireEvent.press(screen.getByText('Save backup'));
    await waitFor(() => {
      expect(mockShareAsync).toHaveBeenCalledTimes(1);
    });

    // Check Insights shows Upcoming exam.
    await fireEvent.press(screen.getByRole('tab', { name: 'Insights' }));
    expect(screen.getByText('Upcoming exam')).toBeTruthy();

    // 5. Import Markdown sample via file picker while autoApprove=false -> routes to Library Inbox.
    await fireEvent.press(screen.getByRole('tab', { name: 'Import' }));
    mockVirtualFiles.set(
      'file:///picked/neuro.md',
      [
        '# Synapses',
        'Action potential :: Rapid depolarization and repolarization of an axon membrane',
        'The primary excitatory neurotransmitter in the CNS is {{c1::glutamate}}.',
      ].join('\n'),
    );
    mockPickDocument.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///picked/neuro.md', name: 'neuro.md' }],
    });

    await fireEvent.press(screen.getByText('Pick file'));
    await waitFor(() => {
      expect(screen.getByText('Import 2')).toBeTruthy();
    });

    await fireEvent.press(screen.getByText('Import 2'));

    // With autoApprove=false, Home switches to Library and shows Inbox cards.
    await waitFor(() => {
      expect(screen.getByText('Inbox · 2')).toBeTruthy();
    });
    expect(screen.getByText('Action potential')).toBeTruthy();

    // Approve first Inbox card.
    await fireEvent.press(screen.getByText('Action potential'));
    await fireEvent.press(screen.getByText('Approve'));
    await waitFor(() => {
      expect(screen.getByText('Inbox · 1')).toBeTruthy();
    });

    // Reject second Inbox card via Alert confirmation.
    await fireEvent.press(
      screen.getByText(
        'The primary excitatory neurotransmitter in the CNS is [...].',
      ),
    );
    await fireEvent.press(screen.getByText('Reject suggestion'));
    const rejectCall = (Alert.alert as jest.Mock).mock.calls.find(
      (call) => call[0] === 'Reject this suggestion?',
    );
    expect(rejectCall).toBeTruthy();
    const rejectButtons = rejectCall?.[2] as Array<{
      text: string;
      onPress?: () => void;
    }>;
    await act(async () => {
      rejectButtons.find((b) => b.text === 'Reject')?.onPress?.();
    });
    await waitFor(() => {
      expect(screen.queryByText('Inbox · 1')).toBeNull();
    });

    // Switch to Cards, search, edit, and archive a card; verify Saved & Archive tabs.
    await fireEvent.press(screen.getByRole('tab', { name: 'Cards' }));
    await fireEvent.changeText(
      screen.getByLabelText('Search cards or sources'),
      'Action potential',
    );
    expect(screen.getByText('1 card')).toBeTruthy();

    await fireEvent.press(screen.getByText('Action potential'));
    await fireEvent.press(screen.getByText('Edit'));
    await fireEvent.changeText(
      screen.getByLabelText('Answer'),
      'All-or-nothing electrical impulse along an axon',
    );
    await fireEvent.press(screen.getByText('Save changes'));
    await waitFor(() => {
      expect(
        screen.getByText('All-or-nothing electrical impulse along an axon'),
      ).toBeTruthy();
    });

    await fireEvent.press(screen.getByText('Action potential'));
    await fireEvent.press(screen.getByText('Archive card'));

    await fireEvent.changeText(
      screen.getByLabelText('Search cards or sources'),
      '',
    );
    await fireEvent.press(screen.getByRole('tab', { name: 'Archive' }));
    expect(screen.getByText('Action potential')).toBeTruthy();
    await fireEvent.press(screen.getByText('Action potential'));
    await fireEvent.press(screen.getByText('Restore to library'));

    await fireEvent.press(screen.getByRole('tab', { name: 'Saved' }));
    expect(
      screen.getByText('What moves across a membrane during osmosis?'),
    ).toBeTruthy();

    // Return to Feed and verify Feed renders active cards.
    await fireEvent.press(screen.getByRole('tab', { name: 'Feed' }));
    expect(screen.getByTestId('feed-screen')).toBeTruthy();
  });

  it('exercises image mask builder, occlusion rendering, PDF page hiding, and backup restore roundtrip', async () => {
    const screen = await render(<Home />);

    await fireEvent.press(screen.getByRole('tab', { name: 'Feed' }));
    await waitFor(() => {
      expect(
        screen.getByText('What moves across a membrane during osmosis?'),
      ).toBeTruthy();
    });

    // Navigate to Import, open Image mask builder, test invalid image error + valid PNG card.
    await fireEvent.press(screen.getByRole('tab', { name: 'Import' }));
    await fireEvent.press(screen.getByText('Image mask'));

    mockPickDocument.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          uri: 'file:///picked/vector.svg',
          name: 'vector.svg',
          mimeType: 'image/svg+xml',
        },
      ],
    });
    await fireEvent.press(screen.getByText('Choose image'));
    await waitFor(() => {
      expect(
        screen.getByText(
          'Only PNG, JPEG, or WebP images are supported for occlusion cards.',
        ),
      ).toBeTruthy();
    });

    mockVirtualFiles.set('file:///picked/cell.png', TINY_PNG_BASE64);
    mockPickDocument.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          uri: 'file:///picked/cell.png',
          name: 'cell.png',
          mimeType: 'image/png',
        },
      ],
    });
    await fireEvent.press(screen.getByText('Choose image'));
    await waitFor(() => {
      expect(screen.getByText('Replace image')).toBeTruthy();
    });

    await fireEvent.changeText(
      screen.getByPlaceholderText('Prompt (e.g. Identify the masked chamber)'),
      'Identify the masked organelle',
    );
    await fireEvent.changeText(
      screen.getByPlaceholderText('Hidden answer (e.g. Left ventricle)'),
      'Nucleus',
    );
    await fireEvent.press(screen.getByText('Add image card to preview'));

    // Also paste a Batch JSON card with a PDF "Page 4" unmasked image to exercise Feed PDF hiding.
    const batchWithPdf = JSON.stringify({
      version: 1,
      source: 'anatomy-lecture.pdf',
      subject: 'Anatomy',
      cards: [
        {
          question: 'Which vessel exits the left ventricle?',
          answer: 'Aorta',
          excerpt: 'Page 4 diagram of the heart.',
          location: 'Page 4',
          generator: 'batch-v1',
          confidence: 0.95,
          key: 'anat-aorta',
          image: `data:image/png;base64,${TINY_PNG_BASE64}`,
        },
      ],
    });
    await fireEvent.changeText(
      screen.getByPlaceholderText(
        'Paste TSV / Quizlet, CSV, Markdown (Term :: Def, **Term**: Def, {{c1::cloze}}, tables, $$equations$$), or Batch v1 JSON…',
      ),
      batchWithPdf,
    );
    expect(screen.getByText('Import 2')).toBeTruthy();
    await fireEvent.press(screen.getByText('Import 2'));

    await waitFor(() => {
      expect(screen.getByTestId('feed-screen')).toBeTruthy();
    });

    // Skip osmosis to see the newly imported cards and verify PDF/Occlusion rendering without runtime errors.
    await fireEvent.press(screen.getByTestId('feed-skip-button'));
    await waitFor(() => {
      expect(
        screen.queryByTestId('occlusion-image-frame') ??
          screen.queryByTestId('feed-hidden-pdf-page'),
      ).toBeTruthy();
    });

    // Reveal and grade both imported cards so queue finishes cleanly.
    await fireEvent.press(screen.getByTestId('feed-reveal-button'));
    await fireEvent.press(screen.getByTestId('feed-good-button'));
    await fireEvent.press(screen.getByTestId('feed-reveal-button'));
    await fireEvent.press(screen.getByTestId('feed-good-button'));

    await waitFor(() => {
      expect(screen.getByText('All caught up')).toBeTruthy();
    });

    // Test Settings -> Restore from backup roundtrip (including invalid JSON & valid backup).
    await fireEvent.press(screen.getByRole('tab', { name: 'Settings' }));

    mockVirtualFiles.set('file:///picked/corrupt.json', '{not-valid-json');
    mockPickDocument.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///picked/corrupt.json', name: 'corrupt.json' }],
    });
    await fireEvent.press(screen.getByText('Restore from backup'));
    await waitFor(() => {
      expect(Alert.alert).toHaveBeenCalledWith(
        'Transfer failed',
        expect.any(String),
      );
    });

    let savedJson = '';
    const BackupMockFile = require('expo-file-system').File;
    const origWrite = BackupMockFile.prototype.write;
    BackupMockFile.prototype.write = function (content: string) {
      savedJson = content;
      return origWrite.call(this, content);
    };
    await fireEvent.press(screen.getByText('Save backup'));
    await waitFor(() => {
      expect(savedJson.length).toBeGreaterThan(20);
    });
    BackupMockFile.prototype.write = origWrite;

    mockVirtualFiles.set('file:///picked/backup.json', savedJson);
    mockPickDocument.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///picked/backup.json', name: 'backup.json' }],
    });

    await fireEvent.press(screen.getByText('Restore from backup'));
    await waitFor(() => {
      expect(Alert.alert).toHaveBeenCalledWith(
        'Restore this backup?',
        expect.any(String),
        expect.any(Array),
      );
    });

    const restoreCall = (Alert.alert as jest.Mock).mock.calls.find(
      (call) => call[0] === 'Restore this backup?',
    );
    const buttons = restoreCall?.[2] as Array<{
      text: string;
      onPress?: () => void;
    }>;
    const restoreBtn = buttons.find((b) => b.text === 'Restore');
    await act(async () => {
      restoreBtn?.onPress?.();
    });

    // engine.recover + go('Library') routes directly to Library.
    await waitFor(() => {
      expect(screen.getByRole('header', { name: 'Library' })).toBeTruthy();
    });
  });

  it('exercises AppState active listener and 15s empty-queue due refresh timer in app/index.tsx', async () => {
    jest.useFakeTimers();
    let appStateHandler: ((state: string) => void) | undefined;
    jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_type, handler) => {
        appStateHandler = handler as (state: string) => void;
        return { remove: jest.fn() } as never;
      });
    Object.defineProperty(AppState, 'currentState', {
      configurable: true,
      value: 'active',
    });

    const screen = await render(<Home />);
    await fireEvent.press(screen.getByRole('tab', { name: 'Feed' }));
    await waitFor(() => {
      expect(
        screen.getByText('What moves across a membrane during osmosis?'),
      ).toBeTruthy();
    });

    // Grade Again -> due in +1 minute, so queue becomes empty ("All caught up").
    await fireEvent.press(screen.getByTestId('feed-reveal-button'));
    await fireEvent.press(screen.getByTestId('feed-again-button'));
    await waitFor(() => {
      expect(screen.getByText('All caught up')).toBeTruthy();
    });

    // Advance fake clock 65s so the 15s interval ticks past the +1m FSRS learning step.
    await act(async () => {
      jest.advanceTimersByTime(65_000);
    });

    await waitFor(() => {
      expect(
        screen.getByText('What moves across a membrane during osmosis?'),
      ).toBeTruthy();
    });

    // Trigger AppState 'active' callback cleanly.
    await act(async () => {
      appStateHandler?.('active');
    });
    expect(
      screen.getByText('What moves across a membrane during osmosis?'),
    ).toBeTruthy();
  });

  it('preserves embedded source and subject when importing companion Batch v1 JSON via file picker or paste', async () => {
    const screen = await render(<Home />);

    await fireEvent.press(screen.getByRole('tab', { name: 'Feed' }));
    await waitFor(() => {
      expect(
        screen.getByText('What moves across a membrane during osmosis?'),
      ).toBeTruthy();
    });

    // 1. Companion Batch v1 JSON picked via file picker (filename differs from embedded source).
    await fireEvent.press(screen.getByRole('tab', { name: 'Import' }));

    const companionBatch = {
      version: 1,
      source: 'Cell Biology Ch. 3.pdf',
      subject: 'Cellular Biology',
      cards: [
        {
          question: 'Which organelle houses the citric acid cycle?',
          answer: 'Mitochondrial matrix',
          excerpt: 'Pyruvate oxidation and the citric acid cycle occur in the mitochondrial matrix.',
          location: 'Page 42',
          generator: 'companion-v1',
          confidence: 0.94,
          key: 'cell-bio-citric-matrix',
        },
      ],
    };

    mockVirtualFiles.set(
      'file:///picked/companion-export.json',
      JSON.stringify(companionBatch),
    );
    mockPickDocument.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          uri: 'file:///picked/companion-export.json',
          name: 'companion-export.json',
          mimeType: 'application/json',
        },
      ],
    });

    await fireEvent.press(screen.getByText('Pick file'));
    await waitFor(() => {
      expect(
        screen.getByText('Which organelle houses the citric acid cycle?'),
      ).toBeTruthy();
    });

    // Verify embedded source & subject are preserved in ImportScreen (not 'General' or 'companion-export.json').
    expect(
      screen.getByText(/Cell Biology Ch\. 3\.pdf.*Cellular Biology/),
    ).toBeTruthy();

    await fireEvent.press(screen.getByText('Import 1'));
    await waitFor(() => {
      expect(screen.getByTestId('feed-screen')).toBeTruthy();
    });

    const activeDb = mockStudyDbs[mockStudyDbs.length - 1];
    const pickedRows = activeDb.getAllSync<{
      key: string;
      source: string;
      subject: string;
    }>('SELECT key, source, subject FROM cards WHERE key = ?', [
      'cell-bio-citric-matrix',
    ]);
    expect(pickedRows).toEqual([
      {
        key: 'cell-bio-citric-matrix',
        source: 'Cell Biology Ch. 3.pdf',
        subject: 'Cellular Biology',
      },
    ]);

    // 2. Pasted Batch v1 JSON with fresh default Import state (Subject='General', Stable source='').
    await fireEvent.press(screen.getByRole('tab', { name: 'Import' }));
    const pastedBatch = {
      version: 1,
      source: 'Organic Chem Lecture 7.pdf',
      subject: 'Organic Chemistry',
      cards: [
        {
          question: 'What hybridization does a carbonyl carbon have?',
          answer: 'sp2',
          excerpt: 'The carbonyl carbon is trigonal planar and sp2 hybridized.',
          location: 'Slide 9',
          generator: 'companion-v1',
          confidence: 0.96,
          key: 'ochem-carbonyl-sp2',
        },
      ],
    };

    await fireEvent.changeText(
      screen.getByPlaceholderText(
        'Paste TSV / Quizlet, CSV, Markdown (Term :: Def, **Term**: Def, {{c1::cloze}}, tables, $$equations$$), or Batch v1 JSON…',
      ),
      JSON.stringify(pastedBatch),
    );

    await waitFor(() => {
      expect(
        screen.getByText('What hybridization does a carbonyl carbon have?'),
      ).toBeTruthy();
    });

    expect(
      screen.getByText(/Organic Chem Lecture 7\.pdf.*Organic Chemistry/),
    ).toBeTruthy();

    await fireEvent.press(screen.getByText('Import 1'));
    await waitFor(() => {
      expect(screen.getByTestId('feed-screen')).toBeTruthy();
    });

    const pastedRows = activeDb.getAllSync<{
      key: string;
      source: string;
      subject: string;
    }>('SELECT key, source, subject FROM cards WHERE key = ?', [
      'ochem-carbonyl-sp2',
    ]);
    expect(pastedRows).toEqual([
      {
        key: 'ochem-carbonyl-sp2',
        source: 'Organic Chem Lecture 7.pdf',
        subject: 'Organic Chemistry',
      },
    ]);
  });

  it('exercises Quizlet link-assisted import, explicit Linking open, ClipboardPasteButton event, no silent clipboard reads, and dedup across tracking/slug changes', async () => {
    let appStateHandler: ((state: string) => void) | undefined;
    jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_type, handler) => {
        appStateHandler = handler as (state: string) => void;
        return { remove: jest.fn() } as never;
      });

    const expectNoSilentClipboardReads = () => {
      expect(mockClipboardGetString).not.toHaveBeenCalled();
      expect(mockClipboardHasString).not.toHaveBeenCalled();
      expect(mockClipboardGetUrl).not.toHaveBeenCalled();
      expect(mockClipboardHasUrl).not.toHaveBeenCalled();
      expect(mockClipboardGetImage).not.toHaveBeenCalled();
      expect(mockClipboardAddListener).not.toHaveBeenCalled();
    };

    const screen = await render(<Home />);
    await waitFor(() => {
      expect(
        screen.getByText('What moves across a membrane during osmosis?'),
      ).toBeTruthy();
    });

    // Launch and foreground events must never read the clipboard or open a link.
    await act(async () => {
      appStateHandler?.('active');
    });
    expectNoSilentClipboardReads();
    expect(Linking.openURL).not.toHaveBeenCalled();

    // Open Import tab and verify Quizlet toggle + native ClipboardPasteButton labels.
    await fireEvent.press(screen.getByRole('tab', { name: 'Import' }));
    expect(screen.getByTestId('quizlet-link-toggle')).toBeTruthy();
    expect(screen.getByLabelText('Quizlet link')).toBeTruthy();
    expect(screen.getByTestId('quizlet-clipboard-paste-button')).toBeTruthy();
    expect(screen.getByLabelText('Paste exported cards')).toBeTruthy();

    // Toggle Quizlet panel and verify invalid synthetic link stays blocked.
    await fireEvent.press(screen.getByTestId('quizlet-link-toggle'));
    expect(screen.getByTestId('quizlet-link-card')).toBeTruthy();
    await fireEvent.changeText(
      screen.getByTestId('quizlet-url-input'),
      'http://quizlet.com/900112233/insecure-set/',
    );
    await waitFor(() => {
      expect(screen.getByTestId('quizlet-url-error')).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId('quizlet-open-browser-button'));
    expect(Linking.openURL).not.toHaveBeenCalled();

    // Pasting a standalone valid synthetic Quizlet URL into the main box routes it to the link card.
    const importPlaceholder =
      'Paste TSV / Quizlet, CSV, Markdown (Term :: Def, **Term**: Def, {{c1::cloze}}, tables, $$equations$$), or Batch v1 JSON…';
    await fireEvent.changeText(
      screen.getByPlaceholderText(importPlaceholder),
      'https://www.quizlet.com/en-gb/900112233/cell-respiration-flash-cards/?i=abc123&x=1jqt#card-2',
    );
    await waitFor(() => {
      expect(screen.getByTestId('quizlet-url-input').props.value).toBe(
        'https://www.quizlet.com/en-gb/900112233/cell-respiration-flash-cards/?i=abc123&x=1jqt#card-2',
      );
    });
    expect(screen.getByPlaceholderText(importPlaceholder).props.value).toBe('');
    expect(
      screen.getByText(
        'Detected a Quizlet set link and moved it here instead of importing the URL as cards.',
      ),
    ).toBeTruthy();

    // Foregrounding with a linked URL must not read clipboard or open the browser.
    await act(async () => {
      appStateHandler?.('active');
    });
    expectNoSilentClipboardReads();
    expect(Linking.openURL).not.toHaveBeenCalled();

    // Explicit press opens the canonical URL only (tracking/slug/locale/www stripped).
    await fireEvent.press(screen.getByTestId('quizlet-open-browser-button'));
    await waitFor(() => {
      expect(Linking.openURL).toHaveBeenCalledTimes(1);
    });
    expect(Linking.openURL).toHaveBeenLastCalledWith(
      'https://quizlet.com/900112233/',
    );

    // Non-text payload from ClipboardPasteButton shows a safe inline error.
    mockClipboardPastePayload = {
      type: 'image',
      data: `data:image/png;base64,${TINY_PNG_BASE64}`,
      size: { width: 1, height: 1 },
    };
    await fireEvent.press(screen.getByTestId('quizlet-clipboard-paste-button'));
    await waitFor(() => {
      expect(
        screen.getByText('Clipboard did not contain plain text to paste.'),
      ).toBeTruthy();
    });

    // Authorized synthetic TSV export delivered via one-tap ClipboardPasteButton.
    const quizletExportTsv = [
      'Term\tDefinition',
      'Glycolysis\tBreaks glucose into two pyruvate molecules',
      'Krebs cycle\tOxidizes acetyl-CoA in the mitochondrial matrix',
    ].join('\n');
    mockClipboardPastePayload = {
      type: 'text',
      text: quizletExportTsv,
    };
    await fireEvent.press(screen.getByTestId('quizlet-clipboard-paste-button'));
    await waitFor(() => {
      expect(screen.getByText('Import 2')).toBeTruthy();
    });
    expect(
      screen.getByText(/Merges into “quizlet-900112233” · General/),
    ).toBeTruthy();
    expect(screen.getByText('Glycolysis')).toBeTruthy();

    await fireEvent.press(screen.getByText('Import 2'));
    await waitFor(() => {
      expect(screen.getByTestId('feed-screen')).toBeTruthy();
    });

    const activeDb = mockStudyDbs[mockStudyDbs.length - 1];
    const firstImportRows = activeDb.getAllSync<{
      id: string;
      key: string;
      source: string;
      question: string;
    }>(
      'SELECT id, key, source, question FROM cards WHERE source = ? ORDER BY question',
      ['quizlet-900112233'],
    );
    expect(firstImportRows).toHaveLength(2);

    // Re-import the same set using a different locale, slug, query string, and fragment.
    await fireEvent.press(screen.getByRole('tab', { name: 'Import' }));
    await fireEvent.press(screen.getByTestId('quizlet-link-toggle'));
    await fireEvent.changeText(
      screen.getByTestId('quizlet-url-input'),
      'https://quizlet.com/es/900112233/respiracion-celular/?utm_source=share#top',
    );
    expect(Linking.openURL).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByTestId('quizlet-open-browser-button'));
    await waitFor(() => {
      expect(Linking.openURL).toHaveBeenCalledTimes(2);
    });
    expect(Linking.openURL).toHaveBeenLastCalledWith(
      'https://quizlet.com/900112233/',
    );

    mockClipboardPastePayload = {
      type: 'text',
      text: quizletExportTsv,
    };
    await fireEvent.press(screen.getByTestId('quizlet-clipboard-paste-button'));
    await waitFor(() => {
      expect(screen.getByText('Import 2')).toBeTruthy();
    });
    await fireEvent.press(screen.getByText('Import 2'));
    await waitFor(() => {
      expect(screen.getByTestId('feed-screen')).toBeTruthy();
    });

    const secondImportRows = activeDb.getAllSync<{
      id: string;
      key: string;
      source: string;
      question: string;
    }>(
      'SELECT id, key, source, question FROM cards WHERE source = ? ORDER BY question',
      ['quizlet-900112233'],
    );
    expect(secondImportRows).toEqual(firstImportRows);

    const anyQuizletRows = activeDb.getAllSync<{ source: string }>(
      "SELECT source FROM cards WHERE source LIKE 'quizlet-%'",
    );
    expect(anyQuizletRows).toHaveLength(2);
    expect(
      anyQuizletRows.every((row) => row.source === 'quizlet-900112233'),
    ).toBe(true);

    // Zero network requests and zero silent clipboard reads across the entire flow.
    expect(mockExpoFetch).not.toHaveBeenCalled();
    expectNoSilentClipboardReads();
  });

  it('preserves manually picked files and Batch v1 JSON identity alongside Quizlet links and hides ClipboardPasteButton when unavailable', async () => {
    mockPasteButtonAvailable = false;
    const screen = await render(<Home />);

    await fireEvent.press(screen.getByRole('tab', { name: 'Feed' }));
    await waitFor(() => {
      expect(
        screen.getByText('What moves across a membrane during osmosis?'),
      ).toBeTruthy();
    });

    await fireEvent.press(screen.getByRole('tab', { name: 'Import' }));
    expect(
      screen.queryByTestId('quizlet-clipboard-paste-button'),
    ).toBeNull();

    // Activate a valid synthetic Quizlet link.
    await fireEvent.press(screen.getByTestId('quizlet-link-toggle'));
    await fireEvent.changeText(
      screen.getByTestId('quizlet-url-input'),
      'https://quizlet.com/444555666/genetics-review/?utm_medium=copy',
    );
    expect(screen.getByTestId('quizlet-link-card')).toBeTruthy();

    // Pasted Batch v1 JSON must keep its embedded source and subject.
    const manualBatchJson = JSON.stringify({
      version: 1,
      source: 'manual-companion-genetics.pdf',
      subject: 'Genetics',
      cards: [
        {
          question: 'What enzyme relieves supercoiling ahead of the replication fork?',
          answer: 'Topoisomerase',
          excerpt: 'DNA topoisomerase prevents torsional strain.',
          location: 'Page 11',
          generator: 'companion-v1',
          confidence: 0.95,
          key: 'gen-topo-01',
        },
      ],
    });
    const importPlaceholder =
      'Paste TSV / Quizlet, CSV, Markdown (Term :: Def, **Term**: Def, {{c1::cloze}}, tables, $$equations$$), or Batch v1 JSON…';
    await fireEvent.changeText(
      screen.getByPlaceholderText(importPlaceholder),
      manualBatchJson,
    );
    await waitFor(() => {
      expect(
        screen.getByText(
          /Batch JSON keeps “manual-companion-genetics\.pdf” unless you edit Stable source\./,
        ),
      ).toBeTruthy();
    });
    await fireEvent.press(screen.getByText('Import 1'));
    await waitFor(() => {
      expect(screen.getByTestId('feed-screen')).toBeTruthy();
    });

    const activeDb = mockStudyDbs[mockStudyDbs.length - 1];
    expect(
      activeDb.getAllSync<{ key: string; source: string; subject: string }>(
        'SELECT key, source, subject FROM cards WHERE key = ?',
        ['gen-topo-01'],
      ),
    ).toEqual([
      {
        key: 'gen-topo-01',
        source: 'manual-companion-genetics.pdf',
        subject: 'Genetics',
      },
    ]);

    // Picking a local file clears the Quizlet link and preserves the filename as source.
    await fireEvent.press(screen.getByRole('tab', { name: 'Import' }));
    await fireEvent.press(screen.getByTestId('quizlet-link-toggle'));
    await fireEvent.changeText(
      screen.getByTestId('quizlet-url-input'),
      'https://quizlet.com/444555666/genetics-review/',
    );
    mockVirtualFiles.set(
      'file:///picked/lab-notes.tsv',
      'Term\tDefinition\nLigase\tJoins Okazaki fragments on the lagging strand',
    );
    mockPickDocument.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          uri: 'file:///picked/lab-notes.tsv',
          name: 'lab-notes.tsv',
          mimeType: 'text/tab-separated-values',
        },
      ],
    });
    await fireEvent.press(screen.getByText('Pick file'));
    await waitFor(() => {
      expect(screen.getByText('lab-notes.tsv')).toBeTruthy();
    });
    expect(screen.queryByTestId('quizlet-link-card')).toBeNull();

    await fireEvent.press(screen.getByText('Import 1'));
    await waitFor(() => {
      expect(screen.getByTestId('feed-screen')).toBeTruthy();
    });

    expect(
      activeDb.getAllSync<{ source: string; question: string }>(
        'SELECT source, question FROM cards WHERE source = ?',
        ['lab-notes.tsv'],
      ),
    ).toEqual([
      {
        source: 'lab-notes.tsv',
        question: 'Ligase',
      },
    ]);
    expect(
      activeDb.getAllSync<{ source: string }>(
        'SELECT source FROM cards WHERE source = ?',
        ['quizlet-444555666'],
      ),
    ).toHaveLength(0);

    expect(Linking.openURL).not.toHaveBeenCalled();
    expect(mockClipboardGetString).not.toHaveBeenCalled();
    expect(mockClipboardHasString).not.toHaveBeenCalled();
    expect(mockClipboardGetUrl).not.toHaveBeenCalled();
    expect(mockClipboardHasUrl).not.toHaveBeenCalled();
    expect(mockClipboardGetImage).not.toHaveBeenCalled();
    expect(mockClipboardAddListener).not.toHaveBeenCalled();
  });
});
