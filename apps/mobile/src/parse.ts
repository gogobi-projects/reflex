import Papa from 'papaparse';
import type { Batch, Draft } from './types';

export type ImportFormat = 'batch-json' | 'tsv' | 'csv' | 'ssv' | 'markdown' | 'empty';

export type ImportAnalysis = {
  batch: Batch;
  format: ImportFormat;
  duplicates: number;
  filtered: number;
  warnings: string[];
  error?: string;
};

type CandidateDraft = Draft & { _order: number };

const HEADER_FRONT = new Set([
  'q',
  'question',
  'front',
  'term',
  'prompt',
  'word',
  'cue',
  'key',
  'concept',
]);

const HEADER_BACK = new Set([
  'a',
  'answer',
  'back',
  'definition',
  'def',
  'response',
  'meaning',
  'value',
  'explanation',
]);

const NOISE_VALUES = new Set(['todo', 'tbd', 'n/a', 'na', 'none', 'null', 'undefined', '...', '-', '--', '---']);

const CODE_HINT_RE =
  /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=|\bfunction\s+[A-Za-z_$][\w$]*\s*\(|\b(?:for|while|if)\s*\(|\b(?:import|export)\s+.*?\bfrom\b|\breturn\s+[^;]+;|===|!==|=>|->\s*\{|;\s*$/;

const URL_ONLY_RE = /^https?:\/\/\S+$/i;

const NUMERIC_PROMPT_RE = /^[\p{N}\p{No}]+(?:[.,/+\-×÷^%°]+[\p{N}\p{No}]+)*$/u;

export const ALLOWED_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/i;

export function isAllowedImageDataUri(value: string): boolean {
  return ALLOWED_DATA_IMAGE_RE.test(value.trim());
}

export function stableHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function normalizeKeyText(input: string): string {
  return input
    .normalize('NFC')
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, ' ')
    .replace(/[^\p{L}\p{N}\s=+\-*/^≤≥≠±÷×¿?]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeSource(source: string): string {
  const cleaned = source.normalize('NFC').replace(/\s+/g, ' ').trim();
  return cleaned || 'paste';
}

export function normalizeSubject(subject: string): string {
  const cleaned = subject.normalize('NFC').replace(/\s+/g, ' ').trim();
  return cleaned || 'General';
}

/**
 * Computes a deterministic, source-scoped card key from the normalized question
 * (and reverse flag). Intentionally excludes the answer so editing an answer
 * preserves the card's stable key across re-imports.
 */
export function makeCardKey(
  question: string,
  source: string,
  reverse = false,
): string {
  const normSource = normalizeSource(source).toLowerCase();
  const normQ = normalizeKeyText(question);
  const suffix = reverse ? ':rev' : '';
  return `${stableHash(`${normSource}\0${normQ}${suffix}`)}${suffix}`;
}

function cleanText(value: string): string {
  return value.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim();
}

function stripTrailingPeriod(value: string): string {
  return cleanText(value).replace(/\.$/, '').trim();
}

function stripLeadingArticle(subject: string): string {
  const stripped = subject.trim().replace(/^(?:a|an|the)\s+/i, '').trim();
  return stripped.length >= 2 ? stripped : subject.trim();
}

function lowerFirst(value: string): string {
  if (!value) return value;
  return value[0].toLowerCase() + value.slice(1);
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isHeaderPair(front: string, back: string): boolean {
  const f = front.trim().toLowerCase().replace(/[^a-z]/g, '');
  const b = back.trim().toLowerCase().replace(/[^a-z]/g, '');
  return HEADER_FRONT.has(f) && HEADER_BACK.has(b);
}

function isNumericPrompt(value: string): boolean {
  return NUMERIC_PROMPT_RE.test(value.trim());
}

function passesQuality(
  question: string,
  answer: string,
  options?: { allowShortQuestion?: boolean; allowUrlOnly?: boolean },
): boolean {
  const q = cleanText(question);
  const a = cleanText(answer);
  if (!q || !a) return false;
  if (!options?.allowShortQuestion && !isNumericPrompt(q) && q.length < 2) return false;
  const qLower = q.toLowerCase();
  const aLower = a.toLowerCase();
  if (NOISE_VALUES.has(qLower) || NOISE_VALUES.has(aLower)) return false;
  if (!options?.allowUrlOnly && URL_ONLY_RE.test(a)) return false;
  const normQ = normalizeKeyText(q);
  const normA = normalizeKeyText(a);
  if (!normQ || !normA) return false;
  if (normQ === normA) return false;
  return true;
}

function scoreConfidence(base: number, question: string, answer: string): number {
  let score = base;
  if (answer.length > 420) score -= 0.14;
  else if (answer.length > 260) score -= 0.06;
  if (question.length > 220) score -= 0.08;
  if (answer.length < 4 && !/[\p{N}=]/u.test(answer)) score -= 0.08;
  if (question.length < 6 && !isNumericPrompt(question)) score -= 0.06;
  return Number(clamp(score, 0.35, 0.98).toFixed(2));
}

function finalizeCandidates(
  candidates: CandidateDraft[],
  source: string,
  reverse: boolean,
  initialFiltered = 0,
): { cards: Draft[]; duplicates: number; filtered: number } {
  const seenPairs = new Map<string, CandidateDraft>();
  let duplicates = 0;
  let filtered = initialFiltered;

  for (const raw of candidates) {
    const q = cleanText(reverse ? raw.answer : raw.question);
    const a = cleanText(reverse ? raw.question : raw.answer);

    if (
      !passesQuality(q, a, {
        allowShortQuestion: raw.generator === 'batch-v1',
        allowUrlOnly: raw.generator === 'batch-v1',
      })
    ) {
      filtered += 1;
      continue;
    }

    const dedupeId = `${normalizeKeyText(q)}\0${normalizeKeyText(a)}`;
    const existing = seenPairs.get(dedupeId);
    const baseKey =
      raw.generator === 'batch-v1' && raw.key
        ? reverse
          ? raw.key.endsWith(':rev')
            ? raw.key
            : `${raw.key}:rev`
          : raw.key
        : makeCardKey(q, source, reverse);

    const nextCard: CandidateDraft = {
      ...raw,
      question: q,
      answer: a,
      excerpt: cleanText(raw.excerpt || `${q} — ${a}`),
      confidence: Number(clamp(raw.confidence, 0, 1).toFixed(2)),
      key: baseKey,
    };

    if (existing) {
      duplicates += 1;
      if (nextCard.confidence > existing.confidence) {
        seenPairs.set(dedupeId, { ...nextCard, _order: existing._order });
      }
    } else {
      seenPairs.set(dedupeId, nextCard);
    }
  }

  // Keep first key for any question untouched (stable across answer edits);
  // suffix only true same-batch key collisions with different answers.
  const keyCounts = new Map<string, number>();
  const ordered = Array.from(seenPairs.values())
    .sort((a, b) => a._order - b._order)
    .map(({ _order: _omit, ...draft }) => {
      const count = keyCounts.get(draft.key) ?? 0;
      keyCounts.set(draft.key, count + 1);
      if (count === 0) return draft;
      return { ...draft, key: `${draft.key}#${count + 1}` };
    });

  return { cards: ordered, duplicates, filtered };
}

function validateMask(
  raw: unknown,
  index: number,
): { mask?: { x: number; y: number; width: number; height: number }; error?: string } {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) {
    return { error: `Card ${index + 1}: mask must be an object with x, y, width, height.` };
  }
  const { x, y, width, height } = raw;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return { error: `Card ${index + 1}: mask coordinates must be finite numbers.` };
  }
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1.001 || y + height > 1.001) {
    return {
      error: `Card ${index + 1}: mask bounds must be normalized within 0..1 (got x=${x}, y=${y}, width=${width}, height=${height}).`,
    };
  }
  return {
    mask: {
      x: clamp(x, 0, 1),
      y: clamp(y, 0, 1),
      width: clamp(width, 0.001, 1 - clamp(x, 0, 1)),
      height: clamp(height, 0.001, 1 - clamp(y, 0, 1)),
    },
  };
}

export function parseBatchJson(
  text: string,
  sourceOverride = '',
  subjectOverride = '',
  reverse = false,
):
  | { batch: Batch; duplicates: number; filtered: number; warnings: string[] }
  | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid JSON syntax';
    return { error: `Invalid Batch JSON: ${message}` };
  }

  if (!isPlainObject(parsed)) {
    return { error: 'Batch JSON must be an object.' };
  }
  if (parsed.version !== 1) {
    return { error: `Unsupported Batch version: expected 1, got ${String(parsed.version)}.` };
  }
  if (typeof parsed.source !== 'string' || !parsed.source.trim()) {
    return { error: 'Batch JSON requires a non-empty string "source".' };
  }
  if (typeof parsed.subject !== 'string' || !parsed.subject.trim()) {
    return { error: 'Batch JSON requires a non-empty string "subject".' };
  }
  if (!Array.isArray(parsed.cards)) {
    return { error: 'Batch JSON requires a "cards" array.' };
  }

  const finalSource = normalizeSource(sourceOverride.trim() || parsed.source);
  const finalSubject = normalizeSubject(subjectOverride.trim() || parsed.subject);
  const candidates: CandidateDraft[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < parsed.cards.length; i += 1) {
    const rawCard = parsed.cards[i];
    if (!isPlainObject(rawCard)) {
      return { error: `Card ${i + 1}: must be an object.` };
    }
    if (typeof rawCard.question !== 'string' || !rawCard.question.trim()) {
      return { error: `Card ${i + 1}: requires a non-empty string "question".` };
    }
    if (typeof rawCard.answer !== 'string' || !rawCard.answer.trim()) {
      return { error: `Card ${i + 1}: requires a non-empty string "answer".` };
    }
    if (rawCard.excerpt !== undefined && typeof rawCard.excerpt !== 'string') {
      return { error: `Card ${i + 1}: "excerpt" must be a string.` };
    }
    if (rawCard.location !== undefined && typeof rawCard.location !== 'string') {
      return { error: `Card ${i + 1}: "location" must be a string.` };
    }
    if (rawCard.generator !== undefined && typeof rawCard.generator !== 'string') {
      return { error: `Card ${i + 1}: "generator" must be a string.` };
    }
    if (rawCard.key !== undefined && typeof rawCard.key !== 'string') {
      return { error: `Card ${i + 1}: "key" must be a string.` };
    }
    if (rawCard.explanation !== undefined && typeof rawCard.explanation !== 'string') {
      return { error: `Card ${i + 1}: "explanation" must be a string.` };
    }
    if (rawCard.image !== undefined && typeof rawCard.image !== 'string') {
      return { error: `Card ${i + 1}: "image" must be a string.` };
    }
    if (rawCard.confidence !== undefined) {
      if (
        typeof rawCard.confidence !== 'number' ||
        !Number.isFinite(rawCard.confidence) ||
        rawCard.confidence < 0 ||
        rawCard.confidence > 1
      ) {
        return { error: `Card ${i + 1}: "confidence" must be a number between 0 and 1.` };
      }
    }

    const maskCheck = validateMask(rawCard.mask, i);
    if (maskCheck.error) return { error: maskCheck.error };

    const q = cleanText(rawCard.question);
    const a = cleanText(rawCard.answer);
    const existingKey = typeof rawCard.key === 'string' && rawCard.key.trim() ? rawCard.key.trim() : '';

    const draft: CandidateDraft = {
      question: q,
      answer: a,
      excerpt: typeof rawCard.excerpt === 'string' ? rawCard.excerpt : `${q} — ${a}`,
      location:
        typeof rawCard.location === 'string' && rawCard.location.trim()
          ? rawCard.location.trim()
          : `card:${i + 1}`,
      generator:
        typeof rawCard.generator === 'string' && rawCard.generator.trim()
          ? rawCard.generator.trim()
          : 'batch-v1',
      confidence: typeof rawCard.confidence === 'number' ? rawCard.confidence : 0.9,
      key: existingKey || makeCardKey(reverse ? a : q, finalSource, reverse),
      _order: i,
    };

    if (typeof rawCard.explanation === 'string' && rawCard.explanation.trim()) {
      draft.explanation = rawCard.explanation.trim();
    }
    if (typeof rawCard.image === 'string' && rawCard.image.trim()) {
      const trimmedImage = rawCard.image.trim();
      if (!isAllowedImageDataUri(trimmedImage)) {
        return {
          error: `Card ${i + 1}: "image" blocked — only base64 data:image/(png|jpeg|webp) URIs are allowed.`,
        };
      }
      draft.image = trimmedImage;
    }
    if (maskCheck.mask) {
      draft.mask = maskCheck.mask;
    }

    candidates.push(draft);
  }

  const seen = new Map<string, CandidateDraft>();
  let duplicates = 0;
  let filtered = 0;

  for (const raw of candidates) {
    const q = cleanText(reverse ? raw.answer : raw.question);
    const a = cleanText(reverse ? raw.question : raw.answer);
    if (!passesQuality(q, a, { allowShortQuestion: true, allowUrlOnly: true })) {
      filtered += 1;
      continue;
    }
    const dedupeId = `${normalizeKeyText(q)}\0${normalizeKeyText(a)}`;
    const nextCard: CandidateDraft = {
      ...raw,
      question: q,
      answer: a,
      key:
        reverse && !raw.key.endsWith(':rev')
          ? `${raw.key}:rev`
          : raw.key,
    };
    const existing = seen.get(dedupeId);
    if (existing) {
      duplicates += 1;
      if (nextCard.confidence > existing.confidence) {
        seen.set(dedupeId, { ...nextCard, _order: existing._order });
      }
    } else {
      seen.set(dedupeId, nextCard);
    }
  }

  if (duplicates > 0) {
    warnings.push(`Removed ${duplicates} duplicate card${duplicates === 1 ? '' : 's'} from Batch JSON.`);
  }
  if (filtered > 0) {
    warnings.push(`Filtered ${filtered} low-quality card${filtered === 1 ? '' : 's'} from Batch JSON.`);
  }

  const keyCounts = new Map<string, number>();
  const cards = Array.from(seen.values())
    .sort((a, b) => a._order - b._order)
    .map(({ _order: _omit, ...draft }) => {
      const count = keyCounts.get(draft.key) ?? 0;
      keyCounts.set(draft.key, count + 1);
      return count === 0 ? draft : { ...draft, key: `${draft.key}#${count + 1}` };
    });

  return {
    batch: {
      version: 1,
      source: finalSource,
      subject: finalSubject,
      cards,
    },
    duplicates,
    filtered,
    warnings,
  };
}

