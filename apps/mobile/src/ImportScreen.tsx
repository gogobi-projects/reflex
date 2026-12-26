import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  type LayoutChangeEvent,
  Linking,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { File as ExpoFile } from 'expo-file-system';
import {
  analyzeImport,
  type ImportFormat,
  isAllowedImageDataUri,
  makeCardKey,
  normalizeSource,
  stableHash,
} from './parse';
import {
  detectSingleQuizletUrl,
  validateQuizletSetUrl,
} from './quizletLink';
import QuizletLinkCard from './QuizletLinkCard';
import type { Batch, Draft } from './types';

type Props = {
  onImport: (batch: Batch) => void;
  dark: boolean;
};

type MaskRect = { x: number; y: number; width: number; height: number };

const FORMAT_LABELS: Record<ImportFormat, string> = {
  'batch-json': 'Batch v1 JSON',
  tsv: 'TSV / Quizlet',
  csv: 'CSV',
  ssv: 'Semicolon',
  markdown: 'Markdown',
  empty: 'No input',
};

const GENERATOR_LABELS: Record<string, string> = {
  tsv: 'TSV',
  'tsv-reversed': 'TSV ⇄',
  csv: 'CSV',
  'csv-reversed': 'CSV ⇄',
  ssv: 'SSV',
  'ssv-reversed': 'SSV ⇄',
  'batch-v1': 'Batch v1',
  cloze: 'Cloze',
  'cloze-highlight': 'Highlight',
  heading: 'Heading',
  table: 'Table',
  equation: 'Equation',
  'equation-bare': 'Formula',
  'qa-pair': 'Q / A',
  'definition-colon': 'Def ::',
  'definition-bold': 'Bold def',
  'definition-dash': 'Dash def',
  'sentence-definition': 'Definition',
  'sentence-composition': 'Structure',
  'sentence-unit': 'Unit',
  'sentence-cause': 'Cause',
  definition: 'Definition',
  'image-mask': 'Image mask',
};

const SAMPLES: { id: 'tsv' | 'md' | 'json'; label: string; source: string; subject: string; text: string }[] = [
  {
    id: 'tsv',
    label: 'TSV',
    source: 'quizlet-cells.tsv',
    subject: 'Biology',
    text: [
      'Term\tDefinition\tNote',
      'Mitochondria\tGenerates most cellular ATP via oxidative phosphorylation\tDouble membrane',
      'Osmosis\tDiffusion of water across a selectively permeable membrane\tPassive transport',
      'Ribosome\tAssembles proteins by translating mRNA codons\tNo membrane',
    ].join('\n'),
  },
  {
    id: 'md',
    label: 'Markdown',
    source: 'physics-notes.md',
    subject: 'Physics',
    text: [
      '# Mechanics',
      'Inertia :: Resistance of an object to any change in its velocity',
      'The SI unit of force is the {{c1::Newton::N}}.',
      '',
      '| Quantity | Unit |',
      '| --- | --- |',
      '| Force | Newton (N) |',
      '| Energy | Joule (J) |',
      '',
      'Kinetic energy',
      '$$KE = \\frac{1}{2}mv^2$$',
      '',
      '## Key Principles',
      '- Net force equals mass times acceleration',
      '- Momentum is conserved in closed systems',
      '- Energy transforms but is conserved',
    ].join('\n'),
  },
  {
    id: 'json',
    label: 'Batch JSON',
    source: 'portable-deck.json',
    subject: 'Chemistry',
    text: JSON.stringify(
      {
        version: 1,
        source: 'portable-deck.json',
        subject: 'Chemistry',
        cards: [
          {
            question: 'State the ideal gas law',
            answer: 'PV = nRT',
            excerpt: 'Relates pressure, volume, moles, and temperature.',
            location: 'ch:4',
            generator: 'batch-v1',
            confidence: 0.96,
            key: 'chem-ideal-gas-01',
          },
          {
            question: 'What defines an exothermic reaction?',
            answer: 'A reaction that releases heat energy (ΔH < 0).',
            excerpt: 'Thermochemistry overview',
            location: 'ch:5',
            generator: 'batch-v1',
            confidence: 0.93,
            key: 'chem-exothermic-01',
          },
        ],
      },
      null,
      2,
    ),
  },
];

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function getPalette(dark: boolean) {
  return dark
    ? {
        bg: '#111513',
        surface: '#19201C',
        surfaceMuted: '#222A26',
        border: '#2D3832',
        borderStrong: '#3B4A42',
        text: '#F2F6F3',
        textMuted: '#99A89F',
        textSubtle: '#73827A',
        accent: '#90DEBC',
        accentSoft: '#1B362C',
        accentText: '#0D1713',
        danger: '#F29B8E',
        dangerSoft: '#3A211E',
        warning: '#F0C674',
        warningSoft: '#362D18',
        overlay: 'rgba(17, 21, 19, 0.72)',
      }
    : {
        bg: '#F9F8F3',
        surface: '#FFFFFF',
        surfaceMuted: '#F1EFE6',
        border: '#E2DED1',
        borderStrong: '#CFCAB9',
        text: '#1A211D',
        textMuted: '#5C6660',
        textSubtle: '#848C87',
        accent: '#196B52',
        accentSoft: '#E5F2EC',
        accentText: '#FFFFFF',
        danger: '#B43E2F',
        dangerSoft: '#FCECE9',
        warning: '#8A5A10',
        warningSoft: '#FBF2DE',
        overlay: 'rgba(25, 107, 82, 0.28)',
      };
}

async function readPickedText(asset: DocumentPicker.DocumentPickerAsset): Promise<string> {
  const maybeWebFile = (asset as { file?: { text?: () => Promise<string> } }).file;
  if (maybeWebFile && typeof maybeWebFile.text === 'function') {
    return maybeWebFile.text();
  }
  const file = new ExpoFile(asset.uri);
  return file.text();
}

function resolveAllowedImageMime(
  mimeType?: string,
  name?: string,
): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  const m = (mimeType || '').toLowerCase().trim();
  if (m === 'image/jpg') return 'image/jpeg';
  if (m === 'image/png' || m === 'image/jpeg' || m === 'image/webp') return m;
  const lower = (name || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return null;
}

