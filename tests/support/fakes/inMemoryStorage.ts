/**
 * High-fidelity in-memory `StoragePort` modelling the Forge KVS limits and failure modes
 * (verified against developer.atlassian.com/platform/forge/limits-kvs-ce, 2026-12):
 *  - key: 1..500 chars matching `^(?!\s+$)[a-zA-Z0-9:._\s#-]+$`
 *  - value: JSON (never `null`/`undefined`), ≤ 240 KiB UTF-8, nesting depth ≤ 31
 *  - transact: ≤ 25 ops, each key once, ≤ 4 MB payload, atomic, counts as ONE write
 *  - throughput: 4,000 reads/min and 4,000 writes/min per installation, request size rounded up to 10 KB units
 *  - TTL: expired keys are invisible to every read/`setIfAbsent`
 *
 * Values are stored as JSON text, so reads/writes can never alias caller objects and non-JSON data (Date, Map,
 * undefined properties…) degrades exactly like it would through the platform.
 *
 * Port methods NEVER throw: every problem (limit, fault, rate limit, fake bug) is a `Result` failure.
 */
import type { ClockPort, SetOptions, StoragePort, TransactOp } from '@/app/ports';
import { KVS_MAX_KEY_CHARS, KVS_MAX_TRANSACT_OPS, KVS_MAX_VALUE_BYTES } from '@/app/ports';
import type { Ms } from '@/core/types';
import type { AppError, Result } from '@/shared/result';
import { appError, fail, ok } from '@/shared/result';
import type { ErrorCode } from '@/shared/vocab';
import { FakeClock } from './fakeClock';

export type StorageOp = 'get' | 'getMany' | 'set' | 'setIfAbsent' | 'delete' | 'transact';

