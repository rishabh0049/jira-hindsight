/**
 * `useAsync`: minimal data-fetching hook for `Result`-returning calls (plan/06 §4.3).
 *
 * Guarantees
 *  - Stale responses are ignored: a slower earlier request can never overwrite a newer one, and nothing is
 *    applied after unmount or after deps change (run-id + AbortController).
 *  - The first render after a deps change already reports `loading` (no flash of the previous key's data
 *    unless `keepPreviousData`).
 *  - Optional in-memory cache keyed by `cacheKey`: cached data is shown immediately and revalidated
 *    (stale-while-revalidate). `fn` receives `ctx.cached`, so conditional fetches (`ifSeq`) are one line:
 *
 *      useAsync(async ({ cached }) => {
 *        const r = await call('getOverview', { projectKey, mode, ...(cached ? { ifSeq: cached.seq } : {}) });
 *        return r.success && 'notModified' in r.data && cached ? ok(cached) : mapResult(r, narrow);
 *      }, [projectKey, mode], { cacheKey: `overview:${projectKey}:${mode}` });
 *
 *  - `error` with `status === 'success'` means a BACKGROUND refresh failed; `data` is the last good value.
 *  - Optional retry (retryable errors only, exponential back-off + jitter, honours `retryAfterSec`) and
 *    optional polling (paused while the tab is hidden).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { DependencyList } from 'react';
import { appError, fail } from '@shared/result';
import type { AppError, Result } from '@shared/result';

export type AsyncStatus = 'idle' | 'loading' | 'success' | 'error';
export type AsyncReason = 'initial' | 'reload' | 'poll' | 'revalidate';

export interface AsyncContext<T> {
  signal: AbortSignal;
  /** Last known good data for this cache key / hook instance (undefined on first load). */
  cached: T | undefined;
  reason: AsyncReason;
}

export type AsyncFn<T> = (ctx: AsyncContext<T>) => Promise<Result<T>>;

export interface RetryOptions {
  /** Extra attempts after the first (0 = none). */
  attempts: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export interface UseAsyncOptions<T> {
  /** `false` keeps the hook `idle` (e.g. waiting for a project key). Default true. */
  enabled?: boolean;
  /** Enables the shared in-memory cache. Include everything that changes the response. */
  cacheKey?: string | null;
  /** Cache entries younger than this skip the network on mount. Default 0 (always revalidate). */
  freshMs?: number;
  /** Keep the previous data visible while a new deps-key loads. Default false. */
  keepPreviousData?: boolean;
  retry?: RetryOptions;
  /** Poll interval, or a function of the latest data returning ms / null to stop. */
  refreshIntervalMs?: number | ((data: T | undefined) => number | null);
}

export interface AsyncState<T> {
  status: AsyncStatus;
  data: T | undefined;
  error: AppError | undefined;
  /** A background request is in flight while `data` is shown. */
  isRefreshing: boolean;
  /** When `data` was last received (ms epoch). */
  updatedAt: number | undefined;
  /** Forces a new request. Resolves when it settles (or is superseded). */
  reload: () => Promise<void>;
  /** Replaces `data` without a request (e.g. with a mutation's response). Also updates the cache. */
  setData: (next: T) => void;
}

// ───────────── shared cache ─────────────

interface CacheEntry {
  data: unknown;
  at: number;
}
const MAX_CACHE_ENTRIES = 100;
const cache = new Map<string, CacheEntry>();

function cacheGet(key: string | null | undefined): CacheEntry | undefined {
  if (key === null || key === undefined) return undefined;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit); // LRU bump
  }
  return hit;
}

/** Read without the LRU bump: safe to call during render. */
function cachePeek(key: string | null | undefined): CacheEntry | undefined {
  return key === null || key === undefined ? undefined : cache.get(key);
}