function detectDelimitedFormat(text: string): 'tsv' | 'ssv' | 'csv' | null {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const hasMarkdownSyntax = lines.some(
    (l) =>
      /^#{1,6}\s/.test(l) ||
      /^\|/.test(l) ||
      /\{\{c\d+::/i.test(l) ||
      /==[^=\n]+==/.test(l) ||
      /^\$\$/.test(l) ||
      /^```/.test(l) ||
      /\s::\s/.test(l) ||
      /^(q|question|front)\s*:/i.test(l),
  );

  // TSV (Anki / Quizlet tab-separated)
  const tabLines = lines.filter((l) => l.includes('\t')).length;
  if (tabLines >= 1 && tabLines / lines.length >= 0.6 && !lines.some((l) => /^\|/.test(l))) {
    return 'tsv';
  }

  if (hasMarkdownSyntax) return null;

  // Semicolon-separated (Quizlet / European CSV)
  const semiParsed = Papa.parse<string[]>(text, {
    delimiter: ';',
    skipEmptyLines: 'greedy',
  });
  const semiRows = semiParsed.data.filter((r) => r.length >= 2);
  if (semiRows.length > 0 && semiRows.length === semiParsed.data.length) {
    const firstHeader = isHeaderPair(semiRows[0][0] ?? '', semiRows[0][1] ?? '');
    const consistent = semiRows.every((r) => r.length >= 2 && r.length <= 5);
    if (consistent && (firstHeader || semiRows.length >= 2)) {
      return 'ssv';
    }
  }

  // Comma-separated CSV (guarded against prose sentences with commas)
  const csvParsed = Papa.parse<string[]>(text, {
    delimiter: ',',
    skipEmptyLines: 'greedy',
  });
  const csvRows = csvParsed.data.filter((r) => r.some((cell) => cell.trim().length > 0));
  if (csvRows.length === 0) return null;

  const firstHeader =
    csvRows[0].length >= 2 && isHeaderPair(csvRows[0][0] ?? '', csvRows[0][1] ?? '');
  const multiColRows = csvRows.filter((r) => r.length >= 2 && r.length <= 5);
  if (multiColRows.length / csvRows.length < 0.75) return null;

  const colCount = multiColRows[0].length;
  const consistentCount = multiColRows.filter((r) => r.length === colCount).length;
  if (consistentCount / multiColRows.length < 0.8) return null;

  if (firstHeader) return 'csv';

  const hasQuotedField = /"[^"]*,[^"]*"/.test(text);
  if (
    csvRows.length >= 2 &&
    (hasQuotedField ||
      multiColRows.every((r) => (r[0] ?? '').trim().length <= 80 && !/[.!?]$/.test((r[0] ?? '').trim())))
  ) {
    return 'csv';
  }

  if (csvRows.length === 1 && hasQuotedField && multiColRows[0].length >= 2) {
    return 'csv';
  }

  return null;
}

function parseDelimited(
  text: string,
  format: 'tsv' | 'ssv' | 'csv',
  source: string,
  reverse: boolean,
): { cards: Draft[]; duplicates: number; filtered: number; warnings: string[] } {
  const delimiter = format === 'tsv' ? '\t' : format === 'ssv' ? ';' : ',';
  const result = Papa.parse<string[]>(text, {
    delimiter,
    skipEmptyLines: 'greedy',
  });

  const warnings: string[] = [];
  if (result.errors.length > 0) {
    warnings.push(
      `Parser noticed ${result.errors.length} formatting issue${result.errors.length === 1 ? '' : 's'}.`,
    );
  }

  const candidates: CandidateDraft[] = [];
  let filtered = 0;
  let order = 0;

  result.data.forEach((row, index) => {
    const front = cleanText(row[0] ?? '');
    const back = cleanText(row[1] ?? '');
    const extraExplanation = cleanText(row[2] ?? '');
    const extraLocation = cleanText(row[3] ?? '');

    if (index === 0 && isHeaderPair(front, back)) {
      return;
    }

    if (!front || !back) {
      if (row.some((c) => c.trim().length > 0)) filtered += 1;
      return;
    }

    const base = format === 'tsv' ? 0.93 : 0.91;
    const draft: CandidateDraft = {
      question: front,
      answer: back,
      excerpt: `${front} — ${back}`,
      location: extraLocation || `row:${index + 1}`,
      generator: reverse ? `${format}-reversed` : format,
      confidence: scoreConfidence(base, front, back),
      key: makeCardKey(reverse ? back : front, source, reverse),
      _order: order++,
    };
    if (extraExplanation) {
      draft.explanation = extraExplanation;
    }
    candidates.push(draft);
  });

  const finalized = finalizeCandidates(candidates, source, reverse, filtered);
  return { ...finalized, warnings };
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length >= 2 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function formatLocation(headings: string[], lineRef: string): string {
  const active = headings.filter(Boolean);
  if (active.length === 0) return lineRef;
  return `${active.join(' > ')} · ${lineRef}`;
}

function extractClozeCards(
  line: string,
  location: string,
  source: string,
  orderRef: { value: number },
  candidates: CandidateDraft[],
): boolean {
  const clozeRe = /\{\{c(\d+)::([^{}|]+?)(?:::([^{}]+?))?\}\}/gi;
  const matches = Array.from(line.matchAll(clozeRe));
  if (matches.length === 0) return false;

  const indices = Array.from(new Set(matches.map((m) => m[1])));
  const plainExcerpt = line.replace(clozeRe, (_full, _idx, ans) => String(ans).trim());

  for (const idx of indices) {
    const answers: string[] = [];
    const prompt = line.replace(clozeRe, (_full, mIdx, ans, hint) => {
      const cleanAns = String(ans).trim();
      if (mIdx === idx) {
        answers.push(cleanAns);
        return hint ? `[${String(hint).trim()}]` : '[...]';
      }
      return cleanAns;
    });

    const answerText = answers.join(' / ');
    candidates.push({
      question: cleanText(prompt.replace(/^[-*+]\s+/, '')),
      answer: cleanText(answerText),
      excerpt: cleanText(plainExcerpt.replace(/^[-*+]\s+/, '')),
      location,
      generator: 'cloze',
      confidence: scoreConfidence(0.93, prompt, answerText),
      key: makeCardKey(prompt, source),
      _order: orderRef.value++,
    });
  }

  return true;
}

function extractHighlightClozeCards(
  line: string,
  location: string,
  source: string,
  orderRef: { value: number },
  candidates: CandidateDraft[],
): boolean {
  const highlightRe = /==([^=\n]{2,80})==/g;
  const matches = Array.from(line.matchAll(highlightRe));
  if (matches.length === 0) return false;

  const strippedLine = line.replace(/^[-*+]\s+/, '');
  const plainExcerpt = strippedLine.replace(highlightRe, '$1');
  let added = false;

  for (const match of matches) {
    const term = match[1].trim();
    if (!term || match.index === undefined) continue;
    const prompt = strippedLine.replace(`==${match[1]}==`, '[...]').replace(highlightRe, '$1');
    if (normalizeKeyText(prompt) === normalizeKeyText(term)) continue;
    candidates.push({
      question: cleanText(prompt),
      answer: cleanText(term),
      excerpt: cleanText(plainExcerpt),
      location,
      generator: 'cloze-highlight',
      confidence: scoreConfidence(0.84, prompt, term),
      key: makeCardKey(prompt, source),
      _order: orderRef.value++,
    });
    added = true;
  }

  return added;
}

function looksLikeEquation(expr: string): boolean {
  if (!expr.includes('=')) return false;
  if (CODE_HINT_RE.test(expr)) return false;
  if (/https?:\/\//i.test(expr)) return false;
  if (/^\|/.test(expr)) return false;
  const eqMatches = expr.match(/=/g);
  if (!eqMatches || eqMatches.length !== 1) return false;
  const [lhs, rhs] = expr.split('=').map((p) => p.trim());
  if (!lhs || !rhs) return false;
  if (lhs.length > 56 || rhs.length > 120) return false;
  if (lhs.split(/\s+/).length > 8) return false;
  return /[\p{L}\p{N}\\α-ωΑ-Ω]/u.test(lhs) && /[\p{L}\p{N}\\α-ωΑ-Ω]/u.test(rhs);
}

function extractSentencePattern(
  line: string,
): { question: string; answer: string; generator: string; baseConfidence: number } | null {
  // Pattern 1: "X is/are defined as Y."
  const definedAs = line.match(/^([\p{L}\p{N}][^.;!?]{1,90}?)\s+(?:is|are)\s+defined\s+as\s+([^;!?]{2,260})\.?$/iu);
  if (definedAs) {
    const q = stripLeadingArticle(definedAs[1]);
    const a = stripTrailingPeriod(definedAs[2]);
    return { question: q, answer: a, generator: 'sentence-definition', baseConfidence: 0.9 };
  }

  // Pattern 2: "X refers to Y."
  const refersTo = line.match(/^([\p{L}\p{N}][^.;!?]{1,90}?)\s+refers?\s+to\s+([^;!?]{2,260})\.?$/iu);
  if (refersTo) {
    const q = stripLeadingArticle(refersTo[1]);
    const a = stripTrailingPeriod(refersTo[2]);
    return { question: q, answer: a, generator: 'sentence-definition', baseConfidence: 0.89 };
  }

  // Pattern 3: "X consists of Y."
  const consistsOf = line.match(/^([\p{L}\p{N}][^.;!?]{1,90}?)\s+consists?\s+of\s+([^;!?]{2,260})\.?$/iu);
  if (consistsOf) {
    const q = stripLeadingArticle(consistsOf[1]);
    const a = stripTrailingPeriod(consistsOf[2]);
    return { question: q, answer: a, generator: 'sentence-composition', baseConfidence: 0.87 };
  }

  // Pattern 4: "X is/are measured in Y."
  const measuredIn = line.match(/^([\p{L}\p{N}][^.;!?]{1,90}?)\s+(?:is|are)\s+measured\s+in\s+([^;!?]{2,120})\.?$/iu);
  if (measuredIn) {
    const subj = lowerFirst(stripLeadingArticle(measuredIn[1]));
    const unit = stripTrailingPeriod(measuredIn[2]);
    return {
      question: `What is ${subj} measured in?`,
      answer: unit,
      generator: 'sentence-unit',
      baseConfidence: 0.88,
    };
  }

  // Pattern 5: "X is/are caused by Y."
  const causedBy = line.match(/^([\p{L}\p{N}][^.;!?]{1,110}?)\s+(?:is|are)\s+caused\s+by\s+([^;!?]{2,220})\.?$/iu);
  if (causedBy) {
    const subj = lowerFirst(stripLeadingArticle(causedBy[1]));
    const cause = stripTrailingPeriod(causedBy[2]);
    return {
      question: `What causes ${subj}?`,
      answer: cause,
      generator: 'sentence-cause',
      baseConfidence: 0.87,
    };
  }

  return null;
}

function parseMarkdown(
  text: string,
  source: string,
  reverse: boolean,
): { cards: Draft[]; duplicates: number; filtered: number; warnings: string[] } {
  const rawLines = text.normalize('NFC').replace(/\r\n?/g, '\n').split('\n');
  const candidates: CandidateDraft[] = [];
  const warnings: string[] = [];
  const orderRef = { value: 0 };

  const headingStack: string[] = [];
  let inCodeFence = false;
  let currentHeading = '';
  let currentHeadingLine = 1;
  let currentHeadingHasCard = false;
  let pendingBullets: string[] = [];
  let lastPlainLine = '';

  const flushHeadingSummary = () => {
    if (!currentHeading) {
      pendingBullets = [];
      return;
    }
    const loc = formatLocation(headingStack, `L${currentHeadingLine}`);

    if (!currentHeadingHasCard && pendingBullets.length >= 2) {
      const answer = pendingBullets
        .slice(0, 8)
        .map((b) => `• ${b}`)
        .join('\n');
      const question = `What are the key points of "${currentHeading}"?`;
      if (answer.length <= 540) {
        candidates.push({
          question,
          answer,
          excerpt: `${currentHeading}: ${pendingBullets.slice(0, 3).join('; ')}`,
          location: loc,
          generator: 'heading',
          confidence: scoreConfidence(0.69, question, answer),
          key: makeCardKey(question, source),
          _order: orderRef.value++,
        });
      }
    }

    pendingBullets = [];
    currentHeadingHasCard = false;
  };

  for (let i = 0; i < rawLines.length; i += 1) {
    const rawLine = rawLines[i];
    const trimmed = rawLine.trim();
    const lineNum = i + 1;

    if (/^(```|~~~)/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    if (!trimmed) continue;
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) continue;

    // Block non-data-URI Markdown image references (![alt](url|file://...))
    const mdImageRe = /!\[[^\]]*\]\(([^)]+)\)/g;
    if (mdImageRe.test(trimmed)) {
      let blockedCount = 0;
      const sanitized = trimmed.replace(mdImageRe, (full, uriRaw) => {
        const uri = String(uriRaw).trim().split(/\s+/)[0].replace(/^<|>$/g, '');
        if (isAllowedImageDataUri(uri)) return full;
        blockedCount += 1;
        return '';
      }).trim();
      if (blockedCount > 0) {
        warnings.push('Blocked unsupported image reference (only base64 png/jpeg/webp data URIs are allowed).');
      }
      if (!sanitized) continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      flushHeadingSummary();
      const level = headingMatch[1].length;
      const title = headingMatch[2].replace(/\*\*/g, '').trim();
      headingStack.length = level - 1;
      headingStack[level - 1] = title;
      currentHeading = title;
      currentHeadingLine = lineNum;
      lastPlainLine = title;
      continue;
    }

    // Display LaTeX block: $$ ... $$ or \[ ... \]
    if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
      const isBracket = trimmed.startsWith('\\[');
      const endToken = isBracket ? '\\]' : '$$';
      let formulaBody = trimmed.slice(2).trim();
      let endLine = lineNum;

      if (formulaBody.endsWith(endToken)) {
        formulaBody = formulaBody.slice(0, -2).trim();
      } else {
        const parts: string[] = [];
        if (formulaBody) parts.push(formulaBody);
        let j = i + 1;
        while (j < rawLines.length) {
          const inner = rawLines[j].trim();
          if (inner.endsWith(endToken)) {
            const before = inner.slice(0, -2).trim();
            if (before) parts.push(before);
            endLine = j + 1;
            i = j;
            break;
          }
          parts.push(inner);
          j += 1;
        }
        formulaBody = parts.join(' ').trim();
      }

      if (formulaBody) {
        const label = lastPlainLine
          .replace(/[:：]$/, '')
          .replace(/\*\*/g, '')
          .replace(/^[-*+]\s+/, '')
          .trim();
        const topic = label && label.length <= 64 ? label : currentHeading || 'this expression';
        const question = `What is the formula for ${topic}?`;
        const loc = formatLocation(
          headingStack,
          endLine === lineNum ? `L${lineNum}` : `L${lineNum}-L${endLine}`,
        );
        candidates.push({
          question,
          answer: formulaBody,
          excerpt: `${topic}: ${formulaBody}`,
          location: loc,
          generator: 'equation',
          confidence: scoreConfidence(label ? 0.85 : 0.72, question, formulaBody),
          key: makeCardKey(question, source),
          _order: orderRef.value++,
        });
        currentHeadingHasCard = true;
      }
      continue;
    }

    // Markdown table
    if (trimmed.includes('|') && i + 1 < rawLines.length && isTableSeparator(rawLines[i + 1])) {
      const headers = splitTableRow(trimmed);
      let j = i + 2;
      while (j < rawLines.length && rawLines[j].trim().includes('|') && rawLines[j].trim() !== '') {
        const rowCells = splitTableRow(rawLines[j]);
        const subjectCell = (rowCells[0] ?? '').replace(/\*\*/g, '').trim();
        if (subjectCell) {
          const loc = formatLocation(headingStack, `L${j + 1}`);
          if (headers.length === 2 && rowCells[1]) {
            const h0 = headers[0].trim();
            const h1 = headers[1].trim();
            const generic = isHeaderPair(h0, h1);
            const question = generic ? subjectCell : `${subjectCell} (${h0} → ${h1})`;
            const answer = rowCells[1].trim();
            candidates.push({
              question,
              answer,
              excerpt: `| ${rowCells.slice(0, 2).join(' | ')} |`,
              location: loc,
              generator: 'table',
              confidence: scoreConfidence(0.87, question, answer),
              key: makeCardKey(question, source),
              _order: orderRef.value++,
            });
            currentHeadingHasCard = true;
          } else if (rowCells.length >= 3) {
            const pairs: string[] = [];
            for (let c = 1; c < Math.min(headers.length, rowCells.length); c += 1) {
              const val = rowCells[c]?.trim();
              if (val) pairs.push(`${headers[c]}: ${val}`);
            }
            if (pairs.length > 0) {
              const question = `${headers[0]}: ${subjectCell}`;
              const answer = pairs.join('\n');
              candidates.push({
                question,
                answer,
                excerpt: `| ${rowCells.join(' | ')} |`,
                location: loc,
                generator: 'table',
                confidence: scoreConfidence(0.85, question, answer),
                key: makeCardKey(question, source),
                _order: orderRef.value++,
              });
              currentHeadingHasCard = true;
            }
          }
        }
        j += 1;
      }
      i = j - 1;
      continue;
    }

    // Q:/A: pair
    const qMatch = trimmed.match(/^(?:[-*+]\s+)?(?:Q|Question|Front)\s*:\s*(.+)$/i);
    if (qMatch) {
      const qLines = [qMatch[1].trim()];
      const aLines: string[] = [];
      const expLines: string[] = [];
      let mode: 'q' | 'a' | 'e' = 'q';
      let j = i + 1;

      while (j < rawLines.length) {
        const nextTrim = rawLines[j].trim();
        if (!nextTrim) {
          if (mode === 'a' || mode === 'e') break;
          j += 1;
          continue;
        }
        const aMatch = nextTrim.match(/^(?:[-*+]\s+)?(?:A|Answer|Back)\s*:\s*(.+)$/i);
        if (aMatch && mode === 'q') {
          mode = 'a';
          aLines.push(aMatch[1].trim());
          j += 1;
          continue;
        }
        const eMatch = nextTrim.match(/^(?:[-*+]\s+)?(?:E|Explanation|Note|Hint)\s*:\s*(.+)$/i);
        if (eMatch && mode === 'a') {
          mode = 'e';
          expLines.push(eMatch[1].trim());
          j += 1;
          continue;
        }
        if (/^(?:[-*+]\s+)?(?:Q|Question|Front)\s*:/i.test(nextTrim) || /^#{1,6}\s/.test(nextTrim)) {
          break;
        }
        if (mode === 'q') qLines.push(nextTrim);
        else if (mode === 'a') aLines.push(nextTrim);
        else expLines.push(nextTrim);
        j += 1;
      }

      if (aLines.length > 0) {
        const question = qLines.join('\n').trim();
        const answer = aLines.join('\n').trim();
        const loc = formatLocation(headingStack, j - 1 === i ? `L${lineNum}` : `L${lineNum}-L${j}`);
        const draft: CandidateDraft = {
          question,
          answer,
          excerpt: `Q: ${question}\nA: ${answer}`,
          location: loc,
          generator: 'qa-pair',
          confidence: scoreConfidence(0.94, question, answer),
          key: makeCardKey(question, source),
          _order: orderRef.value++,
        };
        if (expLines.length > 0) {
          draft.explanation = expLines.join('\n').trim();
        }
        candidates.push(draft);
        currentHeadingHasCard = true;
        i = j - 1;
        continue;
      }
    }

    const loc = formatLocation(headingStack, `L${lineNum}`);

    // Explicit {{c1::...}} cloze
    if (extractClozeCards(trimmed, loc, source, orderRef, candidates)) {
      currentHeadingHasCard = true;
      lastPlainLine = trimmed;
      continue;
    }

    // Highlight ==term== cloze
    if (extractHighlightClozeCards(trimmed, loc, source, orderRef, candidates)) {
      currentHeadingHasCard = true;
      lastPlainLine = trimmed;
      continue;
    }

    const unbulleted = trimmed.replace(/^[-*+]\s+/, '').trim();
    const isBullet = /^[-*+]\s+/.test(trimmed);

    // Double-colon definition (Obsidian / RemNote style)
    const doubleColonMatch = unbulleted.match(/^(.{1,90}?)\s*::\s+(.+)$/);
    if (doubleColonMatch) {
      const term = doubleColonMatch[1].replace(/\*\*/g, '').trim();
      const def = doubleColonMatch[2].trim();
      candidates.push({
        question: term,
        answer: def,
        excerpt: unbulleted,
        location: loc,
        generator: 'definition-colon',
        confidence: scoreConfidence(0.9, term, def),
        key: makeCardKey(term, source),
        _order: orderRef.value++,
      });
      currentHeadingHasCard = true;
      lastPlainLine = unbulleted;
      continue;
    }

    // Bold term definition: **Term**: Def  or **Term** - Def
    const boldDefMatch = unbulleted.match(/^\*\*(.{1,80}?)\*\*\s*(?::|—|–|-)\s+(.+)$/);
    if (boldDefMatch) {
      const term = boldDefMatch[1].trim();
      const def = boldDefMatch[2].trim();
      if (looksLikeEquation(def)) {
        const question = `What is the formula for ${term}?`;
        candidates.push({
          question,
          answer: def,
          excerpt: unbulleted,
          location: loc,
          generator: 'equation',
          confidence: scoreConfidence(0.86, question, def),
          key: makeCardKey(question, source),
          _order: orderRef.value++,
        });
      } else {
        candidates.push({
          question: term,
          answer: def,
          excerpt: unbulleted,
          location: loc,
          generator: 'definition-bold',
          confidence: scoreConfidence(0.86, term, def),
          key: makeCardKey(term, source),
          _order: orderRef.value++,
        });
      }
      currentHeadingHasCard = true;
      lastPlainLine = unbulleted;
      continue;
    }

    // Named equation: "Ohm's law: V = IR" or "V = IR (Ohm's law)"
    const namedEqColon = unbulleted.match(/^([\p{L}][\p{L}\p{N}' -]{1,48}):\s*([^:]+=.+)$/u);
    if (namedEqColon && looksLikeEquation(namedEqColon[2].trim())) {
      const label = namedEqColon[1].trim();
      const eq = namedEqColon[2].trim();
      const question = `What is the formula for ${label}?`;
      candidates.push({
        question,
        answer: eq,
        excerpt: unbulleted,
        location: loc,
        generator: 'equation',
        confidence: scoreConfidence(0.84, question, eq),
        key: makeCardKey(question, source),
        _order: orderRef.value++,
      });
      currentHeadingHasCard = true;
      lastPlainLine = unbulleted;
      continue;
    }

    const namedEqParen = unbulleted.match(/^([^()=]+=.+?)\s*\(([^()]{2,48})\)$/);
    if (namedEqParen && looksLikeEquation(namedEqParen[1].trim())) {
      const eq = namedEqParen[1].trim();
      const label = namedEqParen[2].trim();
      const question = `What is the formula for ${label}?`;
      candidates.push({
        question,
        answer: eq,
        excerpt: unbulleted,
        location: loc,
        generator: 'equation',
        confidence: scoreConfidence(0.82, question, eq),
        key: makeCardKey(question, source),
        _order: orderRef.value++,
      });
      currentHeadingHasCard = true;
      lastPlainLine = unbulleted;
      continue;
    }

    // Em/en-dash definition: "Term — Definition" (supports Unicode letters & punctuation)
    const dashDefMatch = unbulleted.match(/^([\p{L}\p{N}¿¡][^—–\n]{1,64}?)\s+(?:—|–)\s+(.+)$/u);
    if (dashDefMatch) {
      const term = dashDefMatch[1].trim();
      const def = dashDefMatch[2].trim();
      if (term.split(/\s+/).length <= 8) {
        candidates.push({
          question: term,
          answer: def,
          excerpt: unbulleted,
          location: loc,
          generator: 'definition-dash',
          confidence: scoreConfidence(0.8, term, def),
          key: makeCardKey(term, source),
          _order: orderRef.value++,
        });
        currentHeadingHasCard = true;
        lastPlainLine = unbulleted;
        continue;
      }
    }

    // Sentence definition / unit / cause patterns ("is defined as", "refers to", "consists of", "is measured in", "is caused by")
    const sentenceCard = extractSentencePattern(unbulleted);
    if (sentenceCard) {
      candidates.push({
        question: sentenceCard.question,
        answer: sentenceCard.answer,
        excerpt: unbulleted,
        location: loc,
        generator: sentenceCard.generator,
        confidence: scoreConfidence(sentenceCard.baseConfidence, sentenceCard.question, sentenceCard.answer),
        key: makeCardKey(sentenceCard.question, source),
        _order: orderRef.value++,
      });
      currentHeadingHasCard = true;
      lastPlainLine = unbulleted;
      continue;
    }

    // Unicode colon definition: "el árbol: the tree", "¿Cuánto cuesta?: How much does it cost?", "Power rule for x³: 3x²"
    const colonDefMatch = unbulleted.match(
      /^([\p{L}\p{N}¿¡][\p{L}\p{N}()/'.,!?¿¡-]{0,79}(?:\s+[\p{L}\p{N}()/'.,!?¿¡-]+){0,7}):\s+(.+)$/u,
    );
    if (
      colonDefMatch &&
      !/^https?$/i.test(colonDefMatch[1]) &&
      !CODE_HINT_RE.test(unbulleted)
    ) {
      const term = colonDefMatch[1].trim();
      const def = colonDefMatch[2].trim();
      if (def.length >= 1) {
        candidates.push({
          question: term,
          answer: def,
          excerpt: unbulleted,
          location: loc,
          generator: 'definition',
          confidence: scoreConfidence(0.84, term, def),
          key: makeCardKey(term, source),
          _order: orderRef.value++,
        });
        currentHeadingHasCard = true;
        lastPlainLine = unbulleted;
        continue;
      }
    }

    // Standalone equality / formula: "Benzene formula = C₆H₆", "Derivative of a constant = 0", "la montaña = the mountain", "PV = nRT"
    if (looksLikeEquation(unbulleted) && !/[.!?]$/.test(unbulleted)) {
      const [lhs, rhs] = unbulleted.split('=').map((p) => p.trim());
      const isShortSymbol = lhs.length <= 4 && !/\s/.test(lhs);
      const question = isShortSymbol
        ? currentHeading
          ? `In ${currentHeading}, what does "${lhs}" equal?`
          : `What does "${lhs}" equal?`
        : lhs;
      candidates.push({
        question,
        answer: rhs,
        excerpt: unbulleted,
        location: loc,
        generator: isShortSymbol ? 'equation-bare' : 'equation',
        confidence: scoreConfidence(isShortSymbol ? 0.72 : 0.85, question, rhs),
        key: makeCardKey(question, source),
        _order: orderRef.value++,
      });
      currentHeadingHasCard = true;
      lastPlainLine = unbulleted;
      continue;
    }

    // Accumulate unconsumed bullets for heading summary card
    if (isBullet) {
      pendingBullets.push(unbulleted);
    }
    lastPlainLine = unbulleted;
  }

  flushHeadingSummary();

  const finalized = finalizeCandidates(candidates, source, reverse, 0);
  if (finalized.cards.length === 0 && text.trim().length > 0) {
    warnings.push(
      'No flashcards matched. Try "Term :: Definition", TSV/CSV, {{c1::cloze}}, tables, or Batch v1 JSON.',
    );
  }

  return { ...finalized, warnings };
}

