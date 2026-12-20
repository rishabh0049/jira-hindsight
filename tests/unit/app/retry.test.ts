import { describe, expect, it } from 'vitest';
import { fail, ok } from '@/shared/result';
import type { JiraFailure, JiraResult } from '@/app/ports';
import { PointMeter, estimateChunkPoints } from '@/app/sync/budget';
import { POINT_COSTS, estimatePoints } from '@/app/sync/pointCosts';
import { Deadline, DEADLINE_RATIO } from '@/app/sync/deadline';
import {
  CircuitBreaker,
  RETRY,
  backoffDelayMs,
  callJira,
  nextUtcHour,
  quotaResumeAt,
} from '@/app/sync/retry';
import type { RetryContext } from '@/app/sync/retry';
import { FakeClock } from '@tests/support/fakes';

const good = (pointsEst = 3, nearLimit = false): JiraResult<number> =>
  ok({ data: 1, meta: { nearLimit, pointsEst } });
const bad = (kind: JiraFailure['kind'], extra: Partial<JiraFailure> = {}): JiraResult<number> =>
  fail({ kind, message: kind, ...extra });

function ctxFor(rng: () => number = () => 0.5): RetryContext & { clock: FakeClock } {
  const clock = new FakeClock({ autoAdvance: true });
  return { clock, rng, breaker: new CircuitBreaker(clock), meter: new PointMeter(1000) };
}
function script(results: JiraResult<number>[]): {
  op: () => Promise<JiraResult<number>>;
  calls: () => number;
} {
  let i = 0;
  return {
    op: () => Promise.resolve(results[Math.min(i++, results.length - 1)]!),
    calls: () => i,
  };
}

describe('backoffDelayMs', () => {
  it('doubles from 2 s, jitter within [0.7, 1.3], capped at 30 s', () => {
    expect(backoffDelayMs(0, undefined, 0)).toBe(1400);
    expect(backoffDelayMs(0, undefined, 0.5)).toBe(2000);
    expect(backoffDelayMs(0, undefined, 1)).toBe(2600);
    expect(backoffDelayMs(2, undefined, 0.5)).toBe(8000);
    expect(backoffDelayMs(10, undefined, 1)).toBe(RETRY.CAP_MS);
    for (let a = 0; a < 8; a++)
      for (const r of [0, 0.25, 0.5, 0.99]) {
        const d = backoffDelayMs(a, undefined, r);
        const exp = RETRY.BASE_MS * 2 ** a;
        expect(d).toBeGreaterThanOrEqual(Math.min(RETRY.CAP_MS, Math.round(exp * 0.7)));
        expect(d).toBeLessThanOrEqual(RETRY.CAP_MS);
      }
  });
  it('never sleeps less than Retry-After; negative attempt behaves as 0', () => {
    expect(backoffDelayMs(0, 20, 0)).toBe(20_000);
    expect(backoffDelayMs(0, 1, 0.5)).toBe(2000);
    expect(backoffDelayMs(-3, undefined, 0.5)).toBe(2000);
    expect(backoffDelayMs(0, -5, 0.5)).toBe(2000);
  });
});

describe('quota helpers', () => {
  const HOUR = 3_600_000;
  it('nextUtcHour is strictly in the future (even exactly on the hour)', () => {
    expect(nextUtcHour(12 * HOUR)).toBe(13 * HOUR);
    expect(nextUtcHour(12 * HOUR + 1)).toBe(13 * HOUR);
  });
  it('quotaResumeAt = max(Retry-After, reset header, next hour)', () => {
    const now = 12 * HOUR + 600_000;
    expect(quotaResumeAt(now, { kind: 'RATE_LIMIT_QUOTA', message: '' })).toBe(13 * HOUR);
    expect(quotaResumeAt(now, { kind: 'RATE_LIMIT_QUOTA', message: '', retryAfterSec: 7200 })).toBe(
      now + 7_200_000,
    );
    expect(
      quotaResumeAt(now, { kind: 'RATE_LIMIT_QUOTA', message: '', resetAtMs: 15 * HOUR }),
    ).toBe(15 * HOUR);
  });
});

describe('CircuitBreaker', () => {
  it('opens after 5 consecutive failures for 60 s, then half-opens; a failed trial re-opens at once; success closes', async () => {
    const clock = new FakeClock();
    const b = new CircuitBreaker(clock);
    for (let i = 0; i < 4; i++) b.recordFailure();
    expect(b.canRequest()).toBe(true);
    b.recordFailure();
    expect(b.isOpen).toBe(true);
    expect(b.remainingOpenMs()).toBe(60_000);
    await clock.advance(59_999);
    expect(b.canRequest()).toBe(false);
    await clock.advance(1);
    expect(b.canRequest()).toBe(true); // half-open: one trial
    b.recordFailure();
    expect(b.isOpen).toBe(true); // re-trips immediately
    await clock.advance(60_000);
    b.recordSuccess();
    expect(b.isOpen).toBe(false);
    for (let i = 0; i < 4; i++) b.recordFailure();
    expect(b.canRequest()).toBe(true); // counter was reset by the success
  });
});

