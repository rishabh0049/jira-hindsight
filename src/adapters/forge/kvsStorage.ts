/**
 * `StoragePort` over `@forge/kvs` (v2). The SDK is injected (`KvsClient`) so unit tests use a fake; the real wiring
 * lives in `sdk.ts`.
 *
 * Guarantees:
 *  - never throws: every SDK failure becomes an AppError via `kvsErrorToAppError` (SPIKE S4 table in `kvsErrors.ts`);
 *  - limits are enforced BEFORE any network call (key ≤ 500 chars, value ≤ 240 KiB JSON, transaction ≤ 25 ops with
 *    unique keys and ≤ 4 MB) and reported as `STORAGE_LIMIT`;
 *  - only strongly-consistent `get`/`set`/`delete`/`transact` are used — never `query` (eventually consistent);
 *  - `getMany` reads with bounded parallelism (10) to respect the 1,000 RPS/install and 4,000 reads/min budgets.
 */
import type { LoggerPort, SetOptions, StoragePort, TransactOp } from '../../app/ports';
import { KVS_MAX_KEY_CHARS, KVS_MAX_TRANSACT_OPS, KVS_MAX_VALUE_BYTES } from '../../app/ports';
import { fail, failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { classifyKvsError, isKvsNotFound, kvsErrorToAppError } from './kvsErrors';
import type { KvsOp } from './kvsErrors';

export type KvsTtlUnit = 'SECONDS' | 'MINUTES' | 'HOURS' | 'DAYS';
export interface KvsTtl {
  value: number;
  unit: KvsTtlUnit;
}
export type KvsSetOptions =
  { ttl?: KvsTtl } | { keyPolicy: 'OVERRIDE' | 'FAIL_IF_EXISTS'; ttl?: KvsTtl };

export interface KvsTransactionBuilder {
  set(
    key: string,
    value: unknown,
    entity?: undefined,
    options?: { ttl?: KvsTtl },
  ): KvsTransactionBuilder;
  delete(key: string): KvsTransactionBuilder;
  execute(): Promise<void>;
}

/** The slice of `@forge/kvs`'s `kvs` object this adapter needs. */
export interface KvsClient {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, options?: KvsSetOptions): Promise<unknown>;
  delete(key: string): Promise<unknown>;
  transact(): KvsTransactionBuilder;
}

export const KVS_GET_MANY_CONCURRENCY = 10;
export const KVS_MAX_TRANSACTION_BYTES = 4 * 1024 * 1024;

export interface KvsStorageDeps {
  kvs: KvsClient;
  logger?: LoggerPort;
  /** Override for tests; defaults to 10. */
  getManyConcurrency?: number;
}

const TTL_UNITS: readonly (readonly [KvsTtlUnit, number])[] = [
  ['DAYS', 86_400],
  ['HOURS', 3_600],
  ['MINUTES', 60],
];

/** Largest unit that divides evenly, keeping SDK values small (7 d → `{7,'DAYS'}`, 20 min → `{20,'MINUTES'}`). */
export function toKvsTtl(ttlSeconds: number): Result<KvsTtl> {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    return failWith('VALIDATION', 'ttlSeconds must be a positive number', {
      details: { reason: 'ttl' },
    });
  }
  const seconds = Math.ceil(ttlSeconds);
  for (const [unit, size] of TTL_UNITS) {
    if (seconds % size === 0) return ok({ value: seconds / size, unit });
  }
  return ok({ value: seconds, unit: 'SECONDS' });
}

/** UTF-8 byte length of the JSON form of `value`; `undefined` when it cannot be serialised (undefined, circular, bigint). */
export function jsonByteLength(value: unknown): number | undefined {
  try {
    // JSON.stringify returns undefined (typed as string) for undefined/functions/symbols.
    const json = JSON.stringify(value) as string | undefined;
    return json === undefined ? undefined : Buffer.byteLength(json, 'utf8');
  } catch {
    return undefined;
  }
}

function limitError(reason: string, details?: Record<string, unknown>): Result<never> {
  return failWith('STORAGE_LIMIT', `Storage limit exceeded: ${reason}`, {
    retryable: false,
    details: { reason, ...details },
  });
}

function checkKey(key: string): Result<void> {
  if (key.length === 0) return limitError('key_empty');
  if (key.length > KVS_MAX_KEY_CHARS) return limitError('key_too_long', { chars: key.length });
  return ok(undefined);
}

function checkValue(value: unknown): Result<number> {
  const bytes = jsonByteLength(value);
  if (bytes === undefined) {
    return failWith('VALIDATION', 'Value is not JSON-serialisable', {
      details: { reason: 'value_unserialisable' },
    });
  }
  if (bytes > KVS_MAX_VALUE_BYTES) {
    return limitError('value_too_large', { bytes, maxBytes: KVS_MAX_VALUE_BYTES });
  }
  return ok(bytes);
}

function ttlOption(ttlSeconds: number | undefined): Result<{ ttl?: KvsTtl }> {
  if (ttlSeconds === undefined) return ok({});
  const ttl = toKvsTtl(ttlSeconds);
  return ttl.success ? ok({ ttl: ttl.data }) : ttl;
}

