import { InvariantError } from '../../shared/result';
import { CONSTANTS } from '../constants';

const UTF8 = new TextEncoder();
const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** FNV-1a, 32-bit, over the UTF-8 bytes of `text`. Unsigned. */
export function fnv1a32(text: string): number {
  let h = FNV_OFFSET_BASIS;
  for (const b of UTF8.encode(text)) {
    h ^= b;
    h = Math.imul(h, FNV_PRIME);
  }
  return h >>> 0;
}

/** Stable shard of an issue: `fnv1a32(issueId) % shards` (default SHARDS = 32). */
export function shardOf(issueId: string, shards: number = CONSTANTS.SHARDS): number {
  if (!Number.isInteger(shards) || shards < 1) {
    throw new InvariantError(`shardOf: shards must be a positive integer (got ${shards})`);
  }
  return fnv1a32(issueId) % shards;
}
