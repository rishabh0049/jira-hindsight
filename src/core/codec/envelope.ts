/**
 * Wire envelope shared by instance blocks and generic blobs:
 *
 *     h1.<crc32 hex8 of the COMPRESSED bytes>.<base64 of gzip(utf8(json))>
 *
 * The checksum is verified BEFORE decompression so a truncated/tampered value never reaches gunzip or JSON.parse.
 * Everything here returns a `Result`; nothing throws (compressor exceptions are caught and mapped).
 * The compressor is injected (`Compressor`, structurally the app's `CompressorPort`) so `core` has no zlib import.
 */
import { failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { base64Decode, base64Encode } from './base64';
import { crc32, crc32Hex } from './crc32';
import { corrupt } from './errors';

export interface Compressor {
  gzip(data: Uint8Array): Uint8Array;
  gunzip(data: Uint8Array): Uint8Array;
}

export interface CodecDeps {
  compressor: Compressor;
  /** Maximum length of the ENCODED string (default 200 KiB: margin under Forge's 240 KiB value limit). */
  maxBytes?: number;
}

export const DEFAULT_MAX_BYTES = 200 * 1024;
/** Upper bound on the decompressed JSON (guards against decompression bombs in a corrupt value). */
export const MAX_RAW_BYTES = 32 * 1024 * 1024;
export const ENVELOPE_TAG = 'h1';

const PREFIX = `${ENVELOPE_TAG}.`;
const CRC_HEX_LEN = 8;
const BODY_START = PREFIX.length + CRC_HEX_LEN + 1; // "h1." + 8 hex + "."
const CRC_HEX_RE = /^[0-9a-f]{8}$/;
const VERSION_TAG_RE = /^h\d+\./;

const UTF8_ENCODER = new TextEncoder();
const UTF8_STRICT_DECODER = new TextDecoder('utf-8', { fatal: true });

export function resolveMaxBytes(deps: CodecDeps): number | null {
  const max = deps.maxBytes ?? DEFAULT_MAX_BYTES;
  return max > 0 ? max : null; // rejects NaN, 0 and negatives
}

/** JSON text → envelope string. */
export function seal(json: string, deps: CodecDeps): Result<string> {
  const maxBytes = resolveMaxBytes(deps);
  if (maxBytes === null) return failWith('INTERNAL', 'Invalid codec size limit');
  let compressed: Uint8Array;
  try {
    compressed = deps.compressor.gzip(UTF8_ENCODER.encode(json));
  } catch {
    return failWith('INTERNAL', 'Compression failed');
  }
  const encoded = `${PREFIX}${crc32Hex(compressed)}.${base64Encode(compressed)}`;
  if (encoded.length > maxBytes) {
    return failWith('STORAGE_LIMIT', 'Encoded value exceeds the storage size limit', {
      details: { bytes: encoded.length, maxBytes },
    });
  }
  return ok(encoded);
}

/** Envelope string → JSON text. Every malformed/tampered/oversized input is `CORRUPT_BLOCK`. */
export function open(encoded: unknown, deps: CodecDeps): Result<string> {
  const maxBytes = resolveMaxBytes(deps);
  if (maxBytes === null) return failWith('INTERNAL', 'Invalid codec size limit');
  if (typeof encoded !== 'string') return corrupt('not a string');
  if (encoded.length > maxBytes) return corrupt('too large');
  if (!encoded.startsWith(PREFIX)) {
    return corrupt(VERSION_TAG_RE.test(encoded) ? 'unsupported version' : 'bad prefix');
  }
  if (encoded.charAt(BODY_START - 1) !== '.') return corrupt('bad header');
  const crcHex = encoded.slice(PREFIX.length, PREFIX.length + CRC_HEX_LEN);
  if (!CRC_HEX_RE.test(crcHex)) return corrupt('bad checksum field');

  const compressed = base64Decode(encoded.slice(BODY_START));
  if (compressed === null) return corrupt('bad base64');
  if (crc32(compressed) !== Number.parseInt(crcHex, 16)) return corrupt('checksum mismatch');

  try {
    const raw = deps.compressor.gunzip(compressed);
    if (raw.length > MAX_RAW_BYTES) return corrupt('decompressed size');
    return ok(UTF8_STRICT_DECODER.decode(raw));
  } catch {
    return corrupt('gunzip/utf8');
  }
}
