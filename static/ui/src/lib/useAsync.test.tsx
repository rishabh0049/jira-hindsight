import { StrictMode } from 'react';
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appError, fail, ok } from '@shared/result';
import type { Result } from '@shared/result';
import { clearAsyncCache, peekAsyncCache, retryDelayMs, retryResult, useAsync } from './useAsync';
import type { AsyncContext, UseAsyncOptions } from './useAsync';

interface Deferred<T> {
  promise: Promise<Result<T>>;
  resolve: (value: T) => void;
  reject: (code?: 'UPSTREAM' | 'FORBIDDEN') => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (r: Result<T>) => void;
  const promise = new Promise<Result<T>>((res) => {
    resolve = res;
  });
  return {
    promise,
    resolve: (value) => {
      resolve(ok(value));
    },
    reject: (code = 'UPSTREAM') => {
      resolve(fail(appError(code, 'nope')));
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useAsync: basics', () => {
  it('goes loading -> success with data', async () => {
    const { result } = renderHook(() => useAsync(() => Promise.resolve(ok('hello')), []));
    expect(result.current.status).toBe('loading');
    expect(result.current.data).toBeUndefined();
    await waitFor(() => {
      expect(result.current.status).toBe('success');
    });
    expect(result.current.data).toBe('hello');
    expect(result.current.error).toBeUndefined();
    expect(result.current.isRefreshing).toBe(false);
    expect(result.current.updatedAt).toBeTypeOf('number');
  });

  it('reports a Result failure as status=error with the AppError', async () => {
    const { result } = renderHook(() =>
      useAsync<string>(() => Promise.resolve(fail(appError('FORBIDDEN', 'no'))), []),
    );
    await waitFor(() => {
      expect(result.current.status).toBe('error');
    });
    expect(result.current.error?.code).toBe('FORBIDDEN');
    expect(result.current.data).toBeUndefined();
  });

  it('converts a throwing fn into an INTERNAL failure instead of crashing', async () => {
    const { result } = renderHook(() =>
      useAsync<string>(() => Promise.reject(new Error('boom')), []),
    );
    await waitFor(() => {
      expect(result.current.status).toBe('error');
    });
    expect(result.current.error?.code).toBe('INTERNAL');
    expect(result.current.error?.message).not.toContain('boom');
  });

  it('stays idle when disabled and loads when enabled', async () => {
    const fn = vi.fn(() => Promise.resolve(ok(1)));
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useAsync(fn, [], { enabled }),
      { initialProps: { enabled: false } },
    );
    expect(result.current.status).toBe('idle');
    expect(fn).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => {
      expect(result.current.status).toBe('success');
    });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('passes an AbortSignal that is aborted on unmount', async () => {
    let seen: AbortSignal | undefined;
    const d = deferred<string>();
    const { unmount } = renderHook(() =>
      useAsync(({ signal }: AsyncContext<string>) => {
        seen = signal;
        return d.promise;
      }, []),
    );
    expect(seen?.aborted).toBe(false);
    unmount();
    expect(seen?.aborted).toBe(true);
  });
});

describe('useAsync: races and lifecycle', () => {
  it('ignores a slow response for OLD deps that arrives after the new deps resolved', async () => {
    const calls: Record<string, Deferred<string>> = { a: deferred(), b: deferred() };
    const { result, rerender } = renderHook(
      ({ key }: { key: 'a' | 'b' }) =>
        useAsync(() => calls[key]?.promise ?? deferred<string>().promise, [key]),
      { initialProps: { key: 'a' as 'a' | 'b' } },
    );
    rerender({ key: 'b' });
    await act(async () => {
      calls.b?.resolve('B');
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.data).toBe('B');
    });
    await act(async () => {
      calls.a?.resolve('A'); // late, stale
      await Promise.resolve();
    });
    expect(result.current.data).toBe('B');
    expect(result.current.status).toBe('success');
  });

  it('reports loading (never the previous key data) on the very first render after deps change', async () => {
    const seen: { key: string; status: string; data: string | undefined }[] = [];
    const { rerender } = renderHook(
      ({ key }: { key: string }) => {
        const s = useAsync(() => Promise.resolve(ok(`data-${key}`)), [key]);
        seen.push({ key, status: s.status, data: s.data });
        return s;
      },
      { initialProps: { key: 'x' } },
    );
    await waitFor(() => {
      expect(seen.at(-1)).toMatchObject({ key: 'x', status: 'success', data: 'data-x' });
    });
    seen.length = 0;
    rerender({ key: 'y' });
    await waitFor(() => {
      expect(seen.at(-1)).toMatchObject({ key: 'y', status: 'success', data: 'data-y' });
    });
    const firstForY = seen.find((s) => s.key === 'y');
    expect(firstForY).toMatchObject({ status: 'loading', data: undefined });
    expect(seen.filter((s) => s.key === 'y').every((s) => s.data !== 'data-x')).toBe(true);
  });

  it('keepPreviousData keeps showing old data while loading, but never passes it as ctx.cached', async () => {
    const cachedSeen: (string | undefined)[] = [];
    const d = deferred<string>();
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) =>
        useAsync(
          (ctx: AsyncContext<string>) => {
            cachedSeen.push(ctx.cached);
            return key === 'x' ? Promise.resolve(ok('X')) : d.promise;
          },
          [key],
          { keepPreviousData: true },
        ),
      { initialProps: { key: 'x' } },
    );
    await waitFor(() => {
      expect(result.current.data).toBe('X');
    });
    rerender({ key: 'y' });
    expect(result.current.status).toBe('loading');
    expect(result.current.data).toBe('X');
    expect(cachedSeen.at(-1)).toBeUndefined();
    await act(async () => {
      d.resolve('Y');
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.data).toBe('Y');
    });
  });

  it('does not touch state or warn after unmount (late resolve is ignored)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const d = deferred<string>();
    const { result, unmount } = renderHook(() => useAsync(() => d.promise, []));
    unmount();
    await act(async () => {
      d.resolve('late');
      await Promise.resolve();
    });
    expect(result.current.status).toBe('loading');
    expect(errors).not.toHaveBeenCalled();
  });

  it('reload() supersedes an in-flight request: only the newest response wins', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const queue = [first, second];
    const { result } = renderHook(() =>
      useAsync(() => (queue.shift() ?? deferred<string>()).promise, []),
    );
    let reloaded: Promise<void> = Promise.resolve();
    act(() => {
      reloaded = result.current.reload();
    });
    await act(async () => {
      second.resolve('fresh');
      await reloaded;
    });
    expect(result.current.data).toBe('fresh');
    await act(async () => {
      first.resolve('stale');
      await Promise.resolve();
    });
    expect(result.current.data).toBe('fresh');
  });

  it('reload() with data shows isRefreshing and keeps data; failure keeps last good data with error set', async () => {
    let n = 0;
    const { result } = renderHook(() =>
      useAsync<string>(() => {
        n++;
        return Promise.resolve(n === 1 ? ok('one') : fail(appError('UPSTREAM', 'x')));
      }, []),
    );
    await waitFor(() => {
      expect(result.current.data).toBe('one');
    });
    await act(async () => {
      await result.current.reload();
    });
    expect(result.current.status).toBe('success');
    expect(result.current.data).toBe('one');
    expect(result.current.error?.code).toBe('UPSTREAM');
    expect(result.current.isRefreshing).toBe(false);
  });

  it('survives React StrictMode double-mounting with a single consistent result', async () => {
    const wrapper = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;
    const { result } = renderHook(() => useAsync(() => Promise.resolve(ok('strict')), []), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.status).toBe('success');
    });
    expect(result.current.data).toBe('strict');
  });

  it('setData replaces data without a request and updates the cache', async () => {
    const fn = vi.fn(() => Promise.resolve(ok('server')));
    const { result } = renderHook(() => useAsync(fn, [], { cacheKey: 'sd' }));
    await waitFor(() => {
      expect(result.current.data).toBe('server');
    });
    act(() => {
      result.current.setData('optimistic');
    });
    expect(result.current.data).toBe('optimistic');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(peekAsyncCache<string>('sd')).toBe('optimistic');
  });

  it('reload before start is a harmless no-op (store has no fn yet)', async () => {
    const { result } = renderHook(() =>
      useAsync(() => Promise.resolve(ok(1)), [], { enabled: false }),
    );
    await act(async () => {
      await result.current.reload();
    });
    expect(result.current.status).toBe('idle');
  });
});