export function analyzeImport(
  text: string,
  source: string,
  subject: string,
  reverse = false,
  options?: { fallbackSource?: string; fallbackSubject?: string },
): ImportAnalysis {
  const cleanSource = normalizeSource(source.trim() || options?.fallbackSource || '');
  const cleanSubject = normalizeSubject(subject.trim() || options?.fallbackSubject || '');
  const normalized = text.normalize('NFC').replace(/\r\n?/g, '\n');
  const trimmed = normalized.trim();

  if (!trimmed) {
    return {
      batch: { version: 1, source: cleanSource, subject: cleanSubject, cards: [] },
      format: 'empty',
      duplicates: 0,
      filtered: 0,
      warnings: [],
    };
  }

  // Portable Batch v1 JSON detection & strict validation
  if (
    trimmed.startsWith('{') &&
    (trimmed.endsWith('}') || trimmed.includes('"version"') || trimmed.includes('"cards"'))
  ) {
    const jsonResult = parseBatchJson(trimmed, source, subject, reverse);
    if ('error' in jsonResult) {
      return {
        batch: { version: 1, source: cleanSource, subject: cleanSubject, cards: [] },
        format: 'batch-json',
        duplicates: 0,
        filtered: 0,
        warnings: [],
        error: jsonResult.error,
      };
    }
    return {
      batch: jsonResult.batch,
      format: 'batch-json',
      duplicates: jsonResult.duplicates,
      filtered: jsonResult.filtered,
      warnings: jsonResult.warnings,
    };
  }

  // Delimited TSV / Quizlet SSV / CSV
  const delimited = detectDelimitedFormat(normalized);
  if (delimited) {
    const parsed = parseDelimited(normalized, delimited, cleanSource, reverse);
    const warnings = [...parsed.warnings];
    if (parsed.duplicates > 0) {
      warnings.push(`Removed ${parsed.duplicates} duplicate card${parsed.duplicates === 1 ? '' : 's'}.`);
    }
    if (parsed.filtered > 0) {
      warnings.push(
        `Filtered ${parsed.filtered} incomplete or low-quality row${parsed.filtered === 1 ? '' : 's'}.`,
      );
    }
    return {
      batch: {
        version: 1,
        source: cleanSource,
        subject: cleanSubject,
        cards: parsed.cards,
      },
      format: delimited,
      duplicates: parsed.duplicates,
      filtered: parsed.filtered,
      warnings,
    };
  }

  // Markdown & structured local generation
  const md = parseMarkdown(normalized, cleanSource, reverse);
  const warnings = [...md.warnings];
  if (md.duplicates > 0) {
    warnings.push(`Removed ${md.duplicates} duplicate card${md.duplicates === 1 ? '' : 's'}.`);
  }
  if (md.filtered > 0) {
    warnings.push(`Filtered ${md.filtered} low-quality card${md.filtered === 1 ? '' : 's'}.`);
  }
  return {
    batch: {
      version: 1,
      source: cleanSource,
      subject: cleanSubject,
      cards: md.cards,
    },
    format: 'markdown',
    duplicates: md.duplicates,
    filtered: md.filtered,
    warnings,
  };
}

export function parse(
  text: string,
  source: string,
  subject: string,
  reverse = false,
): Batch {
  const analysis = analyzeImport(text, source, subject, reverse);
  if (analysis.error) {
    throw new Error(analysis.error);
  }
  return analysis.batch;
}
