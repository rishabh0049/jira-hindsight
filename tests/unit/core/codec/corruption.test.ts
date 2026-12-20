import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  base64Encode,
  crc32,
  decodeBlob,
  decodeBlock,
  encodeBlob,
  encodeBlock,
  MAX_RAW_BYTES,
} from '@/core/codec';
import type { Compressor } from '@/core/codec';
import type { Result } from '@/shared/result';
import { checkProperty } from '@tests/support/prop';
import { instance } from '@tests/support/normBuilders';
import { deps, generateInstances, unlimited, zlibCompressor } from './helpers';

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const must = <T>(r: Result<T>): T => {
  if (!r.success) throw new Error(`unexpected failure ${r.error.code}`);
  return r.data;
};

const expectCorrupt = (r: Result<unknown>, reason?: string): void => {
  expect(r.success).toBe(false);
  if (!r.success) {
    expect(r.error.code).toBe('CORRUPT_BLOCK');
    expect(r.error.retryable).toBe(false);
    if (reason !== undefined) expect(r.error.details).toEqual({ reason });
  }
};

/** Builds a syntactically perfect envelope (valid crc, real gzip) around arbitrary text, bypassing the encoder. */
function forge(text: string, c: Compressor = zlibCompressor): string {
  const gz = c.gzip(new TextEncoder().encode(text));
  return `h1.${crc32(gz).toString(16).padStart(8, '0')}.${base64Encode(gz)}`;
}

/** Envelope around raw (already "compressed") bytes. */
const forgeBytes = (bytes: Uint8Array): string =>
  `h1.${crc32(bytes).toString(16).padStart(8, '0')}.${base64Encode(bytes)}`;

const sample = must(encodeBlock(generateInstances(40, 99), deps));
type Payload = Record<string, unknown> & { cols: Record<string, unknown[]> };
const validPayload = (): Payload =>
  JSON.parse(
    JSON.stringify({
      v: 1,
      base: 1000,
      edges: ['define>build'],
      n: 2,
      cols: {
        issue: [1, 2],
        at: [0, 5],
        edge: [0, 0],
        flags: [1, 9],
        score: [0, 35],
        q: [0, 0],
        re: [0, 0],
        present: [0, 1],
        detect: [3, 3],
      },
    }),
  ) as Payload;

