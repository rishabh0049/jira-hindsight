import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeAggregates } from '@/core/aggregate';
import type { AggregateParams } from '@/core/aggregate';
import { CONSTANTS, DAY_MS } from '@/core/constants';
import type { Instance } from '@/core/types';
import { checkProperty } from '@tests/support/prop';
import {
  arbInstances,
  edgeBatch,
  instanceFactory,
  LOOKBACK_DAYS,
  LOSS_THRESHOLD,
  NOW,
  WINDOW_MS,
} from '@tests/support/instanceBuilders';

const params: AggregateParams = {
  now: NOW,
  windowMs: WINDOW_MS,
  lossThreshold: LOSS_THRESHOLD,
  lookbackDays: LOOKBACK_DAYS,
  installAt: NOW - 45 * DAY_MS,
};

/** Every number in a JSON-able value is finite and non-negative (weekStart/at/computedAt are positive epochs). */
function numbersAreSane(value: unknown, path = '$'): string | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return `${path} not finite`;
    if (value < 0 && !path.includes('riskDifference')) return `${path} negative`;
    return null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const bad = numbersAreSane(value[i], `${path}[${i}]`);
      if (bad !== null) return bad;
    }
    return null;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      const bad = numbersAreSane(v, `${path}.${k}`);
      if (bad !== null) return bad;
    }
  }
  return null;
}

