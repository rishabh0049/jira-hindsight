/** Outcome → `InvocationError` mapping of the queue consumer, and "never throws" of the scheduled handlers (mocked use-cases). */
import { InvocationError, InvocationErrorCode } from '@forge/events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createScheduledSync } from '@/handlers/scheduledSync';
import {
  MAX_RETRY_AFTER_SECONDS,
  MAX_RETRY_DATA_BYTES,
  clampRetryAfter,
  createSyncConsumer,
} from '@/handlers/syncConsumer';
import { createWatchdog } from '@/handlers/watchdog';
import { handleSyncEvent } from '@/app/sync/consumer';
import { scheduleDailySync } from '@/app/sync/scheduler';
import { runWatchdog } from '@/app/sync/watchdog';
import { makeEnv } from './support';

vi.mock('@/app/sync/consumer', () => ({ handleSyncEvent: vi.fn() }));
vi.mock('@/app/sync/scheduler', () => ({ scheduleDailySync: vi.fn() }));
vi.mock('@/app/sync/watchdog', () => ({ runWatchdog: vi.fn() }));

const env = makeEnv({ empty: true });
const handle = vi.mocked(handleSyncEvent);

beforeEach(() => {
  handle.mockReset();
  env.logger.clear();
});

describe('syncConsumer outcome mapping', () => {
  it('ok ⇒ undefined; retryCount defaults to 0 and is forwarded', async () => {
    handle.mockResolvedValue({ status: 'ok' });
    const c = createSyncConsumer(env.deps);
    expect(await c({ body: { a: 1 } })).toBeUndefined();
    expect(handle).toHaveBeenLastCalledWith(env.deps, { a: 1 }, { retryCount: 0 });
    await c({ body: 'x', retryContext: { retryCount: 2 } });
    expect(handle).toHaveBeenLastCalledWith(env.deps, 'x', { retryCount: 2 });
  });

  it('retry/rate_limited ⇒ FUNCTION_UPSTREAM_RATE_LIMITED with retryAfter and retryData', async () => {
    handle.mockResolvedValue({
      status: 'retry',
      retryAfterSeconds: 120,
      reason: 'rate_limited',
      retryData: { n: 1 },
    });
    const out = await createSyncConsumer(env.deps)({ body: {} });
    expect(out).toMatchObject({ _retry: true });
    expect(out?.retryOptions).toEqual({
      retryAfter: 120,
      retryReason: InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED,
      retryData: { n: 1 },
    });
  });

  it('retry/transient ⇒ FUNCTION_RETRY_REQUEST (no retryData key when absent)', async () => {
    handle.mockResolvedValue({ status: 'retry', retryAfterSeconds: 30, reason: 'transient' });
    const out = await createSyncConsumer(env.deps)({ body: {} });
    expect(out?.retryOptions).toEqual({
      retryAfter: 30,
      retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST,
    });
  });

  it('unexpected throw ⇒ retry while retryCount < 3, then give up; message is not logged', async () => {
    handle.mockRejectedValue(new Error('ticket text SECRET'));
    const c = createSyncConsumer(env.deps);
    expect((await c({ body: {}, retryContext: { retryCount: 1 } }))?.retryOptions.retryAfter).toBe(
      60,
    );
    expect(await c({ body: {}, retryContext: { retryCount: 3 } })).toBeUndefined();
    expect(JSON.stringify(env.logger.entries)).not.toContain('SECRET');
  });
});

/** Platform contract (async-events reference): `retryAfter` is whole seconds <= 900, `retryData` <= 4 KB. */
describe('syncConsumer retry options respect the platform bounds', () => {
  it.each([
    [5000, MAX_RETRY_AFTER_SECONDS],
    [900, 900],
    [899.2, 900],
    [45.2, 46],
    [0.2, 1],
    [0, 1],
    [-5, 1],
    [Number.NaN, MAX_RETRY_AFTER_SECONDS],
    [Number.POSITIVE_INFINITY, MAX_RETRY_AFTER_SECONDS],
  ])('retryAfterSeconds %s -> retryAfter %s (integer, 1..900)', async (input, expected) => {
    expect(clampRetryAfter(input)).toBe(expected);
    handle.mockResolvedValue({ status: 'retry', retryAfterSeconds: input, reason: 'transient' });
    const out = await createSyncConsumer(env.deps)({ body: {} });
    expect(out?.retryOptions.retryAfter).toBe(expected);
    expect(Number.isInteger(out?.retryOptions.retryAfter)).toBe(true);
  });

  it('retryData over 4 KB is dropped (the retry itself is kept); within 4 KB is forwarded', async () => {
    handle.mockResolvedValue({
      status: 'retry',
      retryAfterSeconds: 30,
      reason: 'transient',
      retryData: { blob: 'x'.repeat(MAX_RETRY_DATA_BYTES) },
    });
    const big = await createSyncConsumer(env.deps)({ body: {} });
    expect(big?.retryOptions).toEqual({
      retryAfter: 30,
      retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST,
    });
    handle.mockResolvedValue({
      status: 'retry',
      retryAfterSeconds: 30,
      reason: 'transient',
      retryData: { blob: 'x'.repeat(100) },
    });
    const small = await createSyncConsumer(env.deps)({ body: {} });
    expect(small?.retryOptions.retryData).toEqual({ blob: 'x'.repeat(100) });
  });

  it('what the handler returns is exactly what the real SDK InvocationError serialises to', async () => {
    handle.mockResolvedValue({ status: 'retry', retryAfterSeconds: 30, reason: 'rate_limited' });
    const out = await createSyncConsumer(env.deps)({ body: {} });
    expect(out).toEqual(
      new InvocationError({
        retryAfter: 30,
        retryReason: InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED,
      }),
    );
    expect(JSON.parse(JSON.stringify(out))).toEqual({
      _retry: true,
      retryOptions: { retryAfter: 30, retryReason: 'FUNCTION_UPSTREAM_RATE_LIMITED' },
    });
  });
});

describe('scheduled handlers never throw', () => {
  it('log failures and thrown errors', async () => {
    vi.mocked(scheduleDailySync).mockResolvedValueOnce({
      success: false,
      error: { code: 'UPSTREAM', message: 'm', retryable: true },
    });
    await createScheduledSync(env.deps)();
    vi.mocked(scheduleDailySync).mockRejectedValueOnce(new Error('x'));
    await createScheduledSync(env.deps)();
    vi.mocked(runWatchdog).mockResolvedValueOnce({
      success: false,
      error: { code: 'UPSTREAM', message: 'm', retryable: true },
    });
    await createWatchdog(env.deps)();
    vi.mocked(runWatchdog).mockRejectedValueOnce(new Error('x'));
    await createWatchdog(env.deps)();
    expect(env.logger.byLevel('error')).toHaveLength(4);
  });
});
