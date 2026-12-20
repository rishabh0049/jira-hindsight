import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeAggregates, weekStartOf } from '@/core/aggregate';
import type { AggregateParams } from '@/core/aggregate';
import { CONSTANTS, DAY_MS, WEEK_MS } from '@/core/constants';
import type { Instance } from '@/core/types';
import { newcombeDiff, wilson } from '@/core/stats';
import { checkProperty } from '@tests/support/prop';
import {
  edgeBatch,
  instanceFactory,
  LOOKBACK_DAYS,
  LOSS_THRESHOLD,
  NOW,
  WINDOW_MS,
} from '@tests/support/instanceBuilders';

const params = (over: Partial<AggregateParams> = {}): AggregateParams => ({
  now: NOW,
  windowMs: WINDOW_MS,
  lossThreshold: LOSS_THRESHOLD,
  lookbackDays: LOOKBACK_DAYS,
  installAt: null,
  ...over,
});
const run = (list: readonly Instance[], over: Partial<AggregateParams> = {}) =>
  computeAggregates(list, params(over));

describe('weekStartOf — Monday 00:00 UTC buckets, pure epoch arithmetic (EC-32)', () => {
  it('maps known instants to the right Monday', () => {
    const monday = Date.UTC(2026, 11, 14); // Mon 2026-12-14
    expect(weekStartOf(NOW)).toBe(monday); // Wed 12:00
    expect(weekStartOf(monday)).toBe(monday); // Monday 00:00:00.000 is IN the new week
    expect(weekStartOf(monday - 1)).toBe(monday - WEEK_MS); // Sunday 23:59:59.999 → previous week
    expect(weekStartOf(monday + WEEK_MS - 1)).toBe(monday);
    expect(weekStartOf(0)).toBe(Date.UTC(1969, 11, 29)); // epoch is a Thursday
    expect(weekStartOf(Date.UTC(1970, 0, 5))).toBe(Date.UTC(1970, 0, 5)); // first Monday after epoch
    expect(weekStartOf(-1)).toBe(Date.UTC(1969, 11, 29));
  });

  it('EC-32 DST transition days (US 2026-03-08, EU 2026-03-29 & 2026-10-25) never shift a bucket', () => {
    for (const [y, m, d] of [
      [2026, 2, 8],
      [2026, 2, 29],
      [2026, 9, 25],
      [2026, 10, 1],
      [2024, 1, 29], // leap day
    ] as const) {
      for (const hour of [0, 1, 2, 3, 12, 23]) {
        const t = Date.UTC(y, m, d, hour, 30);
        const ws = weekStartOf(t);
        const date = new Date(ws);
        expect([
          date.getUTCDay(),
          date.getUTCHours(),
          date.getUTCMinutes(),
          date.getUTCSeconds(),
        ]).toEqual([1, 0, 0, 0]);
        expect(t - ws).toBeGreaterThanOrEqual(0);
        expect(t - ws).toBeLessThan(WEEK_MS);
      }
    }
  });

  it('P-WEEK: for any instant the bucket is a Monday 00:00 UTC within [t − 7d, t], and idempotent', async () => {
    await checkProperty(
      fc.property(fc.integer({ min: -4_000_000_000_000, max: 8_000_000_000_000 }), (t) => {
        const ws = weekStartOf(t);
        const dt = new Date(ws);
        return (
          dt.getUTCDay() === 1 &&
          dt.getUTCHours() === 0 &&
          dt.getUTCMinutes() === 0 &&
          dt.getUTCSeconds() === 0 &&
          dt.getUTCMilliseconds() === 0 &&
          t - ws >= 0 &&
          t - ws < WEEK_MS &&
          weekStartOf(ws) === ws
        );
      }),
    );
  });
});

