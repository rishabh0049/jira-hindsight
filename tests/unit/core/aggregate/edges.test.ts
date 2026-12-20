import { describe, expect, it } from 'vitest';
import { computeAggregates } from '@/core/aggregate';
import type { AggregateParams } from '@/core/aggregate';
import { CONSTANTS, DAY_MS, HOUR_MS } from '@/core/constants';
import type { Instance } from '@/core/types';
import { wilson } from '@/core/stats';
import {
  edgeBatch,
  instanceFactory,
  LOOKBACK_DAYS,
  LOSS_SCORE,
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

describe('computeAggregates — empty & degenerate inputs (EC-01)', () => {
  it('EC-01 empty input yields a valid empty snapshot with continuous (n=0) weekly axis', () => {
    const { agg, guard, replay } = run([]);
    expect(agg.v).toBe(1);
    expect(agg.edges).toEqual([]);
    expect(agg.overall).toMatchObject({
      n: 0,
      k: 0,
      rate: 0,
      ci: null,
      meanScore: 0,
      pending: 0,
      handoffs: 0,
    });
    expect(agg.trends.overall.length).toBeGreaterThan(10);
    expect(agg.trends.overall.every((w) => w.n === 0 && w.k === 0 && w.rate === 0)).toBe(true);
    expect(agg.trends.byEdge).toEqual({});
    expect(agg.proof).toBeNull();
    expect(guard.edges).toEqual({});
    expect(replay).toEqual({ v: 1, computedAt: NOW, events: [], total: 0 });
  });

  it('EC-10 bulk instances never contribute to anything (rates, pending, replay, trends)', () => {
    const f = instanceFactory();
    const list = [
      ...edgeBatch(f, 'define>build', 30, 10, { bulk: true }),
      f.inst({ edge: 'define>build', bulk: true, closed: false }),
    ];
    const { agg, replay } = run(list);
    expect(agg.edges).toEqual([]);
    expect(agg.overall.n).toBe(0);
    expect(agg.overall.pending).toBe(0);
    expect(replay.total).toBe(0);
  });

  it('EC-08 pending instances are excluded from rates but counted per edge and overall', () => {
    const f = instanceFactory();
    const list = [
      ...edgeBatch(f, 'build>review', 20, 4),
      f.inst({ edge: 'build>review', closed: false, score: 90 }),
      f.inst({ edge: 'build>review', closed: false, score: 90 }),
      f.inst({ edge: 'verify>release', closed: false }),
    ];
    const { agg } = run(list);
    const e = agg.edges.find((x) => x.id === 'build>review');
    expect(e).toMatchObject({ n: 20, k: 4, pending: 2 });
    expect(e?.rate).toBe(0.2);
    // an edge with only pending handoffs still appears (n=0, low-volume) so the UI can show "pending"
    const only = agg.edges.find((x) => x.id === 'verify>release');
    expect(only).toMatchObject({
      n: 0,
      k: 0,
      rate: 0,
      ci: null,
      pending: 1,
      lowVolume: true,
      rank: 0,
    });
    expect(agg.overall.pending).toBe(3);
    expect(agg.overall.n).toBe(20);
  });

  it('skips corrupt rows (non-finite at/score) instead of poisoning the snapshot', () => {
    const f = instanceFactory();
    const list = [
      ...edgeBatch(f, 'define>build', 20, 5),
      f.inst({ score: Number.NaN }),
      f.inst({ at: Number.NaN }),
    ];
    const { agg } = run(list);
    expect(agg.overall.n).toBe(20);
    expect(Number.isNaN(agg.overall.meanScore)).toBe(false);
  });
});

describe('computeAggregates — eligible set, lookback & loss threshold', () => {
  it('EC-32-boundary lookback is inclusive: at == now − lookback is in, one ms earlier is out', () => {
    const f = instanceFactory();
    const start = NOW - LOOKBACK_DAYS * DAY_MS;
    const list = [
      f.inst({ at: start, score: LOSS_SCORE }),
      f.inst({ at: start - 1, score: LOSS_SCORE }),
    ];
    const { agg } = run(list);
    expect(agg.overall.n).toBe(1);
    expect(agg.overall.k).toBe(1);
  });

  it('loss threshold is inclusive (score == threshold is a loss) and configurable', () => {
    const f = instanceFactory();
    const list = [
      f.inst({ score: 25 }),
      f.inst({ score: 24 }),
      f.inst({ score: 60 }),
      f.inst({ score: 61 }),
    ];
    expect(run(list, { lossThreshold: 25 }).agg.overall.k).toBe(3);
    expect(run(list, { lossThreshold: 60 }).agg.overall.k).toBe(2);
    expect(run(list, { lossThreshold: 5 }).agg.overall.k).toBe(4);
  });

  it('snapshot carries its own parameters (windowHours from windowMs, threshold, lookback, computedAt)', () => {
    const { agg } = run([], { windowMs: 90 * 60_000, lossThreshold: 30, lookbackDays: 45 });
    expect(agg).toMatchObject({
      windowHours: 1.5,
      lossThreshold: 30,
      lookbackDays: 45,
      computedAt: NOW,
    });
  });
});

describe('per-edge statistics (G-AGG)', () => {
  it('computes n,k,rate,Wilson CI,meanScore, signal counts and volumePerWeek over the eligible set', () => {
    const f = instanceFactory();
    const list: Instance[] = [];
    // 20 instances; 5 losses; known signals/scores
    for (let i = 0; i < 15; i++) list.push(f.inst({ edge: 'define>build', score: 0 }));
    for (let i = 0; i < 3; i++)
      list.push(f.inst({ edge: 'define>build', score: 35, signals: ['bounce'] }));
    for (let i = 0; i < 2; i++)
      list.push(
        f.inst({
          edge: 'define>build',
          score: 45,
          signals: ['clarify', 'scope', 'reassign'],
          questions: 2,
          reassignCount: 1,
        }),
      );
    const { agg } = run(list);
    const e = agg.edges[0];
    expect(e).toBeDefined();
    expect(e?.id).toBe('define>build');
    expect(e?.from).toBe('define');
    expect(e?.to).toBe('build');
    expect(e).toMatchObject({ n: 20, k: 5, rate: 0.25, pending: 0, lowVolume: false, rank: 1 });
    expect(e?.ci).toEqual(wilson(5, 20));
    // golden from the plan: k=5, n=20 → [0.1118, 0.4687]
    expect(Math.abs((e?.ci?.[0] ?? 0) - 0.1118)).toBeLessThan(1e-4);
    expect(Math.abs((e?.ci?.[1] ?? 0) - 0.4687)).toBeLessThan(1e-4);
    expect(e?.meanScore).toBe((3 * 35 + 2 * 45) / 20);
    expect(e?.volumePerWeek).toBeCloseTo(20 / (LOOKBACK_DAYS / 7), 12);
    const sig = Object.fromEntries((e?.signals ?? []).map((s) => [s.signal, s]));
    expect(sig.bounce).toEqual({ signal: 'bounce', count: 3, rate: 3 / 20 });
    expect(sig.clarify).toEqual({ signal: 'clarify', count: 2, rate: 0.1 });
    expect(sig.reopen?.count).toBe(0);
    expect(e?.signals.map((s) => s.signal)).toEqual([
      'bounce',
      'reopen',
      'clarify',
      'scope',
      'reassign',
      'blocked',
    ]);
  });

  it('counts a signal once per instance even if a corrupt row repeats it', () => {
    const f = instanceFactory();
    const list = [f.inst({ signals: ['bounce', 'bounce'], score: 35 })];
    const e = run(list).agg.edges[0];
    expect(e?.signals.find((s) => s.signal === 'bounce')?.count).toBe(1);
  });

  it('overall pools every eligible instance across edges', () => {
    const f = instanceFactory();
    const list = [...edgeBatch(f, 'define>build', 20, 10), ...edgeBatch(f, 'build>review', 30, 3)];
    const { agg } = run(list);
    expect(agg.overall).toMatchObject({ n: 50, k: 13, rate: 13 / 50, handoffs: 50 });
    expect(agg.overall.ci).toEqual(wilson(13, 50));
    expect(agg.overall.meanScore).toBe((13 * LOSS_SCORE) / 50);
  });

  it('low-volume edges (n < MIN_SUPPORT) get lowVolume=true, rank 0, and sort after ranked edges by id', () => {
    const f = instanceFactory();
    const list = [
      ...edgeBatch(f, 'verify>release', CONSTANTS.MIN_SUPPORT - 1, 14),
      ...edgeBatch(f, 'define>build', CONSTANTS.MIN_SUPPORT, 1),
      ...edgeBatch(f, 'review>verify', 3, 3),
    ];
    const { agg } = run(list);
    expect(agg.edges.map((e) => [e.id, e.rank, e.lowVolume])).toEqual([
      ['define>build', 1, false],
      ['review>verify', 0, true],
      ['verify>release', 0, true],
    ]);
  });

  it('hotspot rank = n × meanScore desc, tie → rate desc, tie → id asc', () => {
    const f = instanceFactory();
    const list: Instance[] = [];
    // A: n=20, all score 35 → sum 700, rate 1.0
    list.push(...edgeBatch(f, 'build>review', 20, 20));
    // B: n=40, 20 losses of 35 → sum 700, rate 0.5   (ties A on n×meanScore; A wins on rate)
    list.push(...edgeBatch(f, 'review>verify', 40, 20));
    // C: same sum 700 and rate 0.5 as B → id asc decides: 'define>build' < 'review>verify'
    list.push(...edgeBatch(f, 'define>build', 40, 20));
    // D: biggest sum → rank 1
    list.push(...edgeBatch(f, 'verify>release', 100, 50));
    const ids = run(list).agg.edges.map((e) => e.id);
    expect(ids).toEqual(['verify>release', 'build>review', 'define>build', 'review>verify']);
    expect(run(list).agg.edges.map((e) => e.rank)).toEqual([1, 2, 3, 4]);
  });

  it('rank tie-break by rate is exact (integer cross-multiplication, no float noise)', () => {
    const f = instanceFactory();
    // both sum to 1050 (30 × 35 on n=30 ... vs 15 × 70 … ) but rates 1.0 vs 0.5
    const a = edgeBatch(f, 'build>review', 30, 30); // sum 1050, rate 1
    const b = edgeBatch(f, 'review>verify', 30, 15, { score: 70 }); // sum 15×70 = 1050, rate .5
    const ids = run([...b, ...a]).agg.edges.map((e) => e.id);
    expect(ids).toEqual(['build>review', 'review>verify']);
  });

  it('exampleIssueIds: ≤ MAX_EXAMPLES_STORED most recent loss instances, distinct issues, newest first', () => {
    const f = instanceFactory();
    const list: Instance[] = [];
    for (let i = 0; i < 25; i++) {
      list.push(f.inst({ issueId: String(100 + i), at: NOW - (30 - i) * HOUR_MS, score: 35 }));
    }
    // same issue twice (older + newer loss) must appear once, at its newest position
    list.push(f.inst({ issueId: '999', at: NOW - 40 * HOUR_MS, score: 35, edge: 'define>build' }));
    list.push(f.inst({ issueId: '999', at: NOW - 1 * HOUR_MS, score: 35, edge: 'define>build' }));
    list.push(f.inst({ issueId: '5000', at: NOW - 1 * HOUR_MS, score: 0 })); // non-loss never an example
    const e = run(list).agg.edges[0];
    expect(e?.exampleIssueIds).toHaveLength(CONSTANTS.MAX_EXAMPLES_STORED);
    expect(e?.exampleIssueIds[0]).toBe('999');
    expect(new Set(e?.exampleIssueIds).size).toBe(CONSTANTS.MAX_EXAMPLES_STORED);
    expect(e?.exampleIssueIds).not.toContain('5000');
    expect(e?.exampleIssueIds[1]).toBe('124'); // newest of the 25
  });

  it('exampleIssueIds tie-break on equal timestamps is deterministic (issue id desc)', () => {
    const f = instanceFactory();
    const list = ['11', '9', '10'].map((id) =>
      f.inst({ issueId: id, at: NOW - HOUR_MS, score: 35 }),
    );
    expect(run(list).agg.edges[0]?.exampleIssueIds).toEqual(['11', '10', '9']);
    expect(run([...list].reverse()).agg.edges[0]?.exampleIssueIds).toEqual(['11', '10', '9']);
  });
});

describe('edge trend (last 30 d vs previous 60 d)', () => {
  it('is null unless BOTH arms have n ≥ MIN_SUPPORT', () => {
    const f = instanceFactory();
    const mk = (nRecent: number, nPrior: number) =>
      run([
        ...edgeBatch(f, 'define>build', nRecent, 3, { at: NOW - 5 * DAY_MS }),
        ...edgeBatch(f, 'define>build', nPrior, 9, { at: NOW - 60 * DAY_MS }),
      ]).agg.edges[0]?.trend;
    expect(mk(15, 14)).toBeNull();
    expect(mk(14, 15)).toBeNull();
    expect(mk(15, 15)).toEqual({
      recent: { n: 15, k: 3, rate: 0.2 },
      prior: { n: 15, k: 9, rate: 0.6 },
    });
  });

  it('arm boundaries: recent = [now−30d, now]; prior = [now−90d, now−30d)', () => {
    const f = instanceFactory();
    const at = (a: number) => f.inst({ at: a, score: 35 });
    const list = [
      ...edgeBatch(f, 'define>build', 14, 0, { at: NOW - 5 * DAY_MS }),
      at(NOW - 30 * DAY_MS), // exactly 30 d → recent (a loss)
      ...edgeBatch(f, 'define>build', 14, 0, { at: NOW - 60 * DAY_MS }),
      at(NOW - 30 * DAY_MS - 1), // just older → prior (a loss)
      at(NOW - 90 * DAY_MS), // exactly 90 d → prior (a loss)
      at(NOW - 90 * DAY_MS - 1), // older than 90 d → outside both arms
    ];
    const t = run(list, { lookbackDays: 365 }).agg.edges[0]?.trend;
    expect(t?.recent).toEqual({ n: 15, k: 1, rate: 1 / 15 });
    expect(t?.prior).toEqual({ n: 16, k: 2, rate: 2 / 16 });
  });
});

describe('determinism & purity', () => {
  it('does not mutate its input', () => {
    const f = instanceFactory();
    const list = edgeBatch(f, 'define>build', 20, 5);
    const copy = JSON.stringify(list);
    run(list);
    expect(JSON.stringify(list)).toBe(copy);
  });

  it('rejects invalid parameters as programmer errors', () => {
    expect(() => run([], { windowMs: 0 })).toThrow();
    expect(() => run([], { lookbackDays: 0 })).toThrow();
    expect(() => run([], { now: Number.NaN })).toThrow();
    expect(() => run([], { lossThreshold: Number.NaN })).toThrow();
    expect(() => run([], { windowMs: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => run([], { lookbackDays: Number.POSITIVE_INFINITY })).toThrow();
  });
});
