/**
 * Deterministic `CryptoPort` + a real gzip `CompressorPort` for tests (tests may import Node built-ins).
 */
import { createHash, createHmac, timingSafeEqual as nodeTimingSafeEqual } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { CompressorPort, CryptoPort } from '@/app/ports';

export interface FakeCryptoOptions {
  /** Namespaces the random stream (different seeds ⇒ different hex). Default `'fake-crypto'`. */
  seed?: string;
  /** `true` ⇒ `randomHex(n)` returns the zero-padded call counter (readable ids: `00000001`). Default false. */
  readable?: boolean;
}

/**
 * `randomHex` is a deterministic counter-driven stream (`sha256(seed:counter:block)`), so two runs of the same
 * scenario produce the same ids and different calls never repeat. Hash/HMAC are the real implementations.
 *
 * @example
 * const crypto = new FakeCrypto();
 * crypto.randomHex(8); // 16 hex chars, stable across runs
 * crypto.calls;        // 1
 */
export class FakeCrypto implements CryptoPort {
  private counter = 0;
  private readonly seed: string;
  private readonly readable: boolean;

  constructor(options: FakeCryptoOptions = {}) {
    this.seed = options.seed ?? 'fake-crypto';
    this.readable = options.readable ?? false;
  }

  /** Number of `randomHex` calls so far. */
  get calls(): number {
    return this.counter;
  }

  randomHex(bytes: number): string {
    const n = Math.max(0, Math.floor(bytes));
    this.counter += 1;
    if (n === 0) return '';
    if (this.readable)
      return this.counter
        .toString(16)
        .padStart(n * 2, '0')
        .slice(-n * 2);
    let out = '';
    for (let block = 0; out.length < n * 2; block += 1) {
      out += createHash('sha256')
        .update(`${this.seed}:${String(this.counter)}:${String(block)}`)
        .digest('hex');
    }
    return out.slice(0, n * 2);
  }

  sha256Hex(input: string): string {
    return createHash('sha256').update(input, 'utf8').digest('hex');
  }

  hmacHex(key: string, input: string): string {
    return createHmac('sha256', key).update(input, 'utf8').digest('hex');
  }

  timingSafeEqual(a: string, b: string): boolean {
    const x = Buffer.from(a, 'utf8');
    const y = Buffer.from(b, 'utf8');
    if (x.length !== y.length) {
      // Burn comparable time, then report inequality (never short-circuit on length alone).
      nodeTimingSafeEqual(x, x);
      return false;
    }
    return nodeTimingSafeEqual(x, y);
  }
}

/** Real gzip (zlib, header mtime 0 ⇒ byte-deterministic output) returning detached `Uint8Array`s. */
export const realCompressor: CompressorPort = {
  gzip(data: Uint8Array): Uint8Array {
    return new Uint8Array(gzipSync(data));
  },
  gunzip(data: Uint8Array): Uint8Array {
    return new Uint8Array(gunzipSync(data));
  },
};