function cacheSet(key: string | null | undefined, data: unknown, at: number): void {
  if (key === null || key === undefined) return;
  cache.delete(key);
  cache.set(key, { data, at });
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

/** Clears the whole cache or every key starting with `prefix` (e.g. after a mutation or on project switch). */
export function clearAsyncCache(prefix?: string): void {
  if (prefix === undefined) {
    cache.clear();
    return;
  }
  for (const key of [...cache.keys()]) if (key.startsWith(prefix)) cache.delete(key);
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- caller states the cached type
export function peekAsyncCache<T>(key: string): T | undefined {
  return cache.get(key)?.data as T | undefined;
}

// ───────────── retry helper ─────────────

const DEFAULT_BASE_DELAY_MS = 1000;
const DEFAULT_MAX_DELAY_MS = 30_000;

export function retryDelayMs(error: AppError, attempt: number, opts: RetryOptions): number {
  const base = opts.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const max = opts.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const hinted = error.details?.retryAfterSec;
  if (typeof hinted === 'number' && Number.isFinite(hinted) && hinted > 0) {
    return Math.min(hinted * 1000, max);
  }
  const jitter = 0.7 + Math.random() * 0.6;
  return Math.min(base * 2 ** attempt * jitter, max);
}

/** Indirection so control-flow analysis does not assume the signal stays un-aborted across awaits. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** Runs `fn`, retrying retryable failures. Never throws: a throwing `fn` becomes an INTERNAL failure. */
export async function retryResult<T>(
  fn: () => Promise<Result<T>>,
  opts: RetryOptions,
  signal: AbortSignal,
): Promise<Result<T>> {
  for (let attempt = 0; ; attempt++) {
    let result: Result<T>;
    try {
      result = await fn();
    } catch {
      result = fail(appError('INTERNAL', 'Unexpected error.', { retryable: false }));
    }
    if (result.success || isAborted(signal)) return result;
    if (attempt >= opts.attempts || !result.error.retryable) return result;
    await sleep(retryDelayMs(result.error, attempt, opts), signal);
    if (isAborted(signal)) return result;
  }
}

// ───────────── store ─────────────

interface Snapshot<T> {
  token: object | null;
  status: AsyncStatus;
  data: T | undefined;
  error: AppError | undefined;
  isRefreshing: boolean;
  updatedAt: number | undefined;
}

const EMPTY: Snapshot<never> = {
  token: null,
  status: 'idle',
  data: undefined,
  error: undefined,
  isRefreshing: false,
  updatedAt: undefined,
};

class AsyncStore<T> {
  private snap: Snapshot<T> = EMPTY;
  private readonly listeners = new Set<() => void>();
  private runId = 0;
  private controller: AbortController | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private getFn: (() => AsyncFn<T>) | null = null;
  private getOpts: (() => UseAsyncOptions<T>) | null = null;
  private token: object | null = null;
  /** Last good data for the CURRENT key only (never another key's data, even with keepPreviousData). */
  private lastGood: T | undefined = undefined;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): Snapshot<T> => this.snap;

  private set(next: Snapshot<T>): void {
    this.snap = next;
    for (const l of [...this.listeners]) l();
  }

  start(token: object, getFn: () => AsyncFn<T>, getOpts: () => UseAsyncOptions<T>): void {
    this.cancel();
    this.token = token;
    this.getFn = getFn;
    this.getOpts = getOpts;
    const opts = getOpts();
    if (!(opts.enabled ?? true)) {
      this.set({ ...EMPTY, token });
      return;
    }
    const hit = cacheGet(opts.cacheKey);
    this.lastGood = hit === undefined ? undefined : (hit.data as T);
    if (hit) {
      const fresh = (opts.freshMs ?? 0) > 0 && Date.now() - hit.at < (opts.freshMs ?? 0);
      this.set({
        token,
        status: 'success',
        data: hit.data as T,
        error: undefined,
        isRefreshing: !fresh,
        updatedAt: hit.at,
      });
      if (fresh) this.schedulePoll();
      else void this.run('revalidate');
      return;
    }
    this.set({
      token,
      status: 'loading',
      data: (opts.keepPreviousData ?? false) ? this.snap.data : undefined,
      error: undefined,
      isRefreshing: false,
      updatedAt: undefined,
    });
    void this.run('initial');
  }

  reload = (): Promise<void> => {
    if (this.getFn === null) return Promise.resolve();
    return this.run('reload');
  };

  setData = (next: T): void => {
    if (this.token === null) return;
    const at = Date.now();
    this.lastGood = next;
    cacheSet(this.getOpts?.().cacheKey, next, at);
    this.set({
      token: this.token,
      status: 'success',
      data: next,
      error: undefined,
      isRefreshing: false,
      updatedAt: at,
    });
  };

  /** Invalidates in-flight work and timers without notifying (unmount / deps change / StrictMode). */
  cancel(): void {
    this.runId++;
    this.controller?.abort();
    this.controller = null;
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private async run(reason: AsyncReason): Promise<void> {
    const getFn = this.getFn;
    const getOpts = this.getOpts;
    const token = this.token;
    if (getFn === null || getOpts === null || token === null) return;
    if (!(getOpts().enabled ?? true)) return;
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    const id = ++this.runId;
    const opts = getOpts();
    const fn = getFn();
    const cached = this.lastGood;

    if (reason === 'reload' || reason === 'poll') {
      this.set(
        this.snap.data === undefined
          ? { ...this.snap, token, status: 'loading', error: undefined }
          : { ...this.snap, token, isRefreshing: true },
      );
    }

    const ctx: AsyncContext<T> = { signal: controller.signal, cached, reason };
    const attempt = (): Promise<Result<T>> => fn(ctx);
    const result = await retryResult(attempt, opts.retry ?? { attempts: 0 }, controller.signal);
    if (id !== this.runId || controller.signal.aborted) return;

    const at = Date.now();
    if (result.success) {
      this.lastGood = result.data;
      cacheSet(opts.cacheKey, result.data, at);
      this.set({
        token,
        status: 'success',
        data: result.data,
        error: undefined,
        isRefreshing: false,
        updatedAt: at,
      });
    } else if (this.lastGood !== undefined) {
      this.set({
        token,
        status: 'success',
        data: this.lastGood,
        error: result.error,
        isRefreshing: false,
        updatedAt: this.snap.updatedAt,
      });
    } else {
      this.set({
        token,
        status: 'error',
        data: undefined,
        error: result.error,
        isRefreshing: false,
        updatedAt: undefined,
      });
    }
    this.schedulePoll();
  }

  private schedulePoll(): void {
    const opts = this.getOpts?.();
    if (opts?.refreshIntervalMs === undefined) return;
    const ms =
      typeof opts.refreshIntervalMs === 'function'
        ? opts.refreshIntervalMs(this.snap.data)
        : opts.refreshIntervalMs;
    if (ms === null || !Number.isFinite(ms) || ms <= 0) return;
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    const id = this.runId;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (id !== this.runId) return;
      if (typeof document !== 'undefined' && document.hidden) {
        this.schedulePoll(); // skip this tick while the tab is hidden
        return;
      }
      void this.run('poll');
    }, ms);
  }
}

