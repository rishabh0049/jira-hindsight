import { gzipSync, crc32 as zlibCrc32 } from 'node:zlib';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { base64Decode, base64Encode, crc32, fnv1a32, shardOf } from '@/core/codec';
import { InvariantError } from '@/shared/result';
import { checkProperty } from '@tests/support/prop';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('crc32 (P-CODEC primitives)', () => {
  it('U-crc-01 known vectors: "" → 0, "123456789" → 0xCBF43926, "a" → 0xE8B7BE43', () => {
    expect(crc32(new Uint8Array())).toBe(0);
    expect(crc32(utf8('123456789'))).toBe(0xcbf43926);
    expect(crc32(utf8('a'))).toBe(0xe8b7be43);
    expect(crc32(utf8('The quick brown fox jumps over the lazy dog'))).toBe(0x414fa339);
  });

  it('U-crc-02 equals node:zlib crc32 and always yields an unsigned 32-bit integer (property)', async () => {
    await checkProperty(
      fc.property(fc.uint8Array({ maxLength: 2000 }), (bytes) => {
        const v = crc32(bytes);
        expect(v).toBe(zlibCrc32(bytes));
        expect(Number.isInteger(v) && v >= 0 && v <= 0xffffffff).toBe(true);
      }),
    );
  });

  it('U-crc-03 detects every single-bit flip in a payload', () => {
    const data = utf8('hindsight block payload '.repeat(8));
    const good = crc32(data);
    for (let i = 0; i < data.length; i++) {
      for (let bit = 0; bit < 8; bit++) {
        const copy = data.slice();
        copy[i] = copy[i]! ^ (1 << bit);
        expect(crc32(copy)).not.toBe(good);
      }
    }
  });
});

describe('base64 (hand-rolled, strict)', () => {
  it('U-b64-01 RFC 4648 test vectors', () => {
    const vectors: [string, string][] = [
      ['', ''],
      ['f', 'Zg=='],
      ['fo', 'Zm8='],
      ['foo', 'Zm9v'],
      ['foob', 'Zm9vYg=='],
      ['fooba', 'Zm9vYmE='],
      ['foobar', 'Zm9vYmFy'],
    ];
    for (const [plain, enc] of vectors) {
      expect(base64Encode(utf8(plain))).toBe(enc);
      expect(base64Decode(enc)).toEqual(utf8(plain));
    }
  });

  it('U-b64-02 matches node Buffer for arbitrary bytes and round-trips (property)', async () => {
    await checkProperty(
      fc.property(fc.uint8Array({ maxLength: 3000 }), (bytes) => {
        const enc = base64Encode(bytes);
        expect(enc).toBe(Buffer.from(bytes).toString('base64'));
        expect(base64Decode(enc)).toEqual(bytes);
      }),
    );
  });

  it('U-b64-03 the full byte range survives (0x00..0xFF)', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(base64Decode(base64Encode(all))).toEqual(all);
  });

  it.each([
    ['length not a multiple of 4', 'Zm9'],
    ['character outside the alphabet', 'Zm9*'],
    ['url-safe alphabet', 'Zm9-'],
    ['whitespace', 'Zm9v\n'],
    ['padding in the middle', 'Zg==Zg=='],
    ['three pad chars', 'Z==='],
    ['only padding', '===='],
    ['non-zero trailing bits (non-canonical)', 'Zh=='],
    ['non-zero trailing bits, one pad', 'Zm9='],
    ['non-ASCII', 'Zm9é'],
  ])('U-b64-04 rejects %s', (_name, text) => {
    expect(base64Decode(text)).toBeNull();
  });
});

describe('fnv1a32 / shardOf (EC shard routing)', () => {
  it('U-shard-01 official FNV-1a 32-bit vectors', () => {
    expect(fnv1a32('')).toBe(0x811c9dc5);
    expect(fnv1a32('a')).toBe(0xe40c292c);
    expect(fnv1a32('b')).toBe(0xe70c2de5);
    expect(fnv1a32('foobar')).toBe(0xbf9cf968);
  });

  it('U-shard-02 hashes UTF-8 BYTES, not UTF-16 units (é = C3 A9, 😀 = F0 9F 98 80)', () => {
    const ref = (bytes: number[]): number => {
      let h = 0x811c9dc5n;
      for (const b of bytes) h = ((h ^ BigInt(b)) * 0x01000193n) & 0xffffffffn;
      return Number(h);
    };
    expect(fnv1a32('é')).toBe(ref([0xc3, 0xa9]));
    expect(fnv1a32('😀')).toBe(ref([0xf0, 0x9f, 0x98, 0x80]));
    expect(fnv1a32('\ud800')).toBe(ref([0xef, 0xbf, 0xbd])); // lone surrogate → U+FFFD, as TextEncoder does
  });

  it('U-shard-03 fnv1a32 matches an independent BigInt implementation (property)', async () => {
    await checkProperty(
      fc.property(fc.string({ maxLength: 40 }), (s) => {
        let h = 0x811c9dc5n;
        for (const b of utf8(s)) h = ((h ^ BigInt(b)) * 0x01000193n) & 0xffffffffn;
        expect(fnv1a32(s)).toBe(Number(h));
      }),
    );
  });

  it('U-shard-04 shardOf = fnv1a32 % 32 by default, in range, stable', () => {
    expect(shardOf('10001')).toBe(fnv1a32('10001') % 32);
    expect(shardOf('10001')).toBe(shardOf('10001'));
    expect(shardOf('x', 7)).toBe(fnv1a32('x') % 7);
    expect(shardOf('x', 1)).toBe(0);
  });

  it('U-shard-05 uniformity: 100k sequential ids land within ±15% of the mean in every one of 32 shards', () => {
    const counts = new Array<number>(32).fill(0);
    for (let id = 10_000; id < 110_000; id++) counts[shardOf(String(id))]!++;
    const mean = 100_000 / 32;
    const spread = counts.map((c) => c / mean - 1);
    const worst = Math.max(...spread.map(Math.abs));
    console.info(
      `[shardOf] 100k sequential ids → min ${Math.min(...counts)}, max ${Math.max(...counts)}, worst deviation ${(worst * 100).toFixed(2)}%`,
    );
    for (const c of counts) {
      expect(c).toBeGreaterThanOrEqual(mean * 0.85);
      expect(c).toBeLessThanOrEqual(mean * 1.15);
    }
  });

  it.each([0, -1, 1.5, Number.NaN, Infinity])(
    'U-shard-06 invalid shard count (%s) is a programmer error',
    (n) => {
      expect(() => shardOf('1', n)).toThrow(InvariantError);
    },
  );

  it('U-shard-07 gzip sanity: our crc matches the CRC32 stored in a real gzip trailer', () => {
    const data = utf8('trailer check');
    const gz = gzipSync(data);
    const trailer = gz.readUInt32LE(gz.length - 8);
    expect(crc32(data)).toBe(trailer);
  });
});
