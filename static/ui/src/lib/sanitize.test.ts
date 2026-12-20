import { describe, expect, it } from 'vitest';
import { sanitizeDeep, sanitizeText } from './sanitize';

describe('sanitizeText', () => {
  it('removes bidi overrides, embeddings, isolates, zero-width space, word joiner, BOM and C0/C1 controls', () => {
    expect(
      sanitizeText('a\u202Eb\u202Ac\u2066d\u2069e\u200Bf\u2060g\uFEFFh\u0000i\u0007j\u009Fk'),
    ).toBe('abcdefghijk');
  });
  it('keeps what real text needs: newlines, tabs, LRM/RLM, ZWJ/ZWNJ, emoji, RTL scripts', () => {
    const keep = 'line1\nline2\ttab \u200Eltr\u200F می\u200Cخواهم 👩\u200D💻 שלום مرحبا';
    expect(sanitizeText(keep)).toBe(keep);
  });
  it('is idempotent', () => {
    const once = sanitizeText('x\u202Ey\u200Bz');
    expect(sanitizeText(once)).toBe(once);
  });
});

describe('sanitizeDeep', () => {
  it('cleans strings and keys at any depth and leaves other types alone', () => {
    const out = sanitizeDeep({
      'k\u202E': [1, true, null, { name: 'a\u200Bb', n: 2 }],
      s: 'x\u2066y',
    });
    expect(out).toEqual({ k: [1, true, null, { name: 'ab', n: 2 }], s: 'xy' });
  });
  it('does not pollute prototypes and keeps __proto__ as an inert own key', () => {
    const hostile = JSON.parse(
      '{"__proto__":{"polluted":true},"a":{"__proto__":{"x":1}}}',
    ) as unknown;
    const out = sanitizeDeep(hostile) as Record<string, unknown>;
    expect(Object.hasOwn(out, '__proto__')).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect((out as { polluted?: unknown }).polluted).toBeUndefined();
  });
  it('stops descending at a fixed depth instead of overflowing the stack', () => {
    let deep: unknown = 'leaf\u200B';
    for (let i = 0; i < 5000; i++) deep = { next: deep };
    expect(() => sanitizeDeep(deep)).not.toThrow();
  });
  it('handles very long strings quickly', () => {
    const long = `${'a'.repeat(1_000_000)}\u202E`;
    expect(sanitizeText(long)).toHaveLength(1_000_000);
  });
});
