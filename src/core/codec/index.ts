/**
 * Storage codec (plan/04 §10, plan/05 §1): compact, checksummed, versioned strings for Forge KVS values.
 *
 *  - `encodeBlock`/`decodeBlock`  columnar `Instance` blocks (`blk:{PK}:{shard}:{ver}`).
 *  - `encodeBlob`/`decodeBlob`    generic JSON values (`agg`, `gd`, `rp`, `chunk`).
 *  - `shardOf`                    stable issue → shard routing (`fnv1a32(issueId) % 32`).
 *
 * Failure model: encoders return `STORAGE_LIMIT` when the string would exceed `maxBytes` (nothing is published) and
 * `INTERNAL` for un-encodable input; decoders return `CORRUPT_BLOCK` for ANY checksum / format / schema problem and
 * never throw, so a damaged value can never crash a resolver — the caller serves the previous snapshot and suggests a
 * resync (EC-47). The compressor is injected: `core` has no zlib, `Buffer` or `btoa`.
 */
import { failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { Instance } from '../types';
import { packBlock, unpackBlock } from './block';
import { corrupt } from './errors';
import { open, seal } from './envelope';
import type { CodecDeps } from './envelope';

export type { CodecDeps, Compressor } from './envelope';
export { DEFAULT_MAX_BYTES, MAX_RAW_BYTES } from './envelope';
export { crc32 } from './crc32';
export { base64Decode, base64Encode } from './base64';
export { fnv1a32, shardOf } from './shard';
export { MAX_BLOCK_INSTANCES } from './block';

const encodeFailed = (): Result<never> => failWith('INTERNAL', 'Encoding failed unexpectedly');

export function encodeBlock(instances: readonly Instance[], deps: CodecDeps): Result<string> {
  try {
    const packed = packBlock(instances);
    if (!packed.success) return packed;
    return seal(JSON.stringify(packed.data), deps);
  } catch {
    return encodeFailed();
  }
}

export function decodeBlock(encoded: string, deps: CodecDeps): Result<Instance[]> {
  try {
    const json = open(encoded, deps);
    if (!json.success) return json;
    let payload: unknown;
    try {
      payload = JSON.parse(json.data);
    } catch {
      return corrupt('json');
    }
    return unpackBlock(payload);
  } catch {
    return corrupt('unexpected');
  }
}

export function encodeBlob(value: unknown, deps: CodecDeps): Result<string> {
  try {
    const json = JSON.stringify(value) as string | undefined; // undefined for undefined/function/symbol roots
    if (json === undefined) return failWith('INTERNAL', 'Value is not JSON-serialisable');
    return seal(json, deps);
  } catch {
    return encodeFailed(); // circular structures, BigInt, throwing toJSON
  }
}

/** Decodes a blob. The result is UNVALIDATED JSON: the caller must parse it with its own schema. */
export function decodeBlob<T = unknown>(encoded: string, deps: CodecDeps): Result<T> {
  try {
    const json = open(encoded, deps);
    if (!json.success) return json;
    try {
      return ok(JSON.parse(json.data) as T);
    } catch {
      return corrupt('json');
    }
  } catch {
    return corrupt('unexpected');
  }
}
