/**
 * Text hygiene at the trust boundary (SEC-10). React already escapes every string, so this is NOT about HTML:
 * it removes characters that let a hostile status name / summary SPOOF how neighbouring text looks.
 *  - bidi embeddings / overrides / isolates (U+202A-202E, U+2066-2069): "Trojan Source"-style reordering
 *  - zero-width space / word joiner / BOM (U+200B, U+2060, U+FEFF): invisible look-alike duplicates
 *  - C0 / C1 control characters except TAB, LF, CR
 * Kept on purpose: LRM/RLM marks, ZWJ/ZWNJ (needed by Persian, Indic scripts and emoji) and every printable char,
 * so genuine RTL names render normally.
 */

const SPOOFING =
  // eslint-disable-next-line no-control-regex -- the point of this expression is to match control characters
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
const MAX_DEPTH = 32;

export function sanitizeText(text: string): string {
  return text.replace(SPOOFING, '');
}

/**
 * Returns a copy of a JSON-like value with every string (and object key) passed through `sanitizeText`.
 * Own enumerable keys only; built with `Object.fromEntries`, so a `__proto__` key stays an inert data property.
 */
export function sanitizeDeep(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return sanitizeText(value);
  if (value === null || typeof value !== 'object' || depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((v) => sanitizeDeep(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [sanitizeText(k), sanitizeDeep(v, depth + 1)]),
  );
}
