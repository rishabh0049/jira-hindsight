/** Hashing / randomness / compression injected so `core` and `app` stay pure and deterministic under test. */
export interface CryptoPort {
  /** Cryptographically random lowercase hex string of `bytes` bytes (2×bytes chars). */
  randomHex(bytes: number): string;
  sha256Hex(input: string): string;
  /** HMAC-SHA256 hex digest. */
  hmacHex(key: string, input: string): string;
  /** Constant-time string comparison (secrets). */
  timingSafeEqual(a: string, b: string): boolean;
}

export interface CompressorPort {
  gzip(data: Uint8Array): Uint8Array;
  gunzip(data: Uint8Array): Uint8Array;
}
