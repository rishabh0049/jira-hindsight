/**
 * "Clarification asked" lexicon (plan/04 §3). English default + pluggable extra terms.
 *
 * Extra terms come from project settings (already validated upstream to letters/digits/space/'/-), but this module
 * never trusts that: every term is trimmed, whitespace-collapsed, regex-escaped, length-capped and de-duplicated,
 * so a hostile or malformed lexicon can neither inject regex syntax nor cause catastrophic backtracking (the
 * resulting pattern is a flat alternation of literals — no nested quantifiers).
 *
 * Word boundaries are Unicode-aware (`\p{L}\p{N}_` lookarounds) because `\b` is ASCII-only in JS, which would make
 * non-English extra terms (e.g. "aclaración") never match.
 */

/** Default English lexicon, as regex source fragments (spaces are matched as `\s+`). Mirrors plan/04 §3. */
export const DEFAULT_LEXICON_SOURCES: readonly string[] = [
  'clarif(?:y|ication)',
  'unclear',
  'not\\s+clear',
  'what\\s+do\\s+you\\s+mean',
  '(?:could|can)\\s+you\\s+(?:confirm|explain|share)',
  'any\\s+(?:update|info)',
  'which\\s+(?:one|env|version)',
  'do\\s+we\\s+have',
  'where\\s+(?:is|are)',
  'how\\s+should',
  'not\\s+sure',
  'confused',
  'missing',
];

/** Upper bounds that keep a pathological settings value from producing an enormous regex. */
export const MAX_EXTRA_TERMS = 200;
export const MAX_EXTRA_TERM_LENGTH = 80;

const WORD = '[\\p{L}\\p{N}_]';
const REGEX_META = /[.*+?^${}()|[\]\\/]/g;

/**
 * Escapes a literal for use inside a `u`-flag regex. Only syntax characters may be escaped in unicode mode
 * (an escaped `-` outside a class is a SyntaxError), so `-` is deliberately left alone.
 */
export function escapeRegex(literal: string): string {
  return literal.replace(REGEX_META, '\\$&');
}

/** Normalises one extra term, or returns null when it is unusable (empty / too long / not a string). */
function cleanTerm(term: unknown): string | null {
  if (typeof term !== 'string') return null;
  const t = term.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (t.length === 0 || t.length > MAX_EXTRA_TERM_LENGTH) return null;
  return t;
}

/**
 * Builds the sentence-matching regex: default English terms OR any extra term, case-insensitive, Unicode word
 * boundaries. The returned regex has no `g`/`y` flag, so `.test()` is stateless and safe to share/cache.
 */
export function buildLexiconRegex(extra: readonly string[]): RegExp {
  const extras: string[] = [];
  const seen = new Set<string>();
  const list: readonly unknown[] = Array.isArray(extra) ? extra : [];
  for (const raw of list) {
    const t = cleanTerm(raw);
    if (t === null) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    extras.push(escapeRegex(t).replace(/ /g, '\\s+'));
    if (extras.length >= MAX_EXTRA_TERMS) break;
  }
  extras.sort(); // deterministic pattern regardless of settings order
  const alternation = [...DEFAULT_LEXICON_SOURCES, ...extras].join('|');
  // Safe: every extra term was escaped above; the pattern is a flat alternation of literals.
  // eslint-disable-next-line security/detect-non-literal-regexp
  return new RegExp(`(?<!${WORD})(?:${alternation})(?!${WORD})`, 'iu');
}

// Small bounded memo: countQuestions runs once per comment, the lexicon is the same for a whole sync.
const CACHE_LIMIT = 16;
const cache = new Map<string, RegExp>();

/** Cached {@link buildLexiconRegex}. Safe: the regex is stateless and the key fully determines it. */
export function lexiconFor(extra: readonly string[] | undefined): RegExp {
  const list = Array.isArray(extra) ? extra : [];
  const key = list.length === 0 ? '' : JSON.stringify(list);
  const hit = cache.get(key);
  if (hit) return hit;
  const built = buildLexiconRegex(list);
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, built);
  return built;
}