describe('decodeBlock — corruption (EC-47: CORRUPT_BLOCK, never a crash)', () => {
  it('FT-13 sanity: the untouched sample decodes', () => {
    expect(must(decodeBlock(sample, deps))).toHaveLength(40);
    expect(must(decodeBlock(forge(JSON.stringify(validPayload())), deps))).toHaveLength(2);
  });

  it('FT-13a non-string input (null/undefined/number/object/array) → CORRUPT_BLOCK', () => {
    for (const v of [undefined, null, 42, {}, [], true] as unknown[]) {
      expectCorrupt(decodeBlock(v as string, deps), 'not a string');
      expectCorrupt(decodeBlob(v as string, deps), 'not a string');
    }
  });

  it('FT-13b empty string and garbage prefixes', () => {
    expectCorrupt(decodeBlock('', deps), 'bad prefix');
    expectCorrupt(decodeBlock('garbage', deps), 'bad prefix');
    expectCorrupt(decodeBlock('{"v":1}', deps), 'bad prefix');
    expectCorrupt(decodeBlock('h1', deps), 'bad prefix');
  });

  it('FT-13c unknown format version (h2., h10.) is reported as unsupported', () => {
    const body = sample.slice(3);
    expectCorrupt(decodeBlock(`h2.${body}`, deps), 'unsupported version');
    expectCorrupt(decodeBlock(`h10.${body}`, deps), 'unsupported version');
    expectCorrupt(decodeBlock(`H1.${body}`, deps), 'bad prefix');
  });

  it('FT-13d malformed header: missing separator, short/uppercase/non-hex checksum', () => {
    const [, crc, b64] = sample.split('.') as [string, string, string];
    expectCorrupt(decodeBlock(`h1.${crc}${b64}`, deps));
    expectCorrupt(decodeBlock(`h1.${crc}x${b64}`, deps), 'bad header');
    expectCorrupt(
      decodeBlock(`h1.${crc.toUpperCase().replace(/[0-9]/g, 'A')}.${b64}`, deps),
      'bad checksum field',
    );
    expectCorrupt(decodeBlock(`h1.${crc.slice(0, 7)}.${b64}`, deps));
    expectCorrupt(decodeBlock(`h1.zzzzzzzz.${b64}`, deps), 'bad checksum field');
    expectCorrupt(decodeBlock(`h1..${b64}`, deps));
  });

  it('FT-13e invalid base64 body (bad chars, bad length)', () => {
    expectCorrupt(decodeBlock('h1.00000000.@@@@', deps), 'bad base64');
    expectCorrupt(decodeBlock('h1.00000000.abc', deps), 'bad base64');
  });

  it('FT-13f a wrong checksum is caught BEFORE gunzip is attempted', () => {
    let gunzipCalls = 0;
    const spy: Compressor = {
      ...zlibCompressor,
      gunzip: (d) => (gunzipCalls++, zlibCompressor.gunzip(d)),
    };
    const [p, crc, b64] = sample.split('.') as [string, string, string];
    const flipped = (parseInt(crc, 16) ^ 1).toString(16).padStart(8, '0');
    expectCorrupt(decodeBlock(`${p}.${flipped}.${b64}`, { compressor: spy }), 'checksum mismatch');
    expect(gunzipCalls).toBe(0);
  });

  it('FT-13g every single-character substitution anywhere in the string is rejected (exhaustive on a small block)', () => {
    const small = must(encodeBlock(generateInstances(3, 1), deps));
    let tested = 0;
    for (let pos = 0; pos < small.length; pos++) {
      for (const ch of ['A', 'z', '0', '+', '.', '=', 'h', '1', 'f']) {
        if (small[pos] === ch) continue;
        const mutated = small.slice(0, pos) + ch + small.slice(pos + 1);
        expectCorrupt(decodeBlock(mutated, deps));
        tested++;
      }
    }
    expect(tested).toBeGreaterThan(500);
  });

  it('FT-13h every strict prefix (truncation) is rejected', () => {
    const small = must(encodeBlock(generateInstances(3, 2), deps));
    for (let len = 0; len < small.length; len++)
      expectCorrupt(decodeBlock(small.slice(0, len), deps));
  });

  it('FT-13i trailing garbage / extra characters are rejected', () => {
    expectCorrupt(decodeBlock(`${sample}A`, deps));
    expectCorrupt(decodeBlock(`${sample}=`, deps));
    expectCorrupt(decodeBlock(`${sample}\n`, deps));
    expectCorrupt(decodeBlock(` ${sample}`, deps));
  });

  it('FT-13j valid checksum over bytes that are not gzip → CORRUPT_BLOCK', () => {
    expectCorrupt(decodeBlock(forgeBytes(Uint8Array.from([1, 2, 3, 4, 5])), deps), 'gunzip/utf8');
    expectCorrupt(decodeBlock(forgeBytes(new Uint8Array()), deps), 'gunzip/utf8');
  });

  it('FT-13k valid gzip of invalid UTF-8 → CORRUPT_BLOCK', () => {
    const gz = zlibCompressor.gzip(Uint8Array.from([0xff, 0xfe, 0xfd]));
    expectCorrupt(decodeBlock(forgeBytes(gz), deps), 'gunzip/utf8');
  });

  it('FT-13l valid gzip of non-JSON text → CORRUPT_BLOCK (block and blob)', () => {
    expectCorrupt(decodeBlock(forge('not json {'), deps), 'json');
    expectCorrupt(decodeBlob(forge('not json {'), deps), 'json');
    expectCorrupt(decodeBlock(forge(''), deps), 'json');
  });

  it('FT-13m a decompression bomb (decompressed size > cap) is refused', () => {
    const bomb: Compressor = { ...zlibCompressor, gunzip: () => new Uint8Array(MAX_RAW_BYTES + 1) };
    expectCorrupt(decodeBlock(sample, { compressor: bomb }), 'decompressed size');
  });

  it('FT-13n a compressor that throws or returns garbage never leaks an exception', () => {
    const throwsError: Compressor = {
      ...zlibCompressor,
      gunzip: () => {
        throw new Error('zlib exploded');
      },
    };
    const throwsString: Compressor = {
      ...zlibCompressor,
      gunzip: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- deliberately non-Error
        throw 'nope';
      },
    };
    const returnsNull: Compressor = { ...zlibCompressor, gunzip: () => null as never };
    for (const c of [throwsError, throwsString, returnsNull]) {
      expectCorrupt(decodeBlock(sample, { compressor: c }));
      expectCorrupt(decodeBlob(sample, { compressor: c }));
    }
  });

  it('FT-13o even a misbehaving `deps` object cannot make decode throw', () => {
    const evil = {
      compressor: zlibCompressor,
      get maxBytes(): number {
        throw new Error('getter');
      },
    };
    expectCorrupt(decodeBlock(sample, evil), 'unexpected');
    expectCorrupt(decodeBlob(sample, evil), 'unexpected');
  });

  it('FT-13p an encoded value larger than maxBytes is rejected without decoding', () => {
    expectCorrupt(decodeBlock(sample, { ...deps, maxBytes: sample.length - 1 }), 'too large');
    expect(decodeBlock(sample, { ...deps, maxBytes: sample.length }).success).toBe(true);
  });

  it('FT-13q error values carry only fixed tokens — never the corrupt input', () => {
    const r = decodeBlock('h1.deadbeef.SECRETSECRETSECRE', deps);
    expect(JSON.stringify(r)).not.toContain('SECRET');
  });
});