describe('useAsync: cache and conditional revalidation', () => {
  it('shows cached data immediately, revalidates, and hands the cached value to fn (ifSeq pattern)', async () => {
    const opts: UseAsyncOptions<{ seq: number }> = { cacheKey: 'overview:PROJ' };
    const first = renderHook(() => useAsync(() => Promise.resolve(ok({ seq: 1 })), [], opts));
    await waitFor(() => {
      expect(first.result.current.data).toEqual({ seq: 1 });
    });
    first.unmount();

    const seenCached: ({ seq: number } | undefined)[] = [];
    const d = deferred<{ seq: number }>();
    const second = renderHook(() =>
      useAsync(
        (ctx: AsyncContext<{ seq: number }>) => {
          seenCached.push(ctx.cached);
          return d.promise;
        },
        [],
        opts,
      ),
    );
    // cached data is there on the FIRST render, while the revalidation is pending
    expect(second.result.current.status).toBe('success');
    expect(second.result.current.data).toEqual({ seq: 1 });
    expect(second.result.current.isRefreshing).toBe(true);
    expect(seenCached).toEqual([{ seq: 1 }]);
    await act(async () => {
      d.resolve({ seq: 2 });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(second.result.current.data).toEqual({ seq: 2 });
    });
    expect(second.result.current.isRefreshing).toBe(false);
  });

  it('notModified-style fn can return the cached value to keep it', async () => {
    const opts: UseAsyncOptions<{ seq: number }> = { cacheKey: 'nm' };
    const a = renderHook(() => useAsync(() => Promise.resolve(ok({ seq: 7 })), [], opts));
    await waitFor(() => {
      expect(a.result.current.data).toEqual({ seq: 7 });
    });
    a.unmount();
    const b = renderHook(() =>
      useAsync(
        (ctx: AsyncContext<{ seq: number }>) => Promise.resolve(ok(ctx.cached ?? { seq: -1 })),
        [],
        opts,
      ),
    );
    await waitFor(() => {
      expect(b.result.current.isRefreshing).toBe(false);
    });
    expect(b.result.current.data).toEqual({ seq: 7 });
  });

  it('freshMs: a young cache entry skips the network entirely', async () => {
    const fn = vi.fn(() => Promise.resolve(ok('v')));
    const opts: UseAsyncOptions<string> = { cacheKey: 'fresh', freshMs: 60_000 };
    const a = renderHook(() => useAsync(fn, [], opts));
    await waitFor(() => {
      expect(a.result.current.data).toBe('v');
    });
    a.unmount();
    const b = renderHook(() => useAsync(fn, [], opts));
    expect(b.result.current.data).toBe('v');
    expect(b.result.current.isRefreshing).toBe(false);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('different cache keys never leak into each other, and clearAsyncCache(prefix) is selective', async () => {
    const mk = (key: string, value: string) =>
      renderHook(() => useAsync(() => Promise.resolve(ok(value)), [], { cacheKey: key }));
    const a = mk('p:A', 'A');
    const b = mk('q:B', 'B');
    await waitFor(() => {
      expect(a.result.current.data).toBe('A');
      expect(b.result.current.data).toBe('B');
    });
    clearAsyncCache('p:');
    expect(peekAsyncCache('p:A')).toBeUndefined();
    expect(peekAsyncCache('q:B')).toBe('B');
    clearAsyncCache();
    expect(peekAsyncCache('q:B')).toBeUndefined();
  });

  it('keeps the cache bounded (LRU, 100 entries)', async () => {
    for (let i = 0; i < 105; i++) {
      const { unmount } = renderHook(() =>
        useAsync(() => Promise.resolve(ok(i)), [], { cacheKey: `k${i}` }),
      );
      await waitFor(() => {
        expect(peekAsyncCache(`k${i}`)).toBe(i);
      });
      unmount();
    }
    expect(peekAsyncCache('k0')).toBeUndefined();
    expect(peekAsyncCache('k104')).toBe(104);
  });
});

describe('useAsync: retry', () => {
  it('retries retryable failures with back-off and then succeeds', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // jitter factor 1.0
    let n = 0;
    const { result } = renderHook(() =>
      useAsync<string>(
        () => {
          n++;
          return Promise.resolve(n < 3 ? fail(appError('UPSTREAM', 'x')) : ok('finally'));
        },
        [],
        { retry: { attempts: 3, baseDelayMs: 1000 } },
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(n).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000); // 1st back-off
    });
    expect(n).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000); // 2nd back-off
    });
    expect(n).toBe(3);
    expect(result.current.data).toBe('finally');
  });

  it('does not retry non-retryable errors', async () => {
    const fn = vi.fn(() => Promise.resolve(fail(appError('FORBIDDEN', 'x'))));
    const { result } = renderHook(() =>
      useAsync<string>(fn, [], { retry: { attempts: 3, baseDelayMs: 1 } }),
    );
    await waitFor(() => {
      expect(result.current.status).toBe('error');
    });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('stops after the attempt budget and reports the last error', async () => {
    vi.useFakeTimers();
    const fn = vi.fn(() => Promise.resolve(fail(appError('UPSTREAM', 'x'))));
    const { result } = renderHook(() =>
      useAsync<string>(fn, [], { retry: { attempts: 1, baseDelayMs: 10 } }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('error');
  });

  it('unmounting during a back-off sleep cancels further attempts', async () => {
    vi.useFakeTimers();
    const fn = vi.fn(() => Promise.resolve(fail(appError('UPSTREAM', 'x'))));
    const { unmount } = renderHook(() =>
      useAsync<string>(fn, [], { retry: { attempts: 5, baseDelayMs: 1000 } }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('retryResult / retryDelayMs', () => {
  it('honours retryAfterSec (capped) and grows exponentially otherwise', () => {
    const rate = appError('RATE_LIMITED', 'x', { details: { retryAfterSec: 7 } });
    expect(retryDelayMs(rate, 0, { attempts: 1 })).toBe(7000);
    const huge = appError('RATE_LIMITED', 'x', { details: { retryAfterSec: 9999 } });
    expect(retryDelayMs(huge, 0, { attempts: 1, maxDelayMs: 5000 })).toBe(5000);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const up = appError('UPSTREAM', 'x');
    expect(retryDelayMs(up, 0, { attempts: 3, baseDelayMs: 100 })).toBe(100);
    expect(retryDelayMs(up, 2, { attempts: 3, baseDelayMs: 100 })).toBe(400);
    expect(retryDelayMs(up, 20, { attempts: 3, baseDelayMs: 100, maxDelayMs: 1000 })).toBe(1000);
  });

  it('returns immediately on success and converts throws', async () => {
    const controller = new AbortController();
    expect(
      await retryResult(() => Promise.resolve(ok(1)), { attempts: 2 }, controller.signal),
    ).toEqual(ok(1));
    const r = await retryResult<number>(
      () => Promise.reject(new Error('x')),
      { attempts: 2 },
      controller.signal,
    );
    expect(r.success).toBe(false);
  });

  it('stops retrying once the signal is aborted', async () => {
    const controller = new AbortController();
    const fn = vi.fn(() => {
      controller.abort();
      return Promise.resolve(fail(appError('UPSTREAM', 'x')));
    });
    const r = await retryResult(fn, { attempts: 5, baseDelayMs: 1 }, controller.signal);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(r.success).toBe(false);
  });
});

describe('useAsync: polling', () => {
  it('polls on an interval, keeps data visible while refreshing, and stops when the fn says null', async () => {
    vi.useFakeTimers();
    let n = 0;
    const { result } = renderHook(() =>
      useAsync(
        () => {
          n++;
          return Promise.resolve(ok(n));
        },
        [],
        { refreshIntervalMs: (data) => (data !== undefined && data >= 3 ? null : 1000) },
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.data).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(result.current.data).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(result.current.data).toBe(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(n).toBe(3); // stopped
  });

  it('skips poll ticks while the tab is hidden', async () => {
    vi.useFakeTimers();
    let hidden = true;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    const fn = vi.fn(() => Promise.resolve(ok('x')));
    renderHook(() => useAsync(fn, [], { refreshIntervalMs: 1000 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fn).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
    });
    expect(fn).toHaveBeenCalledTimes(1);
    hidden = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('numeric interval; unmount clears the timer', async () => {
    vi.useFakeTimers();
    const fn = vi.fn(() => Promise.resolve(ok('x')));
    const { unmount } = renderHook(() => useAsync(fn, [], { refreshIntervalMs: 500 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    const calls = fn.mock.calls.length;
    expect(calls).toBeGreaterThanOrEqual(2);
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(fn).toHaveBeenCalledTimes(calls);
  });

  it('ignores a non-positive / invalid interval', async () => {
    vi.useFakeTimers();
    const fn = vi.fn(() => Promise.resolve(ok('x')));
    renderHook(() => useAsync(fn, [], { refreshIntervalMs: () => Number.NaN }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