describe('weekly series (G-TR)', () => {
  it('G-TR-1 emits a CONTINUOUS axis: every week of the lookback, empty weeks as n=0 points, ending at the current week', () => {
    const f = instanceFactory();
    // one handoff 45 days ago only
    const { agg } = run([f.inst({ at: NOW - 45 * DAY_MS, score: 35 })]);
    const pts = agg.trends.overall;
    expect(pts.at(-1)?.weekStart).toBe(weekStartOf(NOW));
    for (let i = 1; i < pts.length; i++) {
      expect((pts[i]?.weekStart ?? 0) - (pts[i - 1]?.weekStart ?? 0)).toBe(WEEK_MS);
    }
    // every in-lookback week present (90 d ⇒ 13–14 buckets)
    expect(pts.length).toBeGreaterThanOrEqual(13);
    expect(pts.length).toBeLessThanOrEqual(14);
    expect((pts[0]?.weekStart ?? 0) <= NOW - LOOKBACK_DAYS * DAY_MS).toBe(true);
    expect(pts.filter((p) => p.n > 0)).toHaveLength(1);
    expect(pts.reduce((s, p) => s + p.n, 0)).toBe(1);
    expect(pts.find((p) => p.n > 0)).toMatchObject({ n: 1, k: 1, rate: 1 });
  });

  it('G-TR-2 boundary instants: Monday 00:00:00.000 opens a week, Sunday 23:59:59.999 closes the previous one', () => {
    const f = instanceFactory();
    const monday = Date.UTC(2026, 10, 30); // Mon 2026-11-30
    const { agg } = run([f.inst({ at: monday, score: 0 }), f.inst({ at: monday - 1, score: 35 })]);
    const byStart = new Map(agg.trends.overall.map((p) => [p.weekStart, p]));
    expect(byStart.get(monday)).toMatchObject({ n: 1, k: 0 });
    expect(byStart.get(monday - WEEK_MS)).toMatchObject({ n: 1, k: 1 });
  });

  it('G-TR-3 a week is partial iff weekEnd + window > now (boundary exclusive)', () => {
    const now = Date.UTC(2026, 11, 17, 0, 0, 0); // Thu 00:00 — previous week ended Mon 12-14 00:00; + 72h == now
    const at = (n: number) => run([], { now: n }).agg.trends.overall;
    const lastTwo = (pts: ReturnType<typeof at>) => pts.slice(-2).map((p) => p.partial);
    expect(lastTwo(at(now))).toEqual([false, true]); // end + W == now ⇒ complete
    expect(lastTwo(at(now - 1))).toEqual([true, true]); // 1 ms earlier ⇒ still partial
    expect(
      at(now)
        .slice(0, -2)
        .every((p) => !p.partial),
    ).toBe(true);
  });

  it('G-TR-4 partial uses the configured window (1-minute test window ⇒ only the current week is partial)', () => {
    const pts = run([], { windowMs: 60_000 }).agg.trends.overall;
    expect(pts.map((p) => p.partial).filter(Boolean)).toHaveLength(1);
    expect(pts.at(-1)?.partial).toBe(true);
  });

  it('G-TR-5 horizon = weeks overlapping the lookback, capped at MAX_TREND_WEEKS; older instances still count in edge stats', () => {
    const f = instanceFactory();
    const old = f.inst({ at: NOW - 300 * DAY_MS, score: 35 });
    const { agg } = run([old], { lookbackDays: 365 });
    expect(agg.trends.overall).toHaveLength(CONSTANTS.MAX_TREND_WEEKS);
    expect(agg.trends.overall.reduce((s, p) => s + p.n, 0)).toBe(0);
    expect(agg.overall.n).toBe(1); // still part of the headline numbers
    const short = run([], { lookbackDays: 14 }).agg.trends.overall;
    expect(short.length).toBeGreaterThanOrEqual(2);
    expect(short.length).toBeLessThanOrEqual(3);
  });

  it('G-TR-6 byEdge has a series only for edges with eligible data; sums equal the edge n', () => {
    const f = instanceFactory();
    const list = [
      ...edgeBatch(f, 'define>build', 20, 6),
      f.inst({ edge: 'build>review', closed: false }),
    ];
    const { agg } = run(list);
    expect(Object.keys(agg.trends.byEdge)).toEqual(['define>build']);
    const pts = agg.trends.byEdge['define>build'] ?? [];
    expect(pts.reduce((s, p) => s + p.n, 0)).toBe(20);
    expect(pts.reduce((s, p) => s + p.k, 0)).toBe(6);
    expect(pts.length).toBe(agg.trends.overall.length);
  });

  it('P-TR weekly overall n/k always sum to the eligible totals within the horizon', async () => {
    await checkProperty(
      fc.property(
        fc.array(
          fc.record({
            age: fc.integer({ min: 0, max: LOOKBACK_DAYS * DAY_MS }),
            score: fc.integer({ min: 0, max: 100 }),
          }),
          { maxLength: 60 },
        ),
        (rows) => {
          const f = instanceFactory();
          const list = rows.map((r) => f.inst({ at: NOW - r.age, score: r.score }));
          const { agg } = run(list);
          const n = agg.trends.overall.reduce((s, p) => s + p.n, 0);
          const k = agg.trends.overall.reduce((s, p) => s + p.k, 0);
          return n === agg.overall.n && k === agg.overall.k;
        },
      ),
    );
  });
});

