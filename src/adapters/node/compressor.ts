/**
 * `CompressorPort` over `node:zlib` (synchronous gzip/gunzip).
 *
 * - Deterministic: Node writes a zero mtime in the gzip header and we pin the level, so identical input yields
 *   byte-identical output (required for idempotent chunk writes, plan/05 §3.2).
 * - Decompression is size-capped to defeat zip bombs: stored blocks are ≤ 240 KiB compressed and a decoded block is a
 *   few MB at most, so 8 MiB leaves ample headroom while bounding memory.
 *
 * The port returns plain `Uint8Array`s and has no Result channel, so failures THROW a `CompressionError`; the codec
 * (`core/codec`) catches it and maps it to `CORRUPT_BLOCK`.
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import type { CompressorPort } from '../../app/ports';

export const DEFAULT_MAX_DECOMPRESSED_BYTES = 8 * 1024 * 1024;
const GZIP_LEVEL = 6;

export type CompressionErrorCode = 'TOO_LARGE' | 'CORRUPT';

export class CompressionError extends Error {
  readonly code: CompressionErrorCode;
  constructor(code: CompressionErrorCode, message: string) {
    super(message);
    this.name = 'CompressionError';
    this.code = code;
  }
}

export interface NodeCompressorOptions {
  /** Hard cap on the decompressed size (default 8 MiB). */
  maxDecompressedBytes?: number;
}

export function createNodeCompressor(options: NodeCompressorOptions = {}): CompressorPort {
  const maxOutput = options.maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES;
  if (!Number.isInteger(maxOutput) || maxOutput < 1) {
    throw new RangeError('maxDecompressedBytes must be a positive integer');
  }
  return {
    gzip(data: Uint8Array): Uint8Array {
      return new Uint8Array(gzipSync(data, { level: GZIP_LEVEL }));
    },
    gunzip(data: Uint8Array): Uint8Array {
      try {
        return new Uint8Array(gunzipSync(data, { maxOutputLength: maxOutput }));
      } catch (cause) {
        const code: unknown = cause instanceof Error ? Reflect.get(cause, 'code') : undefined;
        if (code === 'ERR_BUFFER_TOO_LARGE') {
          throw new CompressionError('TOO_LARGE', `Decompressed size exceeds ${maxOutput} bytes`);
        }
        throw new CompressionError('CORRUPT', 'Data is not a valid gzip stream');
      }
    },
  };
}