export function createKvsStorage(deps: KvsStorageDeps): StoragePort {
  const { kvs, logger } = deps;
  const concurrency = Math.max(1, Math.floor(deps.getManyConcurrency ?? KVS_GET_MANY_CONCURRENCY));

  const toFailure = (err: unknown, op: KvsOp): Result<never> => {
    const error = kvsErrorToAppError(err, op);
    if (classifyKvsError(err) === 'UNKNOWN') {
      logger?.warn('[kvsStorage.classify] unrecognised storage error', {
        op,
        status: typeof error.details?.status === 'number' ? error.details.status : undefined,
        code: typeof error.details?.code === 'string' ? error.details.code : undefined,
      });
    }
    return fail(error);
  };

  async function get<T>(key: string): Promise<Result<T | undefined>> {
    const k = checkKey(key);
    if (!k.success) return k;
    try {
      return ok(await kvs.get<T>(key));
    } catch (err) {
      if (isKvsNotFound(err)) return ok(undefined);
      return toFailure(err, 'get');
    }
  }

  async function getMany<T>(keys: readonly string[]): Promise<Result<Map<string, T>>> {
    const unique = [...new Set(keys)];
    for (const key of unique) {
      const k = checkKey(key);
      if (!k.success) return k;
    }
    const found = new Map<string, T>();
    let nextIndex = 0;
    let firstFailureIndex = Number.POSITIVE_INFINITY;
    let firstFailure: Result<never> | undefined;
    const worker = async (): Promise<void> => {
      while (firstFailure === undefined) {
        const index = nextIndex;
        nextIndex += 1;
        const key = unique[index];
        if (key === undefined) return;
        const r = await get<T>(key);
        if (!r.success) {
          // Deterministic: report the failure of the lowest key index seen.
          if (index < firstFailureIndex) {
            firstFailureIndex = index;
            firstFailure = r;
          }
          return;
        }
        if (r.data !== undefined) found.set(key, r.data);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, unique.length) }, () => worker()));
    return firstFailure ?? ok(found);
  }

  async function writeOne(
    op: 'set' | 'setIfAbsent',
    key: string,
    value: unknown,
    options: SetOptions | undefined,
  ): Promise<Result<boolean>> {
    const k = checkKey(key);
    if (!k.success) return k;
    const v = checkValue(value);
    if (!v.success) return v;
    const ttl = ttlOption(options?.ttlSeconds);
    if (!ttl.success) return ttl;
    const sdkOptions: KvsSetOptions | undefined =
      op === 'setIfAbsent'
        ? { ...ttl.data, keyPolicy: 'FAIL_IF_EXISTS' }
        : ttl.data.ttl
          ? ttl.data
          : undefined;
    try {
      if (sdkOptions === undefined) await kvs.set(key, value);
      else await kvs.set(key, value, sdkOptions);
      return ok(true);
    } catch (err) {
      // SPIKE S4: "already exists" detection for FAIL_IF_EXISTS is table-driven in kvsErrors.ts.
      if (op === 'setIfAbsent' && classifyKvsError(err) === 'KEY_EXISTS') return ok(false);
      return toFailure(err, op);
    }
  }

  async function set(key: string, value: unknown, options?: SetOptions): Promise<Result<void>> {
    const r = await writeOne('set', key, value, options);
    return r.success ? ok(undefined) : r;
  }

  function setIfAbsent(
    key: string,
    value: unknown,
    options?: SetOptions,
  ): Promise<Result<boolean>> {
    return writeOne('setIfAbsent', key, value, options);
  }

  async function del(key: string): Promise<Result<void>> {
    const k = checkKey(key);
    if (!k.success) return k;
    try {
      await kvs.delete(key);
      return ok(undefined);
    } catch (err) {
      if (isKvsNotFound(err)) return ok(undefined); // deleting an absent key is a no-op
      return toFailure(err, 'delete');
    }
  }

  async function transact(ops: readonly TransactOp[]): Promise<Result<void>> {
    if (ops.length === 0) return ok(undefined);
    if (ops.length > KVS_MAX_TRANSACT_OPS) {
      return limitError('transaction_too_many_ops', {
        ops: ops.length,
        maxOps: KVS_MAX_TRANSACT_OPS,
      });
    }
    const seen = new Set<string>();
    let totalBytes = 0;
    const ttls = new Map<number, KvsTtl>();
    for (const [index, op] of ops.entries()) {
      const k = checkKey(op.key);
      if (!k.success) return k;
      if (seen.has(op.key)) return limitError('transaction_duplicate_key');
      seen.add(op.key);
      if (op.type === 'set') {
        const v = checkValue(op.value);
        if (!v.success) return v;
        totalBytes += v.data;
        const ttl = ttlOption(op.ttlSeconds);
        if (!ttl.success) return ttl;
        if (ttl.data.ttl) ttls.set(index, ttl.data.ttl);
      }
    }
    if (totalBytes > KVS_MAX_TRANSACTION_BYTES) {
      return limitError('transaction_too_large', {
        bytes: totalBytes,
        maxBytes: KVS_MAX_TRANSACTION_BYTES,
      });
    }
    try {
      let tx = kvs.transact();
      for (const [index, op] of ops.entries()) {
        if (op.type === 'delete') {
          tx = tx.delete(op.key);
          continue;
        }
        const ttl = ttls.get(index);
        tx =
          ttl === undefined
            ? tx.set(op.key, op.value)
            : tx.set(op.key, op.value, undefined, { ttl });
      }
      await tx.execute();
      return ok(undefined);
    } catch (err) {
      return toFailure(err, 'transact');
    }
  }

  return { get, getMany, set, setIfAbsent, delete: del, transact };
}
