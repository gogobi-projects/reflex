export const QUIZLET_ALLOWED_HOSTS = new Set(['quizlet.com', 'www.quizlet.com']);

const MAX_URL_LENGTH = 2048;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const ENCODED_UNSAFE_RE = /%(?:00|2f|5c)/i;
const URL_PARTS_RE = /^https:\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i;
const LOCALE_SEGMENT_RE = /^[a-z]{2}(?:-[a-z]{2})?$/i;
const NUMERIC_SET_ID_RE = /^[1-9]\d{0,15}$/;
const MAX_SLUG_LENGTH = 200;

/**
 * Known non-set Quizlet action/mode routes that may appear immediately after a
 * numeric set ID without a title slug (e.g. /123456/learn or /123456/export).
 */
const NON_SET_SUBROUTES = new Set([
  'autosaved',
  'classes',
  'combine',
  'copy',
  'delete',
  'edit',
  'export',
  'flashcards',
  'folders',
  'gravity',
  'learn',
  'live',
  'match',
  'members',
  'print',
  'scores',
  'settings',
  'spell',
  'test',
  'write',
]);

export type ValidatedQuizletLink = {
  ok: true;
  setId: string;
  source: string;
  canonicalUrl: string;
  slug?: string;
  locale?: string;
  strippedQueryOrHash: boolean;
  hadWww: boolean;
};

export type InvalidQuizletLink = {
  ok: false;
  error: string;
};

export type QuizletLinkValidationResult = ValidatedQuizletLink | InvalidQuizletLink;

export function makeQuizletSource(setId: string): string {
  return `quizlet-${setId}`;
}

function isValidSlugSegment(segment: string): boolean {
  if (!segment || segment.length > MAX_SLUG_LENGTH) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return false;
  }
  if (!decoded || decoded === '.' || decoded === '..') return false;
  if (CONTROL_CHAR_RE.test(decoded) || /\s/.test(decoded)) return false;
  if (decoded.includes('/') || decoded.includes('\\')) return false;
  return true;
}

/**
 * Strictly validates a Quizlet flashcard set URL without making any network calls.
 *
 * Accepts only `https://quizlet.com/...` or `https://www.quizlet.com/...` with:
 * - no embedded credentials (`user:pass@` or `@`)
 * - no explicit or default port (`:443`, `:8443`, etc.)
 * - a canonical set route: `/{id}`, `/{id}/{slug}`, `/{locale}/{id}`, or `/{locale}/{id}/{slug}`
 * - optional trailing slash
 *
 * Query strings (tracking/share parameters) and URL fragments are stripped from
 * `canonicalUrl`, and `source` is derived strictly from the numeric set ID.
 */
export function validateQuizletSetUrl(raw: string): QuizletLinkValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Paste an https://quizlet.com set link.' };
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, error: 'Link is too long.' };
  }
  if (CONTROL_CHAR_RE.test(trimmed) || /\s/.test(trimmed)) {
    return { ok: false, error: 'Link must be a single URL without spaces or line breaks.' };
  }
  if (trimmed.includes('\\')) {
    return { ok: false, error: 'Backslashes are not allowed in Quizlet links.' };
  }

  const match = trimmed.match(URL_PARTS_RE);
  if (!match) {
    if (/^http:\/\//i.test(trimmed)) {
      return { ok: false, error: 'Only https:// quizlet.com links are allowed.' };
    }
    return { ok: false, error: 'Enter a valid https://quizlet.com set link.' };
  }

  const authority = match[1];
  const rawPath = match[2] ?? '';
  const rawQuery = match[3] ?? '';
  const rawHash = match[4] ?? '';

  if (authority.includes('@')) {
    return { ok: false, error: 'Links with embedded credentials are not allowed.' };
  }
  if (authority.includes(':')) {
    return { ok: false, error: 'Links with custom or explicit ports are not allowed.' };
  }

  const host = authority.toLowerCase();
  if (!QUIZLET_ALLOWED_HOSTS.has(host)) {
    return { ok: false, error: 'Only quizlet.com or www.quizlet.com links are supported.' };
  }

  if (ENCODED_UNSAFE_RE.test(rawPath)) {
    return { ok: false, error: 'Link path contains disallowed encoded characters.' };
  }
  if (/\/{2,}/.test(rawPath)) {
    return { ok: false, error: 'Link path is not a canonical Quizlet set route.' };
  }

  const strippedPath = rawPath.replace(/^\/+/, '').replace(/\/$/, '');
  if (!strippedPath) {
    return { ok: false, error: 'Link is missing a numeric Quizlet set ID.' };
  }

  const rawSegments = strippedPath.split('/');
  for (const seg of rawSegments) {
    if (!seg) {
      return { ok: false, error: 'Link path is not a canonical Quizlet set route.' };
    }
    let decodedSeg: string;
    try {
      decodedSeg = decodeURIComponent(seg);
    } catch {
      return { ok: false, error: 'Link path contains invalid percent-encoding.' };
    }
    if (decodedSeg === '.' || decodedSeg === '..') {
      return { ok: false, error: 'Dot path segments are not allowed in Quizlet links.' };
    }
  }

  let locale: string | undefined;
  let segments = rawSegments;
  if (segments.length >= 2 && LOCALE_SEGMENT_RE.test(segments[0])) {
    locale = segments[0].toLowerCase();
    segments = segments.slice(1);
  }

  if (segments.length < 1 || segments.length > 2) {
    return { ok: false, error: 'Link path is not a canonical Quizlet set route.' };
  }

  const setId = segments[0];
  if (!NUMERIC_SET_ID_RE.test(setId)) {
    return {
      ok: false,
      error: 'Only canonical Quizlet set links with a numeric set ID are supported.',
    };
  }

  let slug: string | undefined;
  if (segments.length === 2) {
    const candidateSlug = segments[1];
    if (NON_SET_SUBROUTES.has(candidateSlug.toLowerCase())) {
      return {
        ok: false,
        error: 'Link points to a Quizlet mode or action page, not a canonical set route.',
      };
    }
    if (!isValidSlugSegment(candidateSlug)) {
      return { ok: false, error: 'Link set slug is invalid.' };
    }
    slug = candidateSlug;
  }

  const canonicalUrl = `https://quizlet.com/${setId}/`;

  // Final defense-in-depth verification using WHATWG URL parsing.
  let parsed: URL;
  try {
    parsed = new URL(canonicalUrl);
  } catch {
    return { ok: false, error: 'Enter a valid https://quizlet.com set link.' };
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== 'quizlet.com' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return { ok: false, error: 'Enter a valid https://quizlet.com set link.' };
  }

  const result: ValidatedQuizletLink = {
    ok: true,
    setId,
    source: makeQuizletSource(setId),
    canonicalUrl,
    strippedQueryOrHash: rawQuery.length > 0 || rawHash.length > 0,
    hadWww: host === 'www.quizlet.com',
  };
  if (slug !== undefined) {
    result.slug = slug;
  }
  if (locale !== undefined) {
    result.locale = locale;
  }
  return result;
}

/**
 * Recognizes when the user pasted a single standalone valid Quizlet set URL
 * into the general import text box so it can be routed to link-assisted import
 * without ever being treated as flashcard content.
 */
export function detectSingleQuizletUrl(raw: string): ValidatedQuizletLink | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return null;
  }
  const result = validateQuizletSetUrl(trimmed);
  return result.ok ? result : null;
}
