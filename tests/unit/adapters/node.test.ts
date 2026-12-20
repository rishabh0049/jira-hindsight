import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  CompressionError,
  createNodeAdapters,
  createNodeCompressor,
  createNodeCrypto,
  hmacHex,
  randomHex,
  sha256Hex,
  timingSafeEqual,
} from '@/adapters/node';

describe('node crypto adapter', () => {
  it('sha256Hex matches the NIST test vector for "abc"', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('hmacHex matches the RFC 4231 test case 2', () => {
    expect(hmacHex('Jefe', 'what do ya want for nothing?')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
  });

  it('randomHex returns 2x chars, lowercase hex, and is not constant', () => {
    const a = randomHex(16);
    const b = randomHex(16);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
    expect(randomHex(0)).toBe('');
  });

  it.each([-1, 1.5, Number.NaN, 1025])('randomHex rejects invalid size %s', (n) => {
    expect(() => randomHex(n)).toThrow(RangeError);
  });

  it('timingSafeEqual is correct and safe for different lengths / empty / unicode', () => {
    expect(timingSafeEqual('secret', 'secret')).toBe(true);
    expect(timingSafeEqual('secret', 'secreT')).toBe(false);
    expect(timingSafeEqual('secret', 'secret-and-more')).toBe(false);
    expect(timingSafeEqual('', '')).toBe(true);
    expect(timingSafeEqual('', 'x')).toBe(false);
    expect(timingSafeEqual('héllo✓', 'héllo✓')).toBe(true);
    expect(timingSafeEqual('héllo✓', 'hello✓')).toBe(false);
  });

  it('createNodeCrypto exposes the full CryptoPort', () => {
    const c = createNodeCrypto();
    expect(Object.keys(c).sort()).toEqual(['hmacHex', 'randomHex', 'sha256Hex', 'timingSafeEqual']);
  });
});

describe('node compressor adapter', () => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  it('round-trips arbitrary bytes, including empty and binary data', () => {
    const c = createNodeCompressor();
    for (const data of [
      new Uint8Array(0),
      enc.encode('hello hello hello'),
      Uint8Array.from({ length: 5000 }, (_, i) => i % 251),
    ]) {
      expect(c.gunzip(c.gzip(data))).toEqual(data);
    }
  });

  it('is deterministic: identical input yields byte-identical output (idempotent chunk writes)', () => {
    const c = createNodeCompressor();
    const data = enc.encode(JSON.stringify({ a: [1, 2, 3], b: 'x'.repeat(1000) }));
    expect(c.gzip(data)).toEqual(c.gzip(data));
  });

  it('actually compresses repetitive data', () => {
    const c = createNodeCompressor();
    const data = enc.encode('abc'.repeat(10_000));
    expect(c.gzip(data).length).toBeLessThan(data.length / 10);
  });

  it('refuses a zip bomb: decompressed size over the cap throws CompressionError(TOO_LARGE)', () => {
    const bomb = gzipSync(Buffer.alloc(2 * 1024 * 1024, 0)); // ~2 KB compressed, 2 MiB inflated
    expect(bomb.length).toBeLessThan(10_000);
    const c = createNodeCompressor({ maxDecompressedBytes: 1024 * 1024 });
    expect(() => c.gunzip(bomb)).toThrow(CompressionError);
    try {
      c.gunzip(bomb);
    } catch (e) {
      expect((e as CompressionError).code).toBe('TOO_LARGE');
    }
  });

  it('default cap (8 MiB) allows a 7 MiB payload and rejects a 9 MiB one', () => {
    const c = createNodeCompressor();
    expect(c.gunzip(gzipSync(Buffer.alloc(7 * 1024 * 1024, 1))).length).toBe(7 * 1024 * 1024);
    expect(() => c.gunzip(gzipSync(Buffer.alloc(9 * 1024 * 1024, 1)))).toThrow(CompressionError);
  });

  it('maps garbage / truncated streams to CompressionError(CORRUPT)', () => {
    const c = createNodeCompressor();
    const good = c.gzip(enc.encode('some payload that is long enough to truncate'));
    for (const bad of [
      enc.encode('not gzip at all'),
      good.slice(0, good.length - 6),
      new Uint8Array(0),
    ]) {
      try {
        c.gunzip(bad);
        expect.unreachable('should have thrown');
      } catch (e) {
        expect(e).toBeInstanceOf(CompressionError);
        expect((e as CompressionError).code).toBe('CORRUPT');
      }
    }
  });

  it('rejects a nonsensical cap at construction', () => {
    expect(() => createNodeCompressor({ maxDecompressedBytes: 0 })).toThrow(RangeError);
    expect(() => createNodeCompressor({ maxDecompressedBytes: 1.5 })).toThrow(RangeError);
  });

  it('createNodeAdapters wires both ports', () => {
    const a = createNodeAdapters({ compressor: { maxDecompressedBytes: 4096 } });
    expect(dec.decode(a.compressor.gunzip(a.compressor.gzip(enc.encode('ok'))))).toBe('ok');
    expect(a.crypto.sha256Hex('')).toHaveLength(64);
  });
});