describe('decodeBlock — structurally valid envelope, invalid payload (zod)', () => {
  const mutate = (fn: (p: Payload) => void): string => {
    const p = validPayload();
    fn(p);
    return forge(JSON.stringify(p));
  };

  it.each<[string, (p: Payload) => void]>([
    ['unsupported inner version', (p) => (p.v = 2)],
    ['missing version', (p) => delete p.v],
    ['negative base', (p) => (p.base = -1)],
    ['fractional base', (p) => (p.base = 1.5)],
    ['base beyond safe integer', (p) => (p.base = 2 ** 60)],
    ['n larger than the columns', (p) => (p.n = 3)],
    ['n smaller than the columns', (p) => (p.n = 1)],
    ['absurd n (1e12) with tiny columns', (p) => (p.n = 1e12)],
    ['absurd n (> MAX_BLOCK_INSTANCES)', (p) => (p.n = 5_000_000)],
    ['negative n', (p) => (p.n = -1)],
    ['a column shorter than n', (p) => p.cols.score?.pop()],
    ['a column longer than n', (p) => p.cols.score?.push(1)],
    ['a column missing', (p) => delete p.cols.detect],
    ['an extra column', (p) => (p.cols.bogus = [0, 0])],
    ['an extra top-level key', (p) => (p.extra = 1)],
    ['edge index beyond the table', (p) => (p.cols.edge = [0, 3])],
    ['edge index beyond 63', (p) => (p.cols.edge = [0, 64])],
    ['negative edge index', (p) => (p.cols.edge = [0, -1])],
    ['illegal edge in the table (backward)', (p) => (p.edges = ['build>define'])],
    ['illegal edge in the table (done>agent)', (p) => (p.edges = ['done>agent'])],
    ['unknown stage in the table', (p) => (p.edges = ['alpha>beta'])],
    ['inner version as a string', (p) => Object.assign(p, { v: '1' })],
    ['edges not an array', (p) => Object.assign(p, { edges: 'define>build' })],
    ['non-string edge entry', (p) => Object.assign(p, { edges: [1] })],
    ['edge string too long', (p) => Object.assign(p, { edges: ['define>' + 'x'.repeat(40)] })],
    ['a column that is not an array', (p) => Object.assign(p.cols, { score: { length: 2 } })],
    ['edge table too large', (p) => (p.edges = Array.from({ length: 65 }, () => 'define>build'))],
    ['reserved flag bit set (512)', (p) => (p.cols.flags = [1, 512])],
    ['flags beyond u16', (p) => (p.cols.flags = [1, 70_000])],
    ['score 101', (p) => (p.cols.score = [0, 101])],
    ['fractional score', (p) => (p.cols.score = [0, 1.5])],
    ['string in a numeric column', (p) => (p.cols.issue = [1, '2'])],
    ['null in a numeric column', (p) => (p.cols.at = [0, null])],
    ['questions beyond u8', (p) => (p.cols.q = [0, 256])],
    ['present beyond u16', (p) => (p.cols.present = [0, 65_536])],
    [
      'timestamp overflow (base + offset > 2^53)',
      (p) => {
        p.base = Number.MAX_SAFE_INTEGER;
        p.cols.at = [0, 5];
      },
    ],
    ['cols as an array', (p) => Object.assign(p, { cols: [] })],
  ])('FT-13r rejects: %s', (_name, fn) => {
    expectCorrupt(decodeBlock(mutate(fn), deps));
  });

  it('FT-13r2 absurd lengths are rejected quickly and with bounded memory (1M-cell bad column; n=1 with a huge column)', () => {
    const n = 300_000;
    const bigBad = Array.from({ length: n }, () => 'x');
    const zeros = Array.from({ length: n }, () => 0);
    const cols = {
      issue: bigBad,
      at: zeros,
      edge: zeros,
      flags: zeros,
      score: zeros,
      q: zeros,
      re: zeros,
      present: zeros,
      detect: zeros,
    };
    const t = performance.now();
    expectCorrupt(
      decodeBlock(forge(JSON.stringify({ v: 1, base: 0, edges: ['define>build'], n, cols })), deps),
      'column value',
    );
    expectCorrupt(
      decodeBlock(
        forge(JSON.stringify({ v: 1, base: 0, edges: ['define>build'], n: 1, cols })),
        deps,
      ),
      'column length',
    );
    expect(performance.now() - t).toBeLessThan(3000);
  });

  it('FT-13s JSON `null`, a bare number and a string are not blocks', () => {
    for (const text of ['null', '0', '"x"', 'true', '[]', '{}'])
      expectCorrupt(decodeBlock(forge(text), deps));
  });

  it('FT-13t a generic blob is not accepted as an instance block (and vice versa it IS a valid blob)', () => {
    const blob = must(encodeBlob({ edges: [], hello: 'world' }, deps));
    expectCorrupt(decodeBlock(blob, deps));
    const blk = must(encodeBlock([instance()], deps));
    expect(must(decodeBlob<{ v: number }>(blk, deps)).v).toBe(1);
  });
});