export const KVS_MAX_TRANSACT_BYTES = 4 * 1024 * 1024;
export const KVS_MAX_DEPTH = 31;
export const KVS_RATE_UNIT_BYTES = 10 * 1024;
export const KVS_RATE_WINDOW_MS = 60_000;
/** Real Forge key grammar (the `-` is moved to the end of the class; same character set as the docs' regex). */
export const KVS_KEY_PATTERN = /^(?!\s+$)[a-zA-Z0-9:._\s#-]+$/;

export interface StorageLimits {
  maxValueBytes: number;
  maxKeyChars: number;
  maxTransactOps: number;
  maxTransactBytes: number;
  maxDepth: number;
  /** Max keys per `getMany` (Forge documents none; set to exercise adapters that chunk). */
  maxBatchKeys: number;
}

export interface InMemoryStorageOptions {
  /** Time source for TTL / rate windows / latency. Default: a fresh `FakeClock`. */
  clock?: ClockPort;
  limits?: Partial<StorageLimits>;
  /** Reads per rolling minute (10 KB units). Default unlimited; real platform: 4000. */
  readsPerMinute?: number;
  /** Writes per rolling minute (10 KB units; a transaction counts as one). Default unlimited; real: 4000. */
  writesPerMinute?: number;
  /** Keep a per-call log in `calls` (default true). */
  recordCalls?: boolean;
  /**
   * Real KVS sweeps expired keys lazily (up to ~48 h): an expired key is invisible to reads but still blocks
   * `setIfAbsent` (`FAIL_IF_EXISTS`). Model that with `lingerMs` (default 0 = swept immediately).
   */
  lingerMs?: number;
}

export interface StorageCallInfo {
  op: StorageOp;
  keys: readonly string[];
  /** Serialised payload bytes of the request (0 for reads/deletes). */
  bytes: number;
  /** 1-based call number across all ops. */
  seq: number;
  at: Ms;
}

export interface StorageCallRecord extends StorageCallInfo {
  ok: boolean;
  code?: ErrorCode;
}

export interface FaultOptions {
  /** Failure to return (default: retryable `UPSTREAM`). A bare `ErrorCode` builds a default error for it. */
  error?: AppError | ErrorCode;
  /** `true` ⇒ the operation IS applied but the caller still gets the failure (lost acknowledgement). */
  afterCommit?: boolean;
  /** How many calls to fail (default 1 for `failNext`, unlimited for `failWhen`/`failAfter`). */
  times?: number;
}

export interface FaultHandle {
  /** How many calls this fault has failed so far. */
  readonly hits: number;
  /** Stop injecting. */
  cancel(): void;
}

export interface StorageSnapshot {
  readonly takenAt: Ms;
  readonly entries: readonly (readonly [key: string, json: string, expiresAt: Ms | undefined])[];
}

interface Entry {
  readonly json: string;
  readonly bytes: number;
  readonly expiresAt: Ms | undefined;
}

interface Fault {
  readonly id: number;
  readonly matches: (call: StorageCallInfo) => boolean;
  skip: number;
  remaining: number;
  hits: number;
  readonly error: AppError;
  readonly afterCommit: boolean;
  cancelled: boolean;
}

interface Prepared {
  readonly json: string;
  readonly bytes: number;
}

type RateKind = 'read' | 'write';
interface RateEntry {
  readonly at: Ms;
  readonly cost: number;
}

function defaultError(code: ErrorCode): AppError {
  return appError(code, `Injected ${code} fault`, { details: { injected: true } });
}

function toAppError(error: AppError | ErrorCode | undefined): AppError {
  if (error === undefined)
    return appError('UPSTREAM', 'Injected storage failure', {
      retryable: true,
      details: { injected: true },
    });
  return typeof error === 'string' ? defaultError(error) : error;
}

/** Nesting depth of serialised JSON text (objects/arrays only), computed without re-parsing. */
function jsonDepth(json: string): number {
  let depth = 0;
  let max = 0;
  let inString = false;
  for (let i = 0; i < json.length; i += 1) {
    const c = json.charCodeAt(i);
    if (inString) {
      if (c === 92)
        i += 1; // backslash: skip the escaped char
      else if (c === 34) inString = false;
    } else if (c === 34) inString = true;
    else if (c === 123 || c === 91) {
      depth += 1;
      if (depth > max) max = depth;
    } else if (c === 125 || c === 93) depth -= 1;
  }
  return max;
}

/**
 * @example
 * const clock = new FakeClock();
 * const storage = new InMemoryStorage({ clock });
 * await storage.set('mf:PK', { seq: 1 }, { ttlSeconds: 60 });
 *
 * storage.failNext('transact');                       // next transact → UPSTREAM failure
 * storage.failAfter(2, 'set', 'UPSTREAM');            // crash: 2 more sets succeed, every later set fails
 * storage.failWhen((c) => c.keys.some((k) => k.startsWith('mf:')), undefined, { afterCommit: true });
 * const snap = storage.snapshot();                    // persisted state at the "crash" point
 * const fresh = new InMemoryStorage({ clock }); fresh.restore(snap);
 */
export class InMemoryStorage implements StoragePort {
  readonly clock: ClockPort;
  readonly limits: StorageLimits;
  /** Total JSON bytes committed by set/setIfAbsent(created)/transact since construction (or `resetStats`). */
  bytesWritten = 0;
  /** Total JSON bytes returned by get/getMany. */
  bytesRead = 0;
  readonly opCounts: Record<StorageOp, number> = {
    get: 0,
    getMany: 0,
    set: 0,
    setIfAbsent: 0,
    delete: 0,
    transact: 0,
  };
  /** Per-call log (disable with `recordCalls: false` for very chatty perf tests). */
  readonly calls: StorageCallRecord[] = [];

  private data = new Map<string, Entry>();
  private readonly faults: Fault[] = [];
  private faultSeq = 0;
  private callSeq = 0;
  private latencyMs = 0;
  private readonly readsPerMinute: number;
  private readonly writesPerMinute: number;
  private readonly rate: Record<RateKind, RateEntry[]> = { read: [], write: [] };
  private readonly recordCalls: boolean;
  private readonly lingerMs: number;
  /** Expired-but-unswept keys: invisible, but they still block `setIfAbsent` until the mapped time. */
  private readonly ghosts = new Map<string, Ms>();

  constructor(options: InMemoryStorageOptions = {}) {
    this.clock = options.clock ?? new FakeClock();
    this.limits = {
      maxValueBytes: KVS_MAX_VALUE_BYTES,
      maxKeyChars: KVS_MAX_KEY_CHARS,
      maxTransactOps: KVS_MAX_TRANSACT_OPS,
      maxTransactBytes: KVS_MAX_TRANSACT_BYTES,
      maxDepth: KVS_MAX_DEPTH,
      maxBatchKeys: Number.POSITIVE_INFINITY,
      ...options.limits,
    };
    this.readsPerMinute = options.readsPerMinute ?? Number.POSITIVE_INFINITY;
    this.writesPerMinute = options.writesPerMinute ?? Number.POSITIVE_INFINITY;
    this.recordCalls = options.recordCalls ?? true;
    this.lingerMs = Math.max(0, options.lingerMs ?? 0);
  }

  // ───────────────────────────── StoragePort ─────────────────────────────

  async get<T>(key: string): Promise<Result<T | undefined>> {
    return this.run<T | undefined>('get', [key], 0, () => {
      const bad = this.validateKey(key);
      if (bad) return fail(bad);
      const entry = this.live(key);
      if (entry === undefined) return ok(undefined);
      this.bytesRead += entry.bytes;
      this.chargeExtra('read', entry.bytes);
      return ok(JSON.parse(entry.json) as T);
    });
  }

  async getMany<T>(keys: readonly string[]): Promise<Result<Map<string, T>>> {
    return this.run<Map<string, T>>('getMany', keys, 0, () => {
      if (keys.length > this.limits.maxBatchKeys) {
        return this.err(
          'STORAGE_LIMIT',
          `getMany: ${String(keys.length)} keys exceed the batch limit of ${String(this.limits.maxBatchKeys)}`,
        );
      }
      for (const key of keys) {
        const bad = this.validateKey(key);
        if (bad) return fail(bad);
      }
      const out = new Map<string, T>();
      let bytes = 0;
      for (const key of keys) {
        const entry = this.live(key);
        if (entry === undefined) continue;
        bytes += entry.bytes;
        out.set(key, JSON.parse(entry.json) as T);
      }
      this.bytesRead += bytes;
      this.chargeExtra('read', bytes);
      return ok(out);
    });
  }

  async set(key: string, value: unknown, options?: SetOptions): Promise<Result<void>> {
    const prep = this.prepare(value);
    return this.run<undefined>('set', [key], prep.ok ? prep.value.bytes : 0, () => {
      const bad = this.validateWrite(key, prep, options?.ttlSeconds);
      if (bad) return fail(bad);
      if (!prep.ok) return fail(prep.error);
      this.commit(key, prep.value, options?.ttlSeconds);
      return ok(undefined);
    });
  }

  async setIfAbsent(key: string, value: unknown, options?: SetOptions): Promise<Result<boolean>> {
    const prep = this.prepare(value);
    return this.run<boolean>('setIfAbsent', [key], prep.ok ? prep.value.bytes : 0, () => {
      const bad = this.validateWrite(key, prep, options?.ttlSeconds);
      if (bad) return fail(bad);
      if (!prep.ok) return fail(prep.error);
      if (this.live(key) !== undefined) return ok(false);
      if (this.blockedByGhost(key)) return ok(false);
      this.commit(key, prep.value, options?.ttlSeconds);
      return ok(true);
    });
  }

  async delete(key: string): Promise<Result<void>> {
    return this.run<undefined>('delete', [key], 0, () => {
      const bad = this.validateKey(key);
      if (bad) return fail(bad);
      this.data.delete(key);
      this.ghosts.delete(key);
      return ok(undefined);
    });
  }

  async transact(ops: readonly TransactOp[]): Promise<Result<void>> {
    const keys = ops.map((o) => {
      const key = (o as { key?: unknown } | null)?.key;
      return typeof key === 'string' ? key : '';
    });
    return this.run<undefined>('transact', keys, 0, () => {
      if (ops.length > this.limits.maxTransactOps) {
        return this.err(
          'STORAGE_LIMIT',
          `transact: ${String(ops.length)} operations exceed the limit of ${String(this.limits.maxTransactOps)}`,
        );
      }
      const seen = new Set<string>();
      const staged: { key: string; prep: Prepared | undefined; ttl: number | undefined }[] = [];
      let totalBytes = 0;
      for (const op of ops) {
        const type = (op as { type?: unknown } | null)?.type;
        if (type !== 'set' && type !== 'delete')
          return this.err('VALIDATION', `transact: unknown operation type ${JSON.stringify(type)}`);
        const badKey = this.validateKey(op.key);
        if (badKey) return fail(badKey);
        if (seen.has(op.key))
          return this.err('VALIDATION', `transact: key "${op.key}" appears more than once`);
        seen.add(op.key);
        totalBytes += op.key.length;
        if (op.type === 'delete') {
          staged.push({ key: op.key, prep: undefined, ttl: undefined });
          continue;
        }
        const prep = this.prepare(op.value);
        const bad = this.validateWrite(op.key, prep, op.ttlSeconds);
        if (bad) return fail(bad);
        if (!prep.ok) return fail(prep.error);
        totalBytes += prep.value.bytes;
        staged.push({ key: op.key, prep: prep.value, ttl: op.ttlSeconds });
      }
      if (totalBytes > this.limits.maxTransactBytes) {
        return this.err(
          'STORAGE_LIMIT',
          `transact: payload of ${String(totalBytes)} bytes exceeds ${String(this.limits.maxTransactBytes)}`,
        );
      }
      // All-or-nothing: apply to a copy, then swap.
      const next = new Map(this.data);
      const now = this.clock.now();
      for (const s of staged) {
        this.ghosts.delete(s.key);
        if (s.prep === undefined) next.delete(s.key);
        else next.set(s.key, this.entryOf(s.prep, s.ttl, now));
      }
      this.data = next;
      for (const s of staged) if (s.prep !== undefined) this.bytesWritten += s.prep.bytes;
      return ok(undefined);
    });
  }

  // ───────────────────────────── fault injection ─────────────────────────────

  /**
   * Fail the next `times` (default 1) calls of `op` (`'*'` = any op). Returns a handle.
   * @example storage.failNext('transact'); const r = await storage.transact(ops); // r.success === false
   */
  failNext(
    op: StorageOp | '*',
    error?: AppError | ErrorCode,
    options: Omit<FaultOptions, 'error'> = {},
  ): FaultHandle {
    return this.addFault(
      (c) => op === '*' || c.op === op,
      0,
      options.times ?? 1,
      error,
      options.afterCommit ?? false,
    );
  }

  /**
   * Fail every call for which `predicate` is true (until cancelled, or `options.times` hits).
   * @example storage.failWhen((c) => c.keys.some((k) => k.startsWith('chunk:')));
   */
  failWhen(
    predicate: (call: StorageCallInfo) => boolean,
    error?: AppError | ErrorCode,
    options: Omit<FaultOptions, 'error'> = {},
  ): FaultHandle {
    return this.addFault(
      predicate,
      0,
      options.times ?? Number.POSITIVE_INFINITY,
      error,
      options.afterCommit ?? false,
    );
  }

  /**
   * Crash simulation: the first `n` calls of `op` succeed, then every following call of `op` fails
   * (`options.times` limits how many). Failures are returned, never thrown.
   * @example storage.failAfter(3, 'set'); // 3 sets work, the 4th and later fail
   */
  failAfter(
    n: number,
    op: StorageOp | '*',
    error?: AppError | ErrorCode,
    options: Omit<FaultOptions, 'error'> = {},
  ): FaultHandle {
    return this.addFault(
      (c) => op === '*' || c.op === op,
      Math.max(0, n),
      options.times ?? Number.POSITIVE_INFINITY,
      error,
      options.afterCommit ?? false,
    );
  }

  /** Remove every injected fault. */
  clearFaults(): void {
    for (const f of this.faults) f.cancelled = true;
    this.faults.length = 0;
  }

  /** Every operation first waits `ms` of virtual time on the clock (0 disables). */
  latency(ms: number): void {
    this.latencyMs = Math.max(0, ms);
  }

  // ───────────────────────────── inspection (never counted, never rate limited) ─────────────────────────────

  /** Live (unexpired) keys, sorted; optionally those starting with `prefix`. */
  keys(prefix = ''): string[] {
    this.purgeExpired();
    return [...this.data.keys()].filter((k) => k.startsWith(prefix)).sort();
  }

  has(key: string): boolean {
    return this.live(key) !== undefined;
  }

  /** Deep copy of all live entries as plain values, keys sorted. */
  dump(): Record<string, unknown> {
    this.purgeExpired();
    const out: Record<string, unknown> = {};
    for (const key of [...this.data.keys()].sort()) {
      const entry = this.data.get(key);
      if (entry !== undefined) out[key] = JSON.parse(entry.json);
    }
    return out;
  }

  /** Stored JSON size of a live key (undefined when absent). */
  sizeOf(key: string): number | undefined {
    return this.live(key)?.bytes;
  }

  /** Total stored JSON bytes of all live values. */
  totalBytes(): number {
    this.purgeExpired();
    let total = 0;
    for (const e of this.data.values()) total += e.bytes;
    return total;
  }

  /** Absolute expiry (epoch ms) of a live key, or undefined when it has no TTL / does not exist. */
  expiresAt(key: string): Ms | undefined {
    return this.live(key)?.expiresAt;
  }

  /**
   * Writes entries bypassing counters, faults, rate limits and latency (test setup). Still validates limits and
   * throws on invalid input — setup mistakes should be loud.
   */
  seed(entries: Readonly<Record<string, unknown>>, options?: SetOptions): void {
    for (const [key, value] of Object.entries(entries)) {
      const prep = this.prepare(value);
      const bad = this.validateWrite(key, prep, options?.ttlSeconds);
      if (bad) throw new Error(`InMemoryStorage.seed(${key}): ${bad.message}`);
      if (!prep.ok) throw new Error(`InMemoryStorage.seed(${key}): ${prep.error.message}`);
      this.ghosts.delete(key);
      this.data.set(key, this.entryOf(prep.value, options?.ttlSeconds, this.clock.now()));
    }
  }

  /** Persisted state only (data + TTLs). In-flight state (faults, rate windows, latency) is not captured. */
  snapshot(): StorageSnapshot {
    this.purgeExpired();
    return {
      takenAt: this.clock.now(),
      entries: [...this.data.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, e]) => [k, e.json, e.expiresAt] as const),
    };
  }

  /** Replace persisted state with `snap` (everything written since is lost); in-flight state is reset. */
  restore(snap: StorageSnapshot): void {
    const next = new Map<string, Entry>();
    for (const [key, json, expiresAt] of snap.entries) {
      next.set(key, { json, bytes: Buffer.byteLength(json, 'utf8'), expiresAt });
    }
    this.data = next;
    this.ghosts.clear();
    this.restart();
  }

  /** Process restart: data survives, in-flight state (faults, latency, rate windows) does not. */
  restart(): void {
    this.clearFaults();
    this.latencyMs = 0;
    this.rate.read.length = 0;
    this.rate.write.length = 0;
  }

  /** Zero the counters and call log (data untouched). */
  resetStats(): void {
    this.bytesRead = 0;
    this.bytesWritten = 0;
    for (const op of Object.keys(this.opCounts) as StorageOp[]) this.opCounts[op] = 0;
    this.calls.length = 0;
    this.callSeq = 0;
  }

  // ───────────────────────────── internals ─────────────────────────────

  private addFault(
    matches: (call: StorageCallInfo) => boolean,
    skip: number,
    remaining: number,
    error: AppError | ErrorCode | undefined,
    afterCommit: boolean,
  ): FaultHandle {
    const fault: Fault = {
      id: (this.faultSeq += 1),
      matches,
      skip,
      remaining,
      hits: 0,
      error: toAppError(error),
      afterCommit,
      cancelled: false,
    };
    this.faults.push(fault);
    return {
      get hits() {
        return fault.hits;
      },
      cancel: () => {
        fault.cancelled = true;
        const i = this.faults.indexOf(fault);
        if (i >= 0) this.faults.splice(i, 1);
      },
    };
  }

  private async run<T>(
    op: StorageOp,
    keys: readonly string[],
    requestBytes: number,
    execute: () => Result<T>,
  ): Promise<Result<T>> {
    try {
      await Promise.resolve();
      if (this.latencyMs > 0) await this.clock.sleep(this.latencyMs);
      this.callSeq += 1;
      this.opCounts[op] += 1;
      const info: StorageCallInfo = {
        op,
        keys,
        bytes: requestBytes,
        seq: this.callSeq,
        at: this.clock.now(),
      };
      const result = this.dispatch(op, info, execute);
      if (this.recordCalls) {
        this.calls.push(
          result.success ? { ...info, ok: true } : { ...info, ok: false, code: result.error.code },
        );
      }
      return result;
    } catch (cause) {
      // A throw here is a bug in the fake itself; surface it as a failure so it cannot hide behind a thrown port call.
      const message = cause instanceof Error ? cause.message : String(cause);
      return fail(
        appError('INTERNAL', `InMemoryStorage internal error: ${message}`, { retryable: false }),
      );
    }
  }

  private dispatch<T>(op: StorageOp, info: StorageCallInfo, execute: () => Result<T>): Result<T> {
    const isRead = op === 'get' || op === 'getMany';
    const kind: RateKind = isRead ? 'read' : 'write';
    const cost = isRead
      ? 1
      : op === 'transact'
        ? 1
        : Math.max(1, Math.ceil(info.bytes / KVS_RATE_UNIT_BYTES));
    const limited = this.checkRate(kind, cost);
    if (limited) return fail(limited);

    for (const fault of [...this.faults]) {
      if (fault.cancelled || !fault.matches(info)) continue;
      if (fault.skip > 0) {
        fault.skip -= 1;
        continue;
      }
      if (fault.remaining <= 0) continue;
      fault.remaining -= 1;
      fault.hits += 1;
      if (fault.afterCommit) execute();
      return fail(fault.error);
    }
    return execute();
  }

  private limitFor(kind: RateKind): number {
    return kind === 'read' ? this.readsPerMinute : this.writesPerMinute;
  }

  private checkRate(kind: RateKind, cost: number): AppError | undefined {
    const limit = this.limitFor(kind);
    const entries = this.rate[kind];
    const now = this.clock.now();
    while (entries.length > 0 && (entries[0]?.at ?? now) <= now - KVS_RATE_WINDOW_MS)
      entries.shift();
    let used = 0;
    for (const e of entries) used += e.cost;
    if (used + cost > limit) {
      let freed = 0;
      let retryAfterMs = KVS_RATE_WINDOW_MS;
      for (const e of entries) {
        freed += e.cost;
        retryAfterMs = e.at + KVS_RATE_WINDOW_MS - now;
        if (used - freed + cost <= limit) break;
      }
      return appError('RATE_LIMITED', `KVS ${kind} throttled (TOO_MANY_REQUESTS)`, {
        retryable: true,
        details: { kind, limitPerMinute: limit, retryAfterMs: Math.max(1, retryAfterMs) },
      });
    }
    entries.push({ at: now, cost });
    return undefined;
  }

  /** Extra read cost for payloads above one 10 KB unit (the first unit was charged up front). */
  private chargeExtra(kind: RateKind, bytes: number): void {
    const extra = Math.ceil(bytes / KVS_RATE_UNIT_BYTES) - 1;
    if (extra > 0) this.rate[kind].push({ at: this.clock.now(), cost: extra });
  }

  private live(key: string): Entry | undefined {
    const entry = this.data.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt !== undefined && entry.expiresAt <= this.clock.now()) {
      this.expire(key, entry);
      return undefined;
    }
    return entry;
  }

  private purgeExpired(): void {
    const now = this.clock.now();
    for (const [key, entry] of this.data) {
      if (entry.expiresAt !== undefined && entry.expiresAt <= now) this.expire(key, entry);
    }
  }

  private expire(key: string, entry: Entry): void {
    this.data.delete(key);
    if (this.lingerMs > 0 && entry.expiresAt !== undefined) {
      this.ghosts.set(key, entry.expiresAt + this.lingerMs);
    }
  }

  private blockedByGhost(key: string): boolean {
    const until = this.ghosts.get(key);
    if (until === undefined) return false;
    if (until <= this.clock.now()) {
      this.ghosts.delete(key);
      return false;
    }
    return true;
  }

  private entryOf(prep: Prepared, ttlSeconds: number | undefined, now: Ms): Entry {
    return {
      json: prep.json,
      bytes: prep.bytes,
      expiresAt: ttlSeconds === undefined ? undefined : now + ttlSeconds * 1000,
    };
  }

  private commit(key: string, prep: Prepared, ttlSeconds: number | undefined): void {
    this.ghosts.delete(key);
    this.data.set(key, this.entryOf(prep, ttlSeconds, this.clock.now()));
    this.bytesWritten += prep.bytes;
  }

  private err(code: ErrorCode, message: string): Result<never> {
    return fail(appError(code, message));
  }

  private validateKey(key: string): AppError | undefined {
    if (typeof key !== 'string' || key.length === 0)
      return appError('STORAGE_LIMIT', 'KVS key must be a non-empty string');
    if (key.length > this.limits.maxKeyChars) {
      return appError(
        'STORAGE_LIMIT',
        `KVS key of ${String(key.length)} chars exceeds ${String(this.limits.maxKeyChars)}`,
      );
    }
    if (!KVS_KEY_PATTERN.test(key))
      return appError(
        'STORAGE_LIMIT',
        `KVS key "${key.slice(0, 60)}" has characters outside [a-zA-Z0-9:._ #-]`,
      );
    return undefined;
  }

  private prepare(value: unknown): { ok: true; value: Prepared } | { ok: false; error: AppError } {
    if (value === undefined || value === null) {
      return {
        ok: false,
        error: appError('VALIDATION', 'KVS cannot persist null/undefined values'),
      };
    }
    let json: string | undefined;
    try {
      json = JSON.stringify(value);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      return {
        ok: false,
        error: appError('VALIDATION', `KVS value is not JSON-serialisable: ${message}`),
      };
    }
    if (typeof json !== 'string')
      return { ok: false, error: appError('VALIDATION', 'KVS value is not JSON-serialisable') };
    return { ok: true, value: { json, bytes: Buffer.byteLength(json, 'utf8') } };
  }

  /** Key, ttl, size and depth validation for one write. Serialisation errors are reported by the caller. */
  private validateWrite(
    key: string,
    prep: { ok: true; value: Prepared } | { ok: false; error: AppError },
    ttlSeconds: number | undefined,
  ): AppError | undefined {
    const badKey = this.validateKey(key);
    if (badKey) return badKey;
    if (ttlSeconds !== undefined && (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0)) {
      return appError(
        'VALIDATION',
        `KVS ttlSeconds must be a positive finite number, got ${String(ttlSeconds)}`,
      );
    }
    if (!prep.ok) return prep.error;
    if (prep.value.bytes > this.limits.maxValueBytes) {
      return appError(
        'STORAGE_LIMIT',
        `KVS value of ${String(prep.value.bytes)} bytes exceeds ${String(this.limits.maxValueBytes)}`,
        {
          details: { bytes: prep.value.bytes, key },
        },
      );
    }
    if (jsonDepth(prep.value.json) > this.limits.maxDepth) {
      return appError(
        'STORAGE_LIMIT',
        `KVS value nesting exceeds depth ${String(this.limits.maxDepth)}`,
      );
    }
    return undefined;
  }
}
