/**
 * Key-value storage port (Forge KVS semantics). Only get/set/delete/transact are used on correctness paths —
 * NEVER `query` (eventually consistent). Every method returns a Result; adapters map SDK errors to AppError:
 *   value > 240 KiB / key invalid → STORAGE_LIMIT · throttled → RATE_LIMITED (retryable) · other → UPSTREAM.
 *
 * Limits mirrored by the in-memory fake: value ≤ 240 KiB, key ≤ 500 chars, transaction ≤ 25 ops (each key once, ≤ 4 MB).
 */
import type { Result } from '../../shared/result';

export interface SetOptions {
  /** Expire the key after this many seconds. */
  ttlSeconds?: number;
}

export type TransactOp =
  | { type: 'set'; key: string; value: unknown; ttlSeconds?: number }
  | { type: 'delete'; key: string };

export const KVS_MAX_VALUE_BYTES = 240 * 1024;
export const KVS_MAX_KEY_CHARS = 500;
export const KVS_MAX_TRANSACT_OPS = 25;

export interface StoragePort {
  /** `undefined` ⇒ key absent (or expired). Strongly consistent. */
  get<T>(key: string): Promise<Result<T | undefined>>;
  /** Batch of strongly-consistent reads. Missing keys are absent from the map. */
  getMany<T>(keys: readonly string[]): Promise<Result<Map<string, T>>>;
  set(key: string, value: unknown, options?: SetOptions): Promise<Result<void>>;
  /** Atomic create-if-absent (Forge `keyPolicy: 'FAIL_IF_EXISTS'`). `true` ⇒ created, `false` ⇒ already existed. */
  setIfAbsent(key: string, value: unknown, options?: SetOptions): Promise<Result<boolean>>;
  delete(key: string): Promise<Result<void>>;
  /** Atomic multi-key write (≤ 25 ops). All-or-nothing. */
  transact(ops: readonly TransactOp[]): Promise<Result<void>>;
}