describe('proof — exposed vs unexposed (G-PR)', () => {
  const INSTALL = NOW - 40 * DAY_MS;
  const arms = (nE: number, kE: number, nU: number, kU: number, over: { at?: number } = {}) => {
    const f = instanceFactory();
    const at = over.at ?? NOW - 20 * DAY_MS;
    return [
      ...edgeBatch(f, 'define>build', nE, kE, { exposed: true, at }),
      ...edgeBatch(f, 'build>review', nU, kU, { exposed: false, at }),
    ];
  };

  it('G-PR-1 null without installAt', () => {
    expect(run(arms(50, 5, 50, 20)).agg.proof).toBeNull();
  });

  it('G-PR-2 arms, Wilson CIs, RD and Newcombe CI; kind is always "association"', () => {
    const { agg } = run(arms(100, 10, 100, 30), { installAt: INSTALL });
    const p = agg.proof;
    expect(p).not.toBeNull();
    expect(p?.kind).toBe('association');
    expect(p?.installAt).toBe(INSTALL);
    expect(p?.exposed).toEqual({ n: 100, k: 10, rate: 0.1, ci: wilson(10, 100) });
    expect(p?.unexposed).toEqual({ n: 100, k: 30, rate: 0.3, ci: wilson(30, 100) });
    expect(p?.riskDifference).toBeCloseTo(-0.2, 12);
    expect(p?.riskDifferenceCi).toEqual(newcombeDiff(10, 100, 30, 100));
    expect((p?.riskDifferenceCi[1] ?? 1) < 0).toBe(true);
  });

  it('G-PR-3 requires BOTH arms ≥ MIN_SUPPORT (14 ⇒ null, 15 ⇒ present)', () => {
    expect(run(arms(14, 1, 100, 20), { installAt: INSTALL }).agg.proof).toBeNull();
    expect(run(arms(100, 1, 14, 3), { installAt: INSTALL }).agg.proof).toBeNull();
    expect(run(arms(15, 1, 15, 3), { installAt: INSTALL }).agg.proof).not.toBeNull();
  });

  it('G-PR-4 only instances at/after installAt are compared (inclusive)', () => {
    const f = instanceFactory();
    const before = edgeBatch(f, 'define>build', 50, 50, { exposed: false, at: INSTALL - DAY_MS });
    const exactly = f.inst({ at: INSTALL, exposed: true, score: 35 });
    const list = [...before, exactly, ...arms(20, 2, 20, 8)];
    const p = run(list, { installAt: INSTALL }).agg.proof;
    expect(p?.exposed.n).toBe(21); // 20 + the one exactly at installAt
    expect(p?.unexposed.n).toBe(20); // the 50 earlier unexposed losses are excluded
    expect(p?.unexposed.k).toBe(8);
  });

  it('G-PR-5 only the eligible set: pending / bulk / out-of-lookback rows never enter either arm', () => {
    const f = instanceFactory();
    const clean = arms(30, 3, 30, 12);
    const junk = [
      ...edgeBatch(f, 'define>build', 40, 40, { exposed: false, closed: false }),
      ...edgeBatch(f, 'define>build', 40, 40, { exposed: true, bulk: true }),
    ];
    const p = run([...clean, ...junk], { installAt: INSTALL }).agg.proof;
    expect(p?.exposed).toMatchObject({ n: 30, k: 3 });
    expect(p?.unexposed).toMatchObject({ n: 30, k: 12 });
  });

  it('G-PR-6 a positive risk difference is reported as such (no sign flipping / hiding)', () => {
    const p = run(arms(60, 30, 60, 6), { installAt: INSTALL }).agg.proof;
    expect(p?.riskDifference).toBeCloseTo(0.4, 12);
    expect((p?.riskDifferenceCi[0] ?? 0) > 0).toBe(true);
  });

  it('G-PR-7 a non-finite installAt is treated as "no proof"', () => {
    expect(run(arms(50, 5, 50, 20), { installAt: Number.NaN }).agg.proof).toBeNull();
  });

  it('G-PR-8 uses the configured loss threshold', () => {
    const f = instanceFactory();
    const list = [
      ...Array.from({ length: 20 }, () => f.inst({ exposed: true, score: 30 })),
      ...Array.from({ length: 20 }, () => f.inst({ exposed: false, score: 30 })),
    ];
    const lo = run(list, { installAt: INSTALL, lossThreshold: 25 }).agg.proof;
    const hi = run(list, { installAt: INSTALL, lossThreshold: 40 }).agg.proof;
    expect(lo?.exposed.k).toBe(20);
    expect(hi?.exposed.k).toBe(0);
  });
});