describe('codec fuzz — decoders never throw and never accept garbage', () => {
  it('FT-13u arbitrary strings → CORRUPT_BLOCK (property)', async () => {
    await checkProperty(
      fc.property(
        fc.oneof(fc.string({ maxLength: 120 }), fc.string({ unit: 'binary', maxLength: 120 })),
        (s) => {
          expectCorrupt(decodeBlock(s, deps));
          expectCorrupt(decodeBlob(s, deps));
        },
      ),
      { numRuns: 500 },
    );
  });

  it('FT-13v well-formed prefix + random base64 body (and random checksum) → CORRUPT_BLOCK (property)', async () => {
    const b64 = fc.string({
      unit: fc.constantFrom(...BASE64_CHARS.split(''), '='),
      maxLength: 200,
    });
    const hex = fc.string({
      unit: fc.constantFrom(...'0123456789abcdef'.split('')),
      minLength: 8,
      maxLength: 8,
    });
    await checkProperty(
      fc.property(hex, b64, (h, body) => {
        const text = `h1.${h}.${body}`;
        expect(() => decodeBlock(text, deps)).not.toThrow();
        expect(() => decodeBlob(text, deps)).not.toThrow();
        expectCorrupt(decodeBlock(text, deps));
      }),
      { numRuns: 400 },
    );
  });

  it('FT-13w random bytes under a CORRECT checksum fail inside gunzip/JSON/zod, never throw (property)', async () => {
    await checkProperty(
      fc.property(fc.uint8Array({ maxLength: 300 }), (bytes) => {
        expectCorrupt(decodeBlock(forgeBytes(bytes), deps));
        expectCorrupt(decodeBlob(forgeBytes(bytes), deps));
      }),
      { numRuns: 400 },
    );
  });

  it('FT-13x any JSON value inside a valid envelope is either a valid block or CORRUPT_BLOCK (property)', async () => {
    await checkProperty(
      fc.property(fc.jsonValue(), (v) => {
        const r = decodeBlock(forge(JSON.stringify(v)), deps);
        if (!r.success) expectCorrupt(r);
      }),
      { numRuns: 400 },
    );
  });

  it('FT-13y single-character mutations of real blocks are always rejected (property)', async () => {
    const encoded = must(encodeBlock(generateInstances(60, 123), deps));
    await checkProperty(
      fc.property(
        fc.nat({ max: encoded.length - 1 }),
        fc.constantFrom(...BASE64_CHARS.split(''), '.', '=', ' '),
        (pos, ch) => {
          fc.pre(encoded[pos] !== ch);
          expectCorrupt(decodeBlock(encoded.slice(0, pos) + ch + encoded.slice(pos + 1), deps));
        },
      ),
      { numRuns: 600 },
    );
  });

  it('FT-13z decoders accept encoder output for any random instance list (cross-check with the identity property)', async () => {
    await checkProperty(
      fc.property(
        fc.integer({ min: 0, max: 300 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        (n, seed) => {
          const list = generateInstances(n, seed);
          expect(must(decodeBlock(must(encodeBlock(list, unlimited)), unlimited))).toEqual(list);
        },
      ),
      { numRuns: 60 },
    );
  });
});