async function readPickedImageDataUri(
  asset: DocumentPicker.DocumentPickerAsset,
): Promise<string> {
  const mime = resolveAllowedImageMime(asset.mimeType, asset.name);
  if (!mime) {
    throw new Error('Only PNG, JPEG, or WebP images are supported for occlusion cards.');
  }
  const maybeWebFile = (asset as { file?: { arrayBuffer?: () => Promise<ArrayBuffer> } }).file;
  if (maybeWebFile && typeof maybeWebFile.arrayBuffer === 'function' && typeof btoa === 'function') {
    const bytes = new Uint8Array(await maybeWebFile.arrayBuffer());
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    const dataUri = `data:${mime};base64,${btoa(binary)}`;
    if (!isAllowedImageDataUri(dataUri)) {
      throw new Error('Image could not be encoded as a valid base64 data URI.');
    }
    return dataUri;
  }
  const b64 = (await new ExpoFile(asset.uri).base64()).replace(/\s+/g, '');
  const dataUri = `data:${mime};base64,${b64}`;
  if (!isAllowedImageDataUri(dataUri)) {
    throw new Error('Image could not be encoded as a valid base64 data URI.');
  }
  return dataUri;
}

export default function ImportScreen({ onImport, dark }: Props) {
  const c = useMemo(() => getPalette(dark), [dark]);

  const [subject, setSubject] = useState('');
  const [subjectEdited, setSubjectEdited] = useState(false);
  const [source, setSource] = useState('');
  const [sourceEdited, setSourceEdited] = useState(false);
  const [text, setText] = useState('');
  const [pickedFileName, setPickedFileName] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reverse, setReverse] = useState(false);
  const [archiveMissing, setArchiveMissing] = useState(false);
  const [excludedKeys, setExcludedKeys] = useState<Record<string, boolean>>({});
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [importedNotice, setImportedNotice] = useState<string | null>(null);

  // Quizlet link-assisted import state (no scraping/fetching; user-directed open only)
  const [showQuizletPanel, setShowQuizletPanel] = useState(false);
  const [quizletUrlInput, setQuizletUrlInput] = useState('');
  const [quizletRouteNotice, setQuizletRouteNotice] = useState<string | null>(null);
  const [quizletOpenError, setQuizletOpenError] = useState<string | null>(null);
  const [openingQuizlet, setOpeningQuizlet] = useState(false);

  const pasteButtonAvailable = Clipboard.isPasteButtonAvailable === true;

  const quizletValidation = useMemo(
    () => (quizletUrlInput.trim().length > 0 ? validateQuizletSetUrl(quizletUrlInput) : null),
    [quizletUrlInput],
  );
  const linkedQuizlet = quizletValidation && quizletValidation.ok ? quizletValidation : null;
  const quizletValidationError =
    quizletValidation && !quizletValidation.ok ? quizletValidation.error : null;

  // Manual image mask builder state
  const [showMaskBuilder, setShowMaskBuilder] = useState(false);
  const [manualImageCards, setManualImageCards] = useState<Draft[]>([]);
  const [maskImageUri, setMaskImageUri] = useState<string | null>(null);
  const [maskImageName, setMaskImageName] = useState<string | null>(null);
  const [maskPrompt, setMaskPrompt] = useState('');
  const [maskAnswer, setMaskAnswer] = useState('');
  const [maskExplanation, setMaskExplanation] = useState('');
  const [maskRect, setMaskRect] = useState<MaskRect>({ x: 0.25, y: 0.3, width: 0.5, height: 0.24 });
  const [isDraggingMask, setIsDraggingMask] = useState(false);
  const canvasSizeRef = useRef({ width: 1, height: 1 });
  const dragStartRef = useRef({ x: 0, y: 0 });

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (evt) => {
          setIsDraggingMask(true);
          const { locationX, locationY } = evt.nativeEvent;
          const w = Math.max(1, canvasSizeRef.current.width);
          const h = Math.max(1, canvasSizeRef.current.height);
          const nx = clamp01(locationX / w);
          const ny = clamp01(locationY / h);
          dragStartRef.current = { x: nx, y: ny };
          setMaskRect({ x: nx, y: ny, width: 0.04, height: 0.04 });
        },
        onPanResponderMove: (evt) => {
          const { locationX, locationY } = evt.nativeEvent;
          const w = Math.max(1, canvasSizeRef.current.width);
          const h = Math.max(1, canvasSizeRef.current.height);
          const curX = clamp01(locationX / w);
          const curY = clamp01(locationY / h);
          const start = dragStartRef.current;
          const x = Math.min(start.x, curX);
          const y = Math.min(start.y, curY);
          const width = Math.max(0.04, Math.min(1 - x, Math.abs(curX - start.x)));
          const height = Math.max(0.04, Math.min(1 - y, Math.abs(curY - start.y)));
          setMaskRect({
            x: Number(x.toFixed(3)),
            y: Number(y.toFixed(3)),
            width: Number(width.toFixed(3)),
            height: Number(height.toFixed(3)),
          });
        },
        onPanResponderRelease: () => setIsDraggingMask(false),
        onPanResponderTerminate: () => setIsDraggingMask(false),
      }),
    [],
  );

  const trimmedSource = source.trim();
  const trimmedSubject = subject.trim();
  const autoPasteSource = useMemo(() => {
    const normalized = text.normalize('NFC').trim();
    if (!normalized) return 'paste';
    return `paste-${stableHash(normalized)}`;
  }, [text]);

  const fallbackSource = pickedFileName
    ? normalizeSource(pickedFileName)
    : linkedQuizlet
      ? linkedQuizlet.source
      : autoPasteSource;
  const sourceOverride = sourceEdited && trimmedSource ? trimmedSource : '';
  const subjectOverride = subjectEdited && trimmedSubject ? trimmedSubject : '';

  const analysis = useMemo(
    () =>
      analyzeImport(text, sourceOverride, subjectOverride, reverse, {
        fallbackSource,
        fallbackSubject: 'General',
      }),
    [text, sourceOverride, subjectOverride, reverse, fallbackSource],
  );

  const effectiveSource = analysis.batch.source;
  const effectiveSubject = analysis.batch.subject;

  const isGenericPasteSource = effectiveSource.toLowerCase() === 'paste';
  const hasJsonIdentity = analysis.format === 'batch-json' && !analysis.error;
  const hasQuizletIdentity = linkedQuizlet !== null && !pickedFileName && !hasJsonIdentity;
  const isDefaultPasteSource =
    !sourceEdited && !pickedFileName && !hasJsonIdentity && !hasQuizletIdentity;
  const isArchiveDisabled = isDefaultPasteSource || isGenericPasteSource;
  const shouldArchiveMissing = archiveMissing && !isArchiveDisabled;

  const allCards = useMemo(() => {
    const manualAdjusted = manualImageCards.map((card) =>
      reverse
        ? {
            ...card,
            question: card.answer,
            answer: card.question,
            key: card.key.endsWith(':rev') ? card.key : `${card.key}:rev`,
          }
        : card,
    );
    return [...manualAdjusted, ...analysis.batch.cards];
  }, [analysis.batch.cards, manualImageCards, reverse]);

  const selectedCards = useMemo(
    () => allCards.filter((card) => !excludedKeys[card.key]),
    [allCards, excludedKeys],
  );

  const canImport = selectedCards.length > 0 && !analysis.error;

  const handlePickFile = async () => {
    setFileError(null);
    setImportedNotice(null);
    setPicking(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        multiple: false,
        type: ['text/*', 'application/json', 'text/csv', 'text/tab-separated-values', '*/*'],
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      const content = await readPickedText(asset);
      const nextFileName = normalizeSource(asset.name || 'imported-file');
      setText(content);
      setPickedFileName(nextFileName);
      setQuizletUrlInput('');
      setQuizletRouteNotice(null);
      setQuizletOpenError(null);
      setShowQuizletPanel(false);
      setExcludedKeys({});
      setExpandedKeys({});
      setArchiveMissing(false);
      // Do not overwrite Batch JSON's embedded source/subject unless the user edits them.
      if (!sourceEdited) {
        setSource('');
      }
      if (!subjectEdited) {
        setSubject('');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not read selected file.';
      setFileError(msg);
    } finally {
      setPicking(false);
    }
  };

  const handlePickMaskImage = async () => {
    setFileError(null);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        multiple: false,
        type: ['image/png', 'image/jpeg', 'image/webp'],
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      const dataUri = await readPickedImageDataUri(asset);
      setMaskImageUri(dataUri);
      setMaskImageName(asset.name || 'diagram.jpg');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not pick or encode image.';
      setFileError(msg);
    }
  };

  const handleAddMaskCard = () => {
    if (!maskImageUri || !isAllowedImageDataUri(maskImageUri) || !maskPrompt.trim() || !maskAnswer.trim()) return;
    const q = maskPrompt.trim();
    const a = maskAnswer.trim();
    const draft: Draft = {
      question: q,
      answer: a,
      excerpt: `Image occlusion: ${maskImageName || 'image'}`,
      location: `image:${maskImageName || manualImageCards.length + 1}`,
      generator: 'image-mask',
      confidence: 0.94,
      key: makeCardKey(q, `${effectiveSource}:${maskImageName || 'img'}`),
      image: maskImageUri,
      mask: { ...maskRect },
    };
    if (maskExplanation.trim()) {
      draft.explanation = maskExplanation.trim();
    }
    setManualImageCards((prev) => {
      const withoutDup = prev.filter((item) => item.key !== draft.key);
      return [...withoutDup, draft];
    });
    setMaskPrompt('');
    setMaskAnswer('');
    setMaskExplanation('');
    setImportedNotice(null);
  };

  const handleChangeQuizletUrl = (val: string) => {
    const nextValidation = val.trim().length > 0 ? validateQuizletSetUrl(val) : null;
    const prevSetId = linkedQuizlet?.setId ?? null;
    const nextSetId = nextValidation && nextValidation.ok ? nextValidation.setId : null;
    if (prevSetId !== nextSetId) {
      setArchiveMissing(false);
      setExcludedKeys({});
      setExpandedKeys({});
    }
    setQuizletUrlInput(val);
    setQuizletRouteNotice(null);
    setQuizletOpenError(null);
    setImportedNotice(null);
  };

  const handleClearQuizletLink = () => {
    setQuizletUrlInput('');
    setQuizletRouteNotice(null);
    setQuizletOpenError(null);
    setPickedFileName(null);
    setArchiveMissing(false);
    setExcludedKeys({});
    setExpandedKeys({});
    setImportedNotice(null);
  };

  const handleOpenQuizletBrowser = async () => {
    if (!linkedQuizlet || openingQuizlet) return;
    setQuizletOpenError(null);
    setOpeningQuizlet(true);
    try {
      await Linking.openURL(linkedQuizlet.canonicalUrl);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? `Could not open Quizlet link: ${err.message}`
          : 'Could not open the Quizlet link in a browser.';
      setQuizletOpenError(msg);
    } finally {
      setOpeningQuizlet(false);
    }
  };

  const handleContentChange = (val: string, options?: { fromPasteButton?: boolean }) => {
    const detected = detectSingleQuizletUrl(val);
    if (detected) {
      // Never treat a standalone valid Quizlet set URL as flashcard content.
      setText('');
      setQuizletUrlInput(val.trim());
      setShowQuizletPanel(true);
      setQuizletRouteNotice(
        'Detected a Quizlet set link and moved it here instead of importing the URL as cards.',
      );
      setQuizletOpenError(null);
      setPickedFileName(null);
      setFileError(null);
      setArchiveMissing(false);
      setExcludedKeys({});
      setExpandedKeys({});
      setImportedNotice(null);
      return;
    }

    if (options?.fromPasteButton || val.trim().length === 0) {
      setPickedFileName(null);
    }
    if (val.trim().length === 0) {
      setArchiveMissing(false);
    }
    setText(val);
    setFileError(null);
    setExcludedKeys({});
    setExpandedKeys({});
    setImportedNotice(null);
  };

  const handleNativePaste = (payload: Clipboard.PasteEventPayload) => {
    if (payload.type !== 'text') {
      setFileError('Clipboard did not contain plain text to paste.');
      return;
    }
    if (!payload.text.trim()) {
      setFileError('Clipboard did not contain plain text to paste.');
      return;
    }
    handleContentChange(payload.text, { fromPasteButton: true });
  };

  const handleApplySample = (sample: (typeof SAMPLES)[number]) => {
    setText(sample.text);
    if (sample.id === 'json') {
      // Preserve embedded Batch v1 JSON source and subject by default.
      setSource('');
      setSourceEdited(false);
      setSubject('');
      setSubjectEdited(false);
    } else {
      setSource(sample.source);
      setSourceEdited(true);
      setSubject(sample.subject);
      setSubjectEdited(true);
    }
    setPickedFileName(null);
    setQuizletUrlInput('');
    setQuizletRouteNotice(null);
    setQuizletOpenError(null);
    setShowQuizletPanel(false);
    setFileError(null);
    setArchiveMissing(false);
    setExcludedKeys({});
    setExpandedKeys({});
    setImportedNotice(null);
  };

  const handleClear = () => {
    setText('');
    setPickedFileName(null);
    setQuizletUrlInput('');
    setQuizletRouteNotice(null);
    setQuizletOpenError(null);
    setShowQuizletPanel(false);
    setFileError(null);
    setArchiveMissing(false);
    setExcludedKeys({});
    setExpandedKeys({});
    setManualImageCards([]);
    setImportedNotice(null);
    if (!sourceEdited) setSource('');
    if (!subjectEdited) setSubject('');
  };

  const handleToggleCard = (key: string) => {
    setImportedNotice(null);
    setExcludedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleToggleExpand = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleImportPress = () => {
    if (!canImport || analysis.error) {
      setImportedNotice(null);
      return;
    }
    setFileError(null);
    const finalSource = effectiveSource;
    const finalSubject = effectiveSubject;
    const batch: Batch = {
      version: 1,
      source: finalSource,
      subject: finalSubject,
      cards: selectedCards,
    };
    if (shouldArchiveMissing) {
      batch.complete = true;
    }
    try {
      onImport(batch);
      setImportedNotice(
        shouldArchiveMissing
          ? `Imported ${batch.cards.length} card${batch.cards.length === 1 ? '' : 's'} into ${finalSubject} and archived missing cards from "${finalSource}".`
          : `Merged ${batch.cards.length} card${batch.cards.length === 1 ? '' : 's'} into "${finalSource}" (${finalSubject}).`,
      );
    } catch (err) {
      setImportedNotice(null);
      const msg = err instanceof Error ? err.message : 'Import failed. Check your input and try again.';
      setFileError(msg);
    }
  };

  const allSelected = allCards.length > 0 && selectedCards.length === allCards.length;

  const handleToggleAll = () => {
    if (allSelected) {
      const next: Record<string, boolean> = {};
      for (const card of allCards) next[card.key] = true;
      setExcludedKeys(next);
    } else {
      setExcludedKeys({});
    }
  };

  const handleCanvasLayout = (evt: LayoutChangeEvent) => {
    const { width, height } = evt.nativeEvent.layout;
    canvasSizeRef.current = { width: Math.max(1, width), height: Math.max(1, height) };
  };

  const confidenceColor = (confidence: number) => {
    if (confidence >= 0.85) return { bg: c.accentSoft, fg: c.accent };
    if (confidence >= 0.68) return { bg: c.surfaceMuted, fg: c.textMuted };
    return { bg: c.warningSoft, fg: c.warning };
  };

  return (
    <View style={[styles.root, { backgroundColor: c.bg }]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        scrollEnabled={!isDraggingMask}
      >
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Text style={[styles.title, { color: c.text }]}>Import</Text>
            <Text style={[styles.subtitle, { color: c.textMuted }]}>
              Paste, pick a file, or mask an image · runs offline
            </Text>
          </View>
          {analysis.format !== 'empty' && (
            <View style={[styles.formatPill, { backgroundColor: c.accentSoft, borderColor: c.accent }]}>
              <Text style={[styles.formatPillText, { color: c.accent }]}>
                {FORMAT_LABELS[analysis.format]}
              </Text>
            </View>
          )}
        </View>

        {/* Success banner */}
        {importedNotice && !analysis.error && !fileError && (
          <View style={[styles.banner, { backgroundColor: c.accentSoft, borderColor: c.accent }]}>
            <Ionicons name="checkmark-circle" size={18} color={c.accent} />
            <Text style={[styles.bannerText, { color: c.accent }]}>{importedNotice}</Text>
            <Pressable onPress={handleClear} hitSlop={8}>
              <Text style={[styles.bannerAction, { color: c.accent }]}>Clear</Text>
            </Pressable>
          </View>
        )}

        {/* Subject & Stable Source */}
        <View style={[styles.card, { backgroundColor: c.surface, borderColor: c.border }]}>
          <View style={styles.rowGap}>
            <View style={styles.fieldCol}>
              <Text style={[styles.label, { color: c.textMuted }]}>
                Subject{hasJsonIdentity && !subjectEdited ? ' (from JSON)' : ''}
              </Text>
              <TextInput
                value={subject}
                onChangeText={(val) => {
                  setSubject(val);
                  setSubjectEdited(val.trim().length > 0);
                  setImportedNotice(null);
                }}
                placeholder={effectiveSubject}
                placeholderTextColor={c.textSubtle}
                style={[
                  styles.input,
                  { backgroundColor: c.bg, borderColor: c.border, color: c.text },
                ]}
              />
            </View>
            <View style={styles.fieldCol}>
              <Text style={[styles.label, { color: c.textMuted }]}>
                Stable source
                {hasJsonIdentity && !sourceEdited
                  ? ' (from JSON)'
                  : hasQuizletIdentity && !sourceEdited
                    ? ' (from Quizlet link)'
                    : ''}
              </Text>
              <TextInput
                value={source}
                onChangeText={(val) => {
                  setSource(val);
                  const nextTrimmed = val.trim();
                  setSourceEdited(nextTrimmed.length > 0);
                  setExcludedKeys({});
                  setExpandedKeys({});
                  setImportedNotice(null);
                  if (!nextTrimmed || nextTrimmed.toLowerCase() === 'paste') {
                    setArchiveMissing(false);
                  }
                }}
                placeholder={effectiveSource}
                placeholderTextColor={c.textSubtle}
                autoCapitalize="none"
                autoCorrect={false}
                style={[
                  styles.input,
                  { backgroundColor: c.bg, borderColor: isGenericPasteSource ? c.warning : c.border, color: c.text },
                ]}
              />
            </View>
          </View>
          <View style={styles.hintRow}>
            <Ionicons
              name={isGenericPasteSource ? 'alert-circle-outline' : 'git-merge-outline'}
              size={13}
              color={isGenericPasteSource ? c.warning : c.textSubtle}
            />
            <Text style={[styles.hintText, { color: isGenericPasteSource ? c.warning : c.textSubtle }]}>
              {isGenericPasteSource
                ? 'Generic "paste" is too broad for archival — enter a unique source name per deck. Imports still merge safely.'
                : shouldArchiveMissing
                  ? `Will merge updates and archive cards from “${effectiveSource}” missing from this import.`
                  : isDefaultPasteSource
                    ? 'Imports merge by default: adds new cards and updates matching keys without archiving prior cards. Name a source to enable archiving.'
                    : `Imports merge by default: adds new cards and updates matching keys in “${effectiveSource}” without archiving missing cards.`}
            </Text>
          </View>
        </View>

        {/* Quizlet Link-Assisted Import */}
        {showQuizletPanel && (
          <QuizletLinkCard
            palette={c}
            urlInput={quizletUrlInput}
            onChangeUrl={handleChangeQuizletUrl}
            linked={linkedQuizlet}
            validationError={quizletValidationError}
            routeNotice={quizletRouteNotice}
            openError={quizletOpenError}
            openingBrowser={openingQuizlet}
            onOpenBrowser={handleOpenQuizletBrowser}
            onClearLink={handleClearQuizletLink}
            effectiveSource={effectiveSource}
            sourceEdited={sourceEdited}
            hasJsonIdentity={hasJsonIdentity}
            pasteButtonAvailable={pasteButtonAvailable}
          />
        )}

        {/* Input Panel */}
        <View style={[styles.card, { backgroundColor: c.surface, borderColor: c.border }]}>
          <View style={styles.inputToolbar}>
            <View style={styles.primaryActions}>
              <Pressable
                onPress={handlePickFile}
                disabled={picking}
                style={({ pressed }) => [
                  styles.pickBtn,
                  {
                    backgroundColor: c.accentSoft,
                    borderColor: c.accent,
                    opacity: pressed || picking ? 0.8 : 1,
                  },
                ]}
              >
                {picking ? (
                  <ActivityIndicator size="small" color={c.accent} />
                ) : (
                  <Ionicons name="document-text-outline" size={16} color={c.accent} />
                )}
                <Text style={[styles.pickBtnText, { color: c.accent }]}>Pick file</Text>
              </Pressable>

              {pasteButtonAvailable && (
                <Clipboard.ClipboardPasteButton
                  testID="quizlet-clipboard-paste-button"
                  accessibilityLabel="Paste exported cards"
                  acceptedContentTypes={['plain-text']}
                  cornerStyle="capsule"
                  displayMode="iconAndLabel"
                  backgroundColor={c.accent}
                  foregroundColor={c.accentText}
                  onPress={handleNativePaste}
                  style={styles.nativePasteBtn}
                />
              )}

              <Pressable
                testID="quizlet-link-toggle"
                onPress={() => setShowQuizletPanel((prev) => !prev)}
                accessibilityRole="button"
                accessibilityLabel="Quizlet link"
                accessibilityState={{ expanded: showQuizletPanel }}
                style={({ pressed }) => [
                  styles.quizletToggleBtn,
                  {
                    backgroundColor: showQuizletPanel || linkedQuizlet ? c.accentSoft : c.surfaceMuted,
                    borderColor: showQuizletPanel || linkedQuizlet ? c.accent : c.border,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Ionicons
                  name="link-outline"
                  size={15}
                  color={showQuizletPanel || linkedQuizlet ? c.accent : c.textMuted}
                />
                <Text
                  style={[
                    styles.pickBtnText,
                    { color: showQuizletPanel || linkedQuizlet ? c.accent : c.textMuted },
                  ]}
                >
                  Quizlet link
                </Text>
              </Pressable>
            </View>

            <View style={styles.sampleRow}>
              {SAMPLES.map((sample) => (
                <Pressable
                  key={sample.id}
                  onPress={() => handleApplySample(sample)}
                  style={({ pressed }) => [
                    styles.sampleChip,
                    {
                      backgroundColor: c.surfaceMuted,
                      borderColor: c.border,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.sampleChipText, { color: c.textMuted }]}>
                    {sample.label}
                  </Text>
                </Pressable>
              ))}
              {(text.length > 0 || manualImageCards.length > 0 || quizletUrlInput.length > 0 || pickedFileName !== null) && (
                <Pressable onPress={handleClear} hitSlop={8} style={styles.clearIconBtn} accessibilityRole="button" accessibilityLabel="Clear import">
                  <Ionicons name="trash-outline" size={16} color={c.textMuted} />
                </Pressable>
              )}
            </View>
          </View>

          {pickedFileName && (
            <View style={[styles.fileChip, { backgroundColor: c.surfaceMuted, borderColor: c.border }]}>
              <Ionicons name="attach-outline" size={14} color={c.textMuted} />
              <Text style={[styles.fileChipText, { color: c.text }]} numberOfLines={1}>
                {pickedFileName}
              </Text>
              <Text style={[styles.fileChipMeta, { color: c.textSubtle }]}>
                {text.length.toLocaleString()} chars
              </Text>
            </View>
          )}

          {fileError && (
            <View style={[styles.inlineError, { backgroundColor: c.dangerSoft, borderColor: c.danger }]}>
              <Ionicons name="alert-circle-outline" size={15} color={c.danger} />
              <Text style={[styles.inlineErrorText, { color: c.danger }]}>{fileError}</Text>
            </View>
          )}

          <TextInput
            value={text}
            onChangeText={(val) => handleContentChange(val)}
            placeholder={
              'Paste TSV / Quizlet, CSV, Markdown (Term :: Def, **Term**: Def, {{c1::cloze}}, tables, $$equations$$), or Batch v1 JSON…'
            }
            placeholderTextColor={c.textSubtle}
            multiline
            textAlignVertical="top"
            autoCapitalize="none"
            autoCorrect={false}
            style={[
              styles.textArea,
              {
                backgroundColor: c.bg,
                borderColor: c.border,
                color: c.text,
              },
            ]}
          />

          {/* Reverse & Image Mask Controls */}
          <View style={[styles.optionsRow, { borderTopColor: c.border }]}>
            <View style={styles.optionToggle}>
              <Ionicons name="swap-horizontal-outline" size={16} color={c.textMuted} />
              <Text style={[styles.optionLabel, { color: c.text }]}>Reverse cards</Text>
              <Switch
                value={reverse}
                onValueChange={(val) => {
                  setReverse(val);
                  setExcludedKeys({});
                  setExpandedKeys({});
                  setImportedNotice(null);
                }}
                trackColor={{ false: c.borderStrong, true: c.accent }}
                thumbColor={dark ? '#0D1713' : '#FFFFFF'}
              />
            </View>

            <Pressable
              onPress={() => setShowMaskBuilder((prev) => !prev)}
              style={[
                styles.maskToggleBtn,
                {
                  backgroundColor: showMaskBuilder ? c.accentSoft : c.surfaceMuted,
                  borderColor: showMaskBuilder ? c.accent : c.border,
                },
              ]}
            >
              <Ionicons
                name="scan-outline"
                size={15}
                color={showMaskBuilder ? c.accent : c.textMuted}
              />
              <Text
                style={[
                  styles.maskToggleText,
                  { color: showMaskBuilder ? c.accent : c.textMuted },
                ]}
              >
                Image mask{manualImageCards.length > 0 ? ` (${manualImageCards.length})` : ''}
              </Text>
            </Pressable>
          </View>

          {/* Opt-in Archive Missing Cards */}
          <View
            style={[
              styles.archiveRow,
              {
                borderTopColor: c.border,
                backgroundColor: shouldArchiveMissing ? c.warningSoft : 'transparent',
                opacity: isArchiveDisabled ? 0.6 : 1,
              },
            ]}
          >
            <View style={styles.archiveCopy}>
              <View style={styles.optionToggle}>
                <Ionicons
                  name="archive-outline"
                  size={16}
                  color={shouldArchiveMissing ? c.warning : c.textMuted}
                />
                <Text
                  style={[
                    styles.optionLabel,
                    { color: shouldArchiveMissing ? c.warning : c.text },
                  ]}
                >
                  Archive missing cards
                </Text>
              </View>
              <Text style={[styles.archiveHint, { color: c.textSubtle }]}>
                {isArchiveDisabled
                  ? 'Disabled for default paste. Set a stable source name to scope archival.'
                  : shouldArchiveMissing
                    ? `Enabled for source “${effectiveSource}” only — unselected or omitted cards from this source will be archived.`
                    : `Off (merge mode) for source “${effectiveSource}”. Existing cards not in this import stay active.`}
              </Text>
            </View>
            <Switch
              value={shouldArchiveMissing}
              onValueChange={(val) => {
                if (isArchiveDisabled) return;
                setArchiveMissing(val);
                setImportedNotice(null);
              }}
              disabled={isArchiveDisabled}
              trackColor={{ false: c.borderStrong, true: c.warning }}
              thumbColor={dark ? '#0D1713' : '#FFFFFF'}
              accessibilityLabel="Archive missing cards"
              accessibilityHint={
                isArchiveDisabled
                  ? 'Enter a named stable source to enable archiving missing cards'
                  : `When on, marks this import complete for source ${effectiveSource}`
              }
            />
          </View>
        </View>

        {/* Manual Image Occlusion Builder */}
        {showMaskBuilder && (
          <View style={[styles.card, { backgroundColor: c.surface, borderColor: c.border }]}>
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: c.text }]}>Image occlusion card</Text>
              <Pressable
                onPress={handlePickMaskImage}
                style={[styles.pickBtn, { backgroundColor: c.surfaceMuted, borderColor: c.border }]}
              >
                <Ionicons name="image-outline" size={15} color={c.text} />
                <Text style={[styles.pickBtnText, { color: c.text }]}>
                  {maskImageUri ? 'Replace image' : 'Choose image'}
                </Text>
              </Pressable>
            </View>

            {maskImageUri && isAllowedImageDataUri(maskImageUri) ? (
              <>
                <Text style={[styles.hintText, { color: c.textMuted, marginBottom: 8 }]}>
                  Drag across the image to hide the label or structure you want to recall.
                </Text>
                <View
                  onLayout={handleCanvasLayout}
                  {...panResponder.panHandlers}
                  style={[styles.maskCanvas, { backgroundColor: c.bg, borderColor: c.borderStrong }]}
                >
                  <Image
                    source={{ uri: maskImageUri }}
                    resizeMode="contain"
                    style={styles.maskImage}
                  />
                  <View
                    pointerEvents="none"
                    style={[
                      styles.maskOverlayBox,
                      {
                        left: `${maskRect.x * 100}%`,
                        top: `${maskRect.y * 100}%`,
                        width: `${maskRect.width * 100}%`,
                        height: `${maskRect.height * 100}%`,
                        backgroundColor: c.overlay,
                        borderColor: c.accent,
                      },
                    ]}
                  />
                </View>
                <View style={styles.maskMetaRow}>
                  <Text style={[styles.maskCoords, { color: c.textSubtle }]}>
                    mask: {maskRect.x.toFixed(2)}, {maskRect.y.toFixed(2)} ·{' '}
                    {maskRect.width.toFixed(2)}×{maskRect.height.toFixed(2)}
                  </Text>
                  <Pressable
                    onPress={() => setMaskRect({ x: 0.25, y: 0.3, width: 0.5, height: 0.24 })}
                    hitSlop={6}
                  >
                    <Text style={[styles.linkText, { color: c.accent }]}>Reset box</Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <Pressable
                onPress={handlePickMaskImage}
                style={[styles.emptyMaskDrop, { backgroundColor: c.bg, borderColor: c.borderStrong }]}
              >
                <Ionicons name="image-outline" size={26} color={c.textSubtle} />
                <Text style={[styles.emptyMaskText, { color: c.textMuted }]}>
                  Tap to pick a diagram or photo
                </Text>
              </Pressable>
            )}

            <View style={styles.stackGap}>
              <TextInput
                value={maskPrompt}
                onChangeText={setMaskPrompt}
                placeholder="Prompt (e.g. Identify the masked chamber)"
                placeholderTextColor={c.textSubtle}
                style={[styles.input, { backgroundColor: c.bg, borderColor: c.border, color: c.text }]}
              />
              <TextInput
                value={maskAnswer}
                onChangeText={setMaskAnswer}
                placeholder="Hidden answer (e.g. Left ventricle)"
                placeholderTextColor={c.textSubtle}
                style={[styles.input, { backgroundColor: c.bg, borderColor: c.border, color: c.text }]}
              />
              <TextInput
                value={maskExplanation}
                onChangeText={setMaskExplanation}
                placeholder="Explanation (optional)"
                placeholderTextColor={c.textSubtle}
                style={[styles.input, { backgroundColor: c.bg, borderColor: c.border, color: c.text }]}
              />
              <Pressable
                onPress={handleAddMaskCard}
                disabled={!maskImageUri || !maskPrompt.trim() || !maskAnswer.trim()}
                style={[
                  styles.addMaskBtn,
                  {
                    backgroundColor:
                      maskImageUri && maskPrompt.trim() && maskAnswer.trim()
                        ? c.accent
                        : c.surfaceMuted,
                  },
                ]}
              >
                <Ionicons
                  name="add-circle-outline"
                  size={17}
                  color={
                    maskImageUri && maskPrompt.trim() && maskAnswer.trim()
                      ? c.accentText
                      : c.textSubtle
                  }
                />
                <Text
                  style={[
                    styles.addMaskBtnText,
                    {
                      color:
                        maskImageUri && maskPrompt.trim() && maskAnswer.trim()
                          ? c.accentText
                          : c.textSubtle,
                    },
                  ]}
                >
                  Add image card to preview
                </Text>
              </Pressable>
            </View>
          </View>
        )}

        {/* Validation Error or Quality Summary */}
        {analysis.error ? (
          <View style={[styles.card, { backgroundColor: c.dangerSoft, borderColor: c.danger }]}>
            <View style={styles.errorHeader}>
              <Ionicons name="warning-outline" size={18} color={c.danger} />
              <Text style={[styles.errorTitle, { color: c.danger }]}>Batch v1 validation failed</Text>
            </View>
            <Text style={[styles.errorBody, { color: c.danger }]}>{analysis.error}</Text>
          </View>
        ) : (
          (allCards.length > 0 || analysis.duplicates > 0 || analysis.filtered > 0 || analysis.warnings.length > 0) && (
            <View style={[styles.summaryCard, { backgroundColor: c.surface, borderColor: c.border }]}>
              <View style={styles.statsRow}>
                <View style={[styles.statPill, { backgroundColor: c.accentSoft }]}>
                  <Text style={[styles.statValue, { color: c.accent }]}>{selectedCards.length}</Text>
                  <Text style={[styles.statLabel, { color: c.accent }]}>selected</Text>
                </View>
                {analysis.duplicates > 0 && (
                  <View style={[styles.statPill, { backgroundColor: c.surfaceMuted }]}>
                    <Text style={[styles.statValue, { color: c.text }]}>{analysis.duplicates}</Text>
                    <Text style={[styles.statLabel, { color: c.textMuted }]}>dupes skipped</Text>
                  </View>
                )}
                {analysis.filtered > 0 && (
                  <View style={[styles.statPill, { backgroundColor: c.warningSoft }]}>
                    <Text style={[styles.statValue, { color: c.warning }]}>{analysis.filtered}</Text>
                    <Text style={[styles.statLabel, { color: c.warning }]}>filtered</Text>
                  </View>
                )}
              </View>
              {analysis.warnings.map((warning, idx) => (
                <Text key={idx} style={[styles.warningLine, { color: c.textMuted }]}>
                  • {warning}
                </Text>
              ))}
            </View>
          )
        )}

        {/* Preview List */}
        {allCards.length > 0 && !analysis.error && (
          <View style={styles.previewSection}>
            <View style={styles.previewHeader}>
              <View style={styles.previewTitleWrap}>
                <Text style={[styles.sectionTitle, { color: c.text }]}>
                  All {allCards.length} card{allCards.length === 1 ? '' : 's'} previewed
                </Text>
                <Text style={[styles.previewHint, { color: c.textSubtle }]}>
                  Tap checkbox to include · tap card for details
                </Text>
              </View>
              {allCards.length > 1 && (
                <Pressable onPress={handleToggleAll} hitSlop={8}>
                  <Text style={[styles.linkText, { color: c.accent }]}>
                    {allSelected ? 'Select none' : 'Select all'}
                  </Text>
                </Pressable>
              )}
            </View>

            {allCards.map((card) => {
              const excluded = Boolean(excludedKeys[card.key]);
              const expanded = Boolean(expandedKeys[card.key]);
              const confTone = confidenceColor(card.confidence);
              const genLabel = GENERATOR_LABELS[card.generator] || card.generator;

              return (
                <View
                  key={card.key}
                  style={[
                    styles.previewCard,
                    {
                      backgroundColor: c.surface,
                      borderColor: excluded ? c.border : c.borderStrong,
                      opacity: excluded ? 0.52 : 1,
                    },
                  ]}
                >
                  <View style={styles.previewTopRow}>
                    <Pressable
                      onPress={() => handleToggleCard(card.key)}
                      hitSlop={8}
                      style={styles.checkBtn}
                    >
                      <Ionicons
                        name={excluded ? 'square-outline' : 'checkbox'}
                        size={20}
                        color={excluded ? c.textSubtle : c.accent}
                      />
                    </Pressable>

                    <Pressable
                      onPress={() => handleToggleExpand(card.key)}
                      style={styles.previewBody}
                    >
                      <View style={styles.badgeRow}>
                        <View style={[styles.badge, { backgroundColor: c.surfaceMuted }]}>
                          <Text style={[styles.badgeText, { color: c.textMuted }]}>{genLabel}</Text>
                        </View>
                        <View style={[styles.badge, { backgroundColor: confTone.bg }]}>
                          <Text style={[styles.badgeText, { color: confTone.fg }]}>
                            {Math.round(card.confidence * 100)}%
                          </Text>
                        </View>
                        <Text
                          style={[styles.locationText, { color: c.textSubtle }]}
                          numberOfLines={1}
                        >
                          {card.location}
                        </Text>
                      </View>

                      <Text style={[styles.cardQuestion, { color: c.text }]}>{card.question}</Text>
                      <View style={[styles.answerDivider, { backgroundColor: c.border }]} />
                      <Text style={[styles.cardAnswer, { color: c.textMuted }]}>{card.answer}</Text>

                      {card.image && isAllowedImageDataUri(card.image) && card.mask && (
                        <View
                          style={[
                            styles.thumbFrame,
                            { backgroundColor: c.bg, borderColor: c.border },
                          ]}
                        >
                          <Image
                            source={{ uri: card.image }}
                            resizeMode="contain"
                            style={styles.thumbImg}
                          />
                          <View
                            style={[
                              styles.maskOverlayBox,
                              {
                                left: `${card.mask.x * 100}%`,
                                top: `${card.mask.y * 100}%`,
                                width: `${card.mask.width * 100}%`,
                                height: `${card.mask.height * 100}%`,
                                backgroundColor: c.overlay,
                                borderColor: c.accent,
                              },
                            ]}
                          />
                        </View>
                      )}

                      {expanded && (
                        <View style={[styles.expandedBox, { backgroundColor: c.bg, borderColor: c.border }]}>
                          {card.explanation && (
                            <Text style={[styles.detailText, { color: c.text }]}>
                              <Text style={styles.detailLabel}>Note: </Text>
                              {card.explanation}
                            </Text>
                          )}
                          <Text style={[styles.detailText, { color: c.textMuted }]}>
                            <Text style={styles.detailLabel}>Excerpt: </Text>
                            {card.excerpt}
                          </Text>
                          <Text style={[styles.keyText, { color: c.textSubtle }]}>
                            key: {card.key}
                          </Text>
                        </View>
                      )}
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </View>
        )}

        {/* Empty gentle state */}
        {allCards.length === 0 && !analysis.error && analysis.format === 'empty' && (
          <View style={[styles.emptyState, { borderColor: c.border }]}>
            <Ionicons name="sparkles-outline" size={22} color={c.accent} />
            <Text style={[styles.emptyTitle, { color: c.text }]}>Ready when you are</Text>
            <Text style={[styles.emptyBody, { color: c.textMuted }]}>
              Supports TSV / Quizlet, quoted CSV, Markdown definitions, clozes, headings, tables,
              equations, portable Batch v1 JSON, and manual image masks.
            </Text>
          </View>
        )}
      </ScrollView>

      {/* Sticky Import Action Bar */}
      <View
        style={[
          styles.footer,
          { backgroundColor: c.surface, borderTopColor: c.border },
        ]}
      >
        <View style={styles.footerInfo}>
          <Text style={[styles.footerTitle, { color: analysis.error ? c.danger : c.text }]}>
            {analysis.error
              ? 'Invalid import'
              : `${selectedCards.length} of ${allCards.length} card${allCards.length === 1 ? '' : 's'} selected`}
          </Text>
          <Text style={[styles.footerSub, { color: analysis.error ? c.danger : c.textMuted }]} numberOfLines={1}>
            {analysis.error
              ? 'Fix validation error above before importing'
              : shouldArchiveMissing
                ? `Archives missing in “${effectiveSource}” · ${effectiveSubject}`
                : `Merges into “${effectiveSource}” · ${effectiveSubject}`}
          </Text>
        </View>
        <Pressable
          onPress={handleImportPress}
          disabled={!canImport}
          style={({ pressed }) => [
            styles.importBtn,
            {
              backgroundColor: canImport ? c.accent : c.surfaceMuted,
              opacity: pressed && canImport ? 0.86 : 1,
            },
          ]}
        >
          <Ionicons
            name="download-outline"
            size={17}
            color={canImport ? c.accentText : c.textSubtle}
          />
          <Text
            style={[
              styles.importBtnText,
              { color: canImport ? c.accentText : c.textSubtle },
            ]}
          >
            Import{selectedCards.length > 0 ? ` ${selectedCards.length}` : ''}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flex: 1 },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 28,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 2,
  },
  headerLeft: { flex: 1 },
  title: {
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.5,
  },
  subtitle: {
    fontSize: 13,
    marginTop: 2,
  },
  formatPill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginTop: 4,
  },
  formatPillText: {
    fontSize: 12,
    fontWeight: '600',
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  bannerText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  bannerAction: {
    fontSize: 13,
    fontWeight: '700',
  },
  card: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    gap: 10,
  },
  rowGap: {
    flexDirection: 'row',
    gap: 10,
  },
  fieldCol: {
    flex: 1,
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
  hintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  hintText: {
    fontSize: 12,
    flexShrink: 1,
  },
  inputToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  pickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  primaryActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  nativePasteBtn: {
    width: 96,
    height: 36,
  },
  quizletToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  pickBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  sampleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sampleChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  sampleChipText: {
    fontSize: 12,
    fontWeight: '500',
  },
  clearIconBtn: {
    padding: 6,
  },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  fileChipText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
  },
  fileChipMeta: {
    fontSize: 11,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  inlineErrorText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '500',
  },
  textArea: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    minHeight: 150,
    maxHeight: 280,
    fontSize: 14,
    lineHeight: 20,
  },
  optionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    gap: 8,
    flexWrap: 'wrap',
  },
  optionToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  optionLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  archiveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    paddingHorizontal: 8,
    paddingBottom: 6,
    borderRadius: 10,
  },
  archiveCopy: {
    flex: 1,
    gap: 3,
  },
  archiveHint: {
    fontSize: 11,
    lineHeight: 16,
  },
  maskToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  maskToggleText: {
    fontSize: 12,
    fontWeight: '600',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  maskCanvas: {
    height: 210,
    borderWidth: 1,
    borderRadius: 12,
    overflow: 'hidden',
    position: 'relative',
  },
  maskImage: {
    width: '100%',
    height: '100%',
  },
  maskOverlayBox: {
    position: 'absolute',
    borderWidth: 2,
    borderRadius: 4,
  },
  maskMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  maskCoords: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  linkText: {
    fontSize: 12,
    fontWeight: '600',
  },
  emptyMaskDrop: {
    height: 110,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  emptyMaskText: {
    fontSize: 13,
    fontWeight: '500',
  },
  stackGap: {
    gap: 8,
    marginTop: 4,
  },
  addMaskBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 10,
    paddingVertical: 11,
  },
  addMaskBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  errorHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  errorTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  errorBody: {
    fontSize: 13,
    lineHeight: 19,
  },
  summaryCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 6,
  },
  statsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  statPill: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 5,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  statValue: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  statLabel: {
    fontSize: 12,
    fontWeight: '500',
  },
  warningLine: {
    fontSize: 12,
    lineHeight: 17,
  },
  previewSection: {
    gap: 8,
  },
  previewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 2,
  },
  previewTitleWrap: {
    flex: 1,
    gap: 1,
  },
  previewHint: {
    fontSize: 11,
  },
  previewCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
  },
  previewTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  checkBtn: {
    paddingTop: 2,
  },
  previewBody: {
    flex: 1,
    gap: 6,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  badge: {
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  locationText: {
    fontSize: 11,
    flexShrink: 1,
  },
  cardQuestion: {
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 20,
  },
  answerDivider: {
    height: StyleSheet.hairlineWidth,
  },
  cardAnswer: {
    fontSize: 14,
    lineHeight: 20,
  },
  thumbFrame: {
    marginTop: 4,
    height: 110,
    borderWidth: 1,
    borderRadius: 10,
    overflow: 'hidden',
    position: 'relative',
  },
  thumbImg: {
    width: '100%',
    height: '100%',
  },
  expandedBox: {
    marginTop: 4,
    borderWidth: 1,
    borderRadius: 10,
    padding: 9,
    gap: 4,
  },
  detailText: {
    fontSize: 12,
    lineHeight: 17,
  },
  detailLabel: {
    fontWeight: '700',
  },
  keyText: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  emptyState: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  emptyBody: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  footerInfo: {
    flex: 1,
  },
  footerTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  footerSub: {
    fontSize: 12,
    marginTop: 1,
  },
  importBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderRadius: 12,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  importBtnText: {
    fontSize: 15,
    fontWeight: '700',
  },
});
