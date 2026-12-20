/**
 * Canonical JSON: object keys sorted recursively, so equal values always serialise to identical bytes.
 * Used for hashing (settings hash) and for deterministic chunk/aggregate output ("same ids ⇒ same bytes").
 * `undefined` properties are dropped (like JSON.stringify); NaN/±Infinity serialise as null (like JSON.stringify).
 */
export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(src).sort()) {
      const v = src[key];
      if (v !== undefined) out[key] = canonicalize(v);
    }
    return out;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}
