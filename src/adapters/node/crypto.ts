/**
 * `CryptoPort` over `node:crypto`. Randomness is the only non-deterministic piece in the system and lives here,
 * outside `core`/`app`, so tests can substitute a seeded fake.
 */
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual as nodeTimingSafeEqual,
} from 'node:crypto';
import type { CryptoPort } from '../../app/ports';

/** Upper bound for `randomHex` (guards accidental huge allocations; 1 KiB of entropy is plenty for ids/salts). */
export const MAX_RANDOM_BYTES = 1024;

export function randomHex(bytes: number): string {
  if (!Number.isInteger(bytes) || bytes < 0 || bytes > MAX_RANDOM_BYTES) {
    // Programmer error (never user input): fail loudly rather than return weak/empty secrets.
    throw new RangeError(`randomHex: bytes must be an integer in [0, ${MAX_RANDOM_BYTES}]`);
  }
  return randomBytes(bytes).toString('hex');
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function hmacHex(key: string, input: string): string {
  return createHmac('sha256', key).update(input, 'utf8').digest('hex');
}

/**
 * Constant-time string equality that is safe for inputs of different lengths.
 * `crypto.timingSafeEqual` throws on unequal lengths (and an early length check would leak the secret's length),
 * so both sides are first reduced to fixed-length SHA-256 digests which are then compared in constant time.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return nodeTimingSafeEqual(da, db);
}

export function createNodeCrypto(): CryptoPort {
  return { randomHex, sha256Hex, hmacHex, timingSafeEqual };
}
