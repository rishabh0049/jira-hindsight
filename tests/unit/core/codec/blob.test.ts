import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeBlob, encodeBlob } from '@/core/codec';
import type { Compressor } from '@/core/codec';
import type { Result } from '@/shared/result';
import { checkProperty } from '@tests/support/prop';
import { deps, unlimited, zlibCompressor } from './helpers';

const must = <T>(r: Result<T>): T => {
  if (!r.success) throw new Error(`unexpected failure ${r.error.code}`);
  return r.data;
};

describe('generic blob codec (agg / gd / rp / chunk values)', () => {
  it('P-CODEC-20 round-trips any JSON value (property)', async () => {
    await checkProperty(
      fc.property(fc.jsonValue(), (v) => {
        expect(must(decodeBlob(must(encodeBlob(v, deps)), deps))).toEqual(
          JSON.parse(JSON.stringify(v)),
        );
      }),
      { numRuns: 300 },
    );
  });

  it('P-CODEC-21 primitives, empty containers and nesting', () => {
    for (const v of [
      null,
      0,
      -1.5,
      'text',
      '',
      true,
      false,
      [],
      {},
      [[]],
      { a: { b: [1, { c: null }] } },
    ]) {
      expect(must(decodeBlob(must(encodeBlob(v, deps)), deps))).toEqual(v);
    }
  });

  it('P-CODEC-22 unicode survives, including astral characters and lone surrogates', () => {
    const v = { s: 'héllo — 日本語 😀', lone: '\ud800x\udc00' };
    expect(must(decodeBlob(must(encodeBlob(v, deps)), deps))).toEqual(v);
  });

  it('P-CODEC-23 key order is preserved (the codec does not canonicalise; callers needing byte-stable output sort first)', () => {
    const v = { z: 1, a: 2, m: { y: 1, b: 2 } };
    const out = must(decodeBlob<typeof v>(must(encodeBlob(v, deps)), deps));
    expect(Object.keys(out)).toEqual(['z', 'a', 'm']);
    expect(Object.keys(out.m)).toEqual(['y', 'b']);
  });

  it('P-CODEC-24 deterministic bytes; wire shape h1.<8 hex>.<base64>', () => {
    const v = { edges: Array.from({ length: 50 }, (_, i) => ({ id: i, rate: i / 50 })) };
    const a = must(encodeBlob(v, deps));
    expect(a).toBe(must(encodeBlob(v, deps)));
    expect(a).toMatch(/^h1\.[0-9a-f]{8}\.[A-Za-z0-9+/]+={0,2}$/);
  });

  it('P-CODEC-25 compresses repetitive JSON substantially', () => {
    const v = {
      rows: Array.from({ length: 2000 }, (_, i) => ({ edge: 'define>build', n: i % 10 })),
    };
    const raw = JSON.stringify(v).length;
    expect(must(encodeBlob(v, unlimited)).length).toBeLessThan(raw / 5);
  });

  it('P-CODEC-26 EC-45 STORAGE_LIMIT exactly above maxBytes; nothing is returned as data', () => {
    const v = { blob: Array.from({ length: 300 }, (_, i) => `${i}-${(i * 7919) % 1000}`) };
    const len = must(encodeBlob(v, unlimited)).length;
    expect(encodeBlob(v, { ...deps, maxBytes: len }).success).toBe(true);
    const over = encodeBlob(v, { ...deps, maxBytes: len - 1 });
    expect(over.success).toBe(false);
    if (!over.success) expect(over.error.code).toBe('STORAGE_LIMIT');
  });

  it('P-CODEC-27 un-serialisable values fail with INTERNAL instead of throwing', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const throwing = {
      toJSON: (): never => {
        throw new Error('nope');
      },
    };
    for (const v of [circular, 10n, undefined, () => 1, Symbol('s'), throwing, { n: 10n }]) {
      const r = encodeBlob(v, deps);
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.code).toBe('INTERNAL');
    }
  });

  it('P-CODEC-28 a failing compressor on encode is INTERNAL, not an exception', () => {
    const broken: Compressor = {
      ...zlibCompressor,
      gzip: () => {
        throw new Error('no memory');
      },
    };
    const r = encodeBlob({ a: 1 }, { compressor: broken });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.code).toBe('INTERNAL');
  });

  it('P-CODEC-29 even a misbehaving deps object cannot make encode throw', () => {
    const evil = {
      compressor: zlibCompressor,
      get maxBytes(): number {
        throw new Error('getter');
      },
    };
    const r = encodeBlob({ a: 1 }, evil);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.code).toBe('INTERNAL');
  });

  it('P-CODEC-30 decodeBlob returns UNVALIDATED data: the caller owns schema validation', () => {
    const wrongShape = must(
      decodeBlob<{ edges: string[] }>(must(encodeBlob({ edges: 'not-an-array' }, deps)), deps),
    );
    expect(typeof wrongShape.edges).toBe('string');
  });

  it('P-CODEC-31 the same string cannot be silently accepted after a byte flip (checksum covers the compressed bytes)', () => {
    const enc = must(encodeBlob({ x: 'y'.repeat(500) }, deps));
    const i = enc.length - 6;
    const flipped = enc.slice(0, i) + (enc[i] === 'A' ? 'B' : 'A') + enc.slice(i + 1);
    const r = decodeBlob(flipped, deps);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.code).toBe('CORRUPT_BLOCK');
  });
});