// ───────────── hook ─────────────

function sameDeps(a: DependencyList, b: DependencyList): boolean {
  return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}

export function useAsync<T>(
  fn: AsyncFn<T>,
  deps: DependencyList,
  opts: UseAsyncOptions<T> = {},
): AsyncState<T> {
  const [store] = useState(() => new AsyncStore<T>());
  const fnRef = useRef(fn);
  const optsRef = useRef(opts);
  useEffect(() => {
    fnRef.current = fn;
    optsRef.current = opts;
  });

  // A fresh identity whenever the caller's deps change: lets us tell, DURING render, that the stored
  // snapshot belongs to older deps (so we never expose another key's data).
  const [slot, setSlot] = useState(() => ({ deps, token: {} }));
  let token = slot.token;
  if (!sameDeps(slot.deps, deps)) {
    token = {};
    setSlot({ deps, token });
  }
  const enabled = opts.enabled ?? true;
  const cacheKey = opts.cacheKey ?? null;

  useEffect(() => {
    store.start(
      token,
      () => fnRef.current,
      () => optsRef.current,
    );
    return () => {
      store.cancel();
    };
  }, [store, token, enabled, cacheKey]);

  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  let view: Snapshot<T> = snap;
  if (!Object.is(snap.token, token)) {
    const hit = enabled ? cachePeek(cacheKey) : undefined;
    view = !enabled
      ? EMPTY
      : hit
        ? {
            ...EMPTY,
            status: 'success',
            data: hit.data as T,
            updatedAt: hit.at,
            isRefreshing: true,
          }
        : {
            ...EMPTY,
            status: 'loading',
            data: (opts.keepPreviousData ?? false) ? snap.data : undefined,
          };
  }

  return {
    status: view.status,
    data: view.data,
    error: view.error,
    isRefreshing: view.isRefreshing,
    updatedAt: view.updatedAt,
    reload: store.reload,
    setData: store.setData,
  };
}