describe('callJira policy', () => {
  it('success: accounts points, flags near-limit, resets breaker', async () => {
    const c = ctxFor();
    c.breaker.recordFailure();
    const r = await callJira(script([good(7, true)]).op, c);
    expect(r.success).toBe(true);
    expect(c.meter.used).toBe(7);
    expect(c.meter.nearLimit).toBe(true);
  });

  it('RATE_LIMIT_QUOTA: returns immediately, marks the meter exhausted, does not trip the breaker, no sleep', async () => {
    const c = ctxFor();
    const s = script([bad('RATE_LIMIT_QUOTA', { retryAfterSec: 30 })]);
    const r = await callJira(s.op, c);
    expect(!r.success && r.error.kind).toBe('RATE_LIMIT_QUOTA');
    expect(s.calls()).toBe(1);
    expect(c.meter.quotaExhausted).toBe(true);
    expect(c.clock.sleeps).toEqual([]);
    expect(c.breaker.isOpen).toBe(false);
  });

  it.each(['PERMANENT_ITEM', 'PROJECT_INACCESSIBLE', 'CONTRACT'] as const)(
    '%s: no retry, no sleep',
    async (kind) => {
      const c = ctxFor();
      const s = script([bad(kind)]);
      const r = await callJira(s.op, c);
      expect(!r.success && r.error.kind).toBe(kind);
      expect(s.calls()).toBe(1);
      expect(c.clock.sleeps).toEqual([]);
    },
  );

  it.each(['RATE_LIMIT_BURST', 'TRANSIENT'] as const)(
    '%s: at most 4 tries with 2s*2^k backoff (FT-08 bounded calls)',
    async (kind) => {
      const c = ctxFor(() => 0.5);
      const s = script([bad(kind)]);
      const r = await callJira(s.op, c);
      expect(r.success).toBe(false);
      expect(s.calls()).toBe(RETRY.MAX_TRIES);
      expect(c.clock.sleeps).toEqual([2000, 4000, 8000]);
    },
  );

  it('recovers when a later try succeeds; honours maxTries override', async () => {
    const c = ctxFor();
    const s = script([bad('TRANSIENT'), bad('TRANSIENT'), good()]);
    expect((await callJira(s.op, c)).success).toBe(true);
    expect(s.calls()).toBe(3);
    const c2 = { ...ctxFor(), maxTries: 2 };
    const s2 = script([bad('TRANSIENT')]);
    await callJira(s2.op, c2);
    expect(s2.calls()).toBe(2);
  });

  it('a Retry-After longer than the in-process cap is handed back instead of slept', async () => {
    const c = ctxFor();
    const s = script([bad('RATE_LIMIT_BURST', { retryAfterSec: 120 })]);
    const r = await callJira(s.op, c);
    expect(!r.success && r.error.retryAfterSec).toBe(120);
    expect(s.calls()).toBe(1);
    expect(c.clock.sleeps).toEqual([]);
  });

  it('open breaker short-circuits: no Jira call, retryable TRANSIENT with remaining open time', async () => {
    const c = ctxFor();
    for (let i = 0; i < 5; i++) c.breaker.recordFailure();
    const s = script([good()]);
    const r = await callJira(s.op, c);
    expect(s.calls()).toBe(0);
    expect(!r.success && r.error.kind).toBe('TRANSIENT');
    expect(!r.success && r.error.retryAfterSec).toBe(60);
  });
});

describe('PointMeter / budget', () => {
  it('tracks used/remaining, ignores non-positive or non-finite adds, gates canAfford', () => {
    const m = new PointMeter(100, 10);
    expect([m.used, m.remaining]).toEqual([10, 90]);
    m.add(-5);
    m.add(Number.NaN);
    m.add(Number.POSITIVE_INFINITY);
    m.add(0);
    expect(m.used).toBe(10);
    m.add(80);
    expect(m.canAfford(10)).toBe(true);
    expect(m.canAfford(11)).toBe(false);
    m.add(50);
    expect(m.remaining).toBe(0);
    m.markQuotaExhausted();
    expect(new PointMeter(100).canAfford(1)).toBe(true);
    expect(m.quotaExhausted).toBe(true);
    const n = new PointMeter();
    expect(n.budget).toBe(15_000);
    n.markNearLimit();
    expect(n.nearLimit).toBe(true);
    n.markQuotaExhausted();
    expect(n.canAfford(0)).toBe(false);
  });
  it('estimateChunkPoints follows the per-object cost model', () => {
    expect(estimateChunkPoints(50)).toBe(
      estimatePoints(POINT_COSTS.search, 50) + estimatePoints(POINT_COSTS.changelogBulk, 50),
    );
    expect(estimateChunkPoints(10, 3)).toBe(22 + 3);
  });
});

describe('Deadline', () => {
  it('stops at 80% of the timeout', () => {
    const d = Deadline.from(1000, 300);
    expect(DEADLINE_RATIO).toBe(0.8);
    expect(d.atMs).toBe(1000 + 240_000);
    expect(d.expired(1000 + 239_999)).toBe(false);
    expect(d.expired(1000 + 240_000)).toBe(true);
    expect(d.remainingMs(1000)).toBe(240_000);
    expect(d.remainingMs(10 ** 9)).toBe(0);
  });
});