describe('computeAggregates — invariants over arbitrary instances (P-AGG)', () => {
  it('P-AGG-1 pure & order-invariant: same bytes for any permutation, input never mutated', async () => {
    await checkProperty(
      fc.property(arbInstances(80, 30), fc.integer(), (list, seed) => {
        const frozen = JSON.stringify(list);
        const a = computeAggregates(list, params);
        // deterministic Fisher–Yates on a copy
        const shuffled = [...list];
        let s = seed >>> 0;
        for (let i = shuffled.length - 1; i > 0; i--) {
          s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
          const j = s % (i + 1);
          const x = shuffled[i];
          const y = shuffled[j];
          if (x !== undefined && y !== undefined) {
            shuffled[i] = y;
            shuffled[j] = x;
          }
        }
        const b = computeAggregates(shuffled, params);
        expect(JSON.stringify(b)).toBe(JSON.stringify(a));
        expect(JSON.stringify(list)).toBe(frozen);
      }),
    );
  });

  it('P-AGG-2 consistency: overall = Σ edges; ranks contiguous 1..R; low-volume edges last with rank 0; rates in [0,1]; CI brackets the rate', async () => {
    await checkProperty(
      fc.property(arbInstances(120, 40), (list) => {
        const { agg } = computeAggregates(list, params);
        expect(agg.edges.reduce((s, e) => s + e.n, 0)).toBe(agg.overall.n);
        expect(agg.edges.reduce((s, e) => s + e.k, 0)).toBe(agg.overall.k);
        expect(agg.edges.reduce((s, e) => s + e.pending, 0)).toBe(agg.overall.pending);
        const ranked = agg.edges.filter((e) => !e.lowVolume);
        expect(ranked.map((e) => e.rank)).toEqual(ranked.map((_, i) => i + 1));
        const firstLow = agg.edges.findIndex((e) => e.lowVolume);
        if (firstLow >= 0) {
          expect(agg.edges.slice(firstLow).every((e) => e.lowVolume && e.rank === 0)).toBe(true);
        }
        for (const e of agg.edges) {
          expect(e.lowVolume).toBe(e.n < CONSTANTS.MIN_SUPPORT);
          expect(e.k).toBeLessThanOrEqual(e.n);
          expect(e.rate).toBeGreaterThanOrEqual(0);
          expect(e.rate).toBeLessThanOrEqual(1);
          if (e.ci === null) expect(e.n).toBe(0);
          else {
            expect(e.ci[0]).toBeLessThanOrEqual(e.rate + 1e-12);
            expect(e.ci[1]).toBeGreaterThanOrEqual(e.rate - 1e-12);
          }
          // hotspot order inside the ranked block: Σscore = n × meanScore non-increasing
        }
        for (let i = 1; i < ranked.length; i++) {
          const a = ranked[i - 1];
          const b = ranked[i];
          if (a !== undefined && b !== undefined) {
            expect(a.n * a.meanScore).toBeGreaterThanOrEqual(b.n * b.meanScore - 1e-9);
          }
        }
      }),
    );
  });

  it('P-AGG-3 no NaN / Infinity / negative numbers anywhere in snapshot, guard digest or replay digest', async () => {
    await checkProperty(
      fc.property(arbInstances(100, 30), (list) => {
        const out = computeAggregates(list, params);
        expect(numbersAreSane(out)).toBeNull();
        // JSON round-trip is lossless (no undefined/NaN smuggled into stored blocks)
        expect(JSON.parse(JSON.stringify(out))).toEqual(out);
      }),
    );
  });

  it('P-AGG-4 pending and bulk rows only ever change the `pending` counts (never rates, learning, trends)', async () => {
    await checkProperty(
      fc.property(arbInstances(80, 30), (list) => {
        const f = instanceFactory(10_000);
        const noise: Instance[] = [
          ...edgeBatch(f, 'define>build', 30, 30, { bulk: true, exposed: true }),
          ...edgeBatch(f, 'define>build', 30, 30, { closed: false, exposed: true }),
        ];
        const base = computeAggregates(list, params);
        const noisy = computeAggregates([...list, ...noise], params);
        const strip = (o: typeof base) => ({
          ...o,
          agg: {
            ...o.agg,
            overall: { ...o.agg.overall, pending: 0 },
            edges: o.agg.edges.map((e) => ({ ...e, pending: 0 })),
          },
          replay: { ...o.replay, events: [], total: 0 },
        });
        // `define>build` may not exist in `base`; an edge that only exists because of pending rows is the one difference
        const dropPendingOnly = (o: ReturnType<typeof strip>) => ({
          ...o,
          agg: { ...o.agg, edges: o.agg.edges.filter((e) => e.n > 0) },
        });
        expect(dropPendingOnly(strip(noisy))).toEqual(dropPendingOnly(strip(base)));
        expect(noisy.agg.overall.pending).toBe(base.agg.overall.pending + 30);
      }),
    );
  });

  it('P-AGG-5 guard digest agrees with the aggregate (same n, k, rate, checklist items, examples) for every edge with data', async () => {
    await checkProperty(
      fc.property(arbInstances(100, 30), (list) => {
        const { agg, guard } = computeAggregates(list, params);
        for (const e of agg.edges) {
          const g = guard.edges[e.id];
          if (e.n === 0) {
            expect(g).toBeUndefined();
            continue;
          }
          expect(g).toMatchObject({ edgeId: e.id, n: e.n, k: e.k, rate: e.rate });
          expect(g?.checklist.items).toEqual(e.checklist.items);
          expect(g?.checklist.baseline).toBe(e.checklist.baseline);
          expect(g?.exampleIssueIds).toEqual(e.exampleIssueIds);
          expect(g?.signals.length).toBeLessThanOrEqual(3);
        }
      }),
    );
  });

  it('P-AGG-6 learned items satisfy their own contract: RD ≥ 0.10, support ≥ MIN_SUPPORT both sides, counts consistent', async () => {
    await checkProperty(
      fc.property(arbInstances(120, 60), (list) => {
        const { agg } = computeAggregates(list, params);
        for (const e of agg.edges) {
          for (const it of e.checklist.items) {
            expect(it.nM).toBeGreaterThanOrEqual(CONSTANTS.MIN_SUPPORT);
            expect(it.nP).toBeGreaterThanOrEqual(CONSTANTS.MIN_SUPPORT);
            expect(it.kM).toBeLessThanOrEqual(it.nM);
            expect(it.kP).toBeLessThanOrEqual(it.nP);
            expect(it.rd).toBeGreaterThanOrEqual(CONSTANTS.MIN_RISK_DIFFERENCE - 1e-9);
            expect(it.rateMissing).toBe(it.kM / it.nM);
            expect(it.ratePresent).toBe(it.kP / it.nP);
            expect(it.p).toBeGreaterThanOrEqual(0);
            expect(it.p).toBeLessThanOrEqual(1);
          }
          expect(e.checklist.baseline).toBe(e.checklist.items.length === 0);
        }
      }),
    );
  });
});
