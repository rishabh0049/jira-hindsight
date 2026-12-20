import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeAggregates, mergeInstances } from '@/core/aggregate';
import type { MergeParams } from '@/core/aggregate';
import { DAY_MS, HOUR_MS } from '@/core/constants';
import type { Instance } from '@/core/types';
import { instanceKey } from '@/core/types';
import { checkProperty } from '@tests/support/prop';
import {
  arbInstances,
  arbMergeScenario as arbScenario,
  instanceFactory,
  LOOKBACK_DAYS,
  LOSS_THRESHOLD,
  NOW,
  WINDOW_MS,
} from '@tests/support/instanceBuilders';

const mp = (over: Partial<MergeParams> = {}): MergeParams => ({
  now: NOW,
  windowMs: WINDOW_MS,
  lookbackDays: LOOKBACK_DAYS,
  ...over,
});
const none = new Set<string>();
const ids = (list: readonly Instance[]) => list.map((i) => i.issueId);
const issueSet = (list: readonly Instance[]) => new Set(list.map((i) => i.issueId as string));

describe('mergeInstances — finalizer merge rules (plan/05 §3.3)', () => {
  it('G-MG-1 replaces ALL previous instances of reprocessed issues, even when the issue now has none', () => {
    const f = instanceFactory();
    const a1 = f.inst({ issueId: '1', at: NOW - 5 * DAY_MS });
    const a2 = f.inst({ issueId: '1', at: NOW - 4 * DAY_MS, edge: 'build>review' });
    const b = f.inst({ issueId: '2', at: NOW - 3 * DAY_MS });
    const out = mergeInstances([a1, a2, b], [], new Set(['1']), mp());
    expect(ids(out)).toEqual(['2']);
    // …and when new instances arrive they replace, not append
    const fresh = f.inst({ issueId: '1', at: NOW - 4 * DAY_MS, edge: 'build>review', score: 90 });
    const out2 = mergeInstances([a1, a2, b], [fresh], new Set(['1']), mp());
    expect(out2.map((i) => [i.issueId, i.at, i.score])).toEqual([
      ['1', NOW - 4 * DAY_MS, 90],
      ['2', NOW - 3 * DAY_MS, 0],
    ]);
  });

  it('G-MG-2 an issue present in `incoming` is treated as reprocessed even if the caller forgot to list it', () => {
    const f = instanceFactory();
    const old = f.inst({ issueId: '7', at: NOW - 5 * DAY_MS, score: 10 });
    const fresh = f.inst({ issueId: '7', at: NOW - 5 * DAY_MS + 60_000, score: 50 });
    const out = mergeInstances([old], [fresh], none, mp());
    expect(out).toHaveLength(1);
    expect(out[0]?.score).toBe(50);
  });

  it('G-MG-3 sticky flags: bulk and exposed OR-merge from a previous instance with the same key and never regress', () => {
    const f = instanceFactory();
    const prev = f.inst({ issueId: '1', at: NOW - 5 * DAY_MS, bulk: true, exposed: false });
    const prev2 = f.inst({ issueId: '2', at: NOW - 5 * DAY_MS, bulk: false, exposed: true });
    const inc = [
      f.inst({ issueId: '1', at: NOW - 5 * DAY_MS, bulk: false, exposed: true }),
      f.inst({ issueId: '2', at: NOW - 5 * DAY_MS, bulk: false, exposed: false }),
    ];
    const out = mergeInstances([prev, prev2], inc, new Set(['1', '2']), mp());
    expect(out.map((i) => [i.issueId, i.bulk, i.exposed])).toEqual([
      ['1', true, true],
      ['2', false, true],
    ]);
  });

  it('G-MG-4 sticky matching is by (issueId, at, from, to): a changed handoff does not inherit flags', () => {
    const f = instanceFactory();
    const prev = f.inst({ issueId: '1', at: NOW - 5 * DAY_MS, bulk: true, exposed: true });
    const moved = f.inst({ issueId: '1', at: NOW - 5 * DAY_MS + 1, bulk: false, exposed: false });
    const otherEdge = f.inst({ issueId: '1', at: NOW - 5 * DAY_MS, edge: 'build>review' });
    const out = mergeInstances([prev], [moved, otherEdge], new Set(['1']), mp());
    expect(out.every((i) => !i.bulk && !i.exposed)).toBe(true);
  });

  it('G-MG-5 drops instances older than the lookback (boundary inclusive), both previous and incoming', () => {
    const f = instanceFactory();
    const start = NOW - LOOKBACK_DAYS * DAY_MS;
    const prev = [f.inst({ at: start }), f.inst({ at: start - 1 })];
    const inc = [f.inst({ at: start }), f.inst({ at: start - 1 })];
    const out = mergeInstances(prev, inc, none, mp());
    expect(out).toHaveLength(2);
    expect(out.every((i) => i.at === start)).toBe(true);
  });

  it('G-MG-6 closes mature pending: closed ||= now ≥ at + window (boundary inclusive); never reopens', () => {
    const f = instanceFactory();
    const mature = f.inst({ at: NOW - WINDOW_MS, closed: false });
    const justOpen = f.inst({ at: NOW - WINDOW_MS + 1, closed: false });
    const alreadyClosed = f.inst({ at: NOW - 1000, closed: true });
    const out = mergeInstances([], [mature, justOpen, alreadyClosed], none, mp());
    const byId = new Map(out.map((i) => [i.issueId as string, i.closed]));
    expect(byId.get(mature.issueId)).toBe(true);
    expect(byId.get(justOpen.issueId)).toBe(false);
    expect(byId.get(alreadyClosed.issueId)).toBe(true);
  });

  it('G-MG-7 closure follows the plan window rule: a LATER handoff on the same issue truncates the window', () => {
    const f = instanceFactory();
    const first = f.inst({ issueId: '5', at: NOW - 2 * HOUR_MS, closed: false });
    const later = f.inst({ issueId: '5', at: NOW - HOUR_MS, edge: 'build>review', closed: false });
    const sameAt = f.inst({ issueId: '6', at: NOW - 2 * HOUR_MS, closed: false });
    const sameAt2 = f.inst({
      issueId: '6',
      at: NOW - 2 * HOUR_MS,
      closed: false,
      edge: 'build>agent',
    });
    const out = mergeInstances([], [first, later, sameAt, sameAt2], none, mp());
    const state = out.map((i) => [i.issueId, i.to, i.closed]);
    // issue 5: first handoff closed by the next one (1 h ago ≤ now); the last handoff is still inside its window
    expect(state).toEqual([
      ['5', 'build', true],
      ['5', 'review', false],
      // equal timestamps are NOT "later": both stay open
      ['6', 'agent', false],
      ['6', 'build', false],
    ]);
  });

  it('G-MG-8 strips the chunk-only bulk token `bk`, copies signals (no aliasing), returns fresh objects', () => {
    const f = instanceFactory();
    const inc = f.inst({ issueId: '1', bk: 'tok123', signals: ['bounce'], score: 35 });
    const out = mergeInstances([], [inc], none, mp());
    expect('bk' in (out[0] ?? {})).toBe(false);
    expect(out[0]).not.toBe(inc);
    expect(out[0]?.signals).not.toBe(inc.signals);
    expect(inc.bk).toBe('tok123'); // input untouched
  });

  it('G-MG-9 output is sorted by (issueId NUMERIC, at, from, to): "9" < "10" < "100"', () => {
    const f = instanceFactory();
    const list = [
      f.inst({ issueId: '100', at: NOW - DAY_MS }),
      f.inst({ issueId: '10', at: NOW - DAY_MS }),
      f.inst({ issueId: '9', at: NOW - DAY_MS, edge: 'review>verify' }),
      f.inst({ issueId: '9', at: NOW - 2 * DAY_MS, edge: 'verify>release' }),
      f.inst({ issueId: '9', at: NOW - DAY_MS, edge: 'build>review' }),
    ];
    const out = mergeInstances([], list, none, mp());
    expect(out.map((i) => `${i.issueId}:${i.from}>${i.to}`)).toEqual([
      '9:verify>release',
      '9:build>review',
      '9:review>verify',
      '10:define>build',
      '100:define>build',
    ]);
  });

  it('G-MG-10 duplicate keys (a duplicate chunk delivery) collapse; the closed / higher-score row wins; flags OR', () => {
    const f = instanceFactory();
    const a = f.inst({ issueId: '1', at: NOW - DAY_MS, closed: false, score: 10, bulk: true });
    const b = f.inst({ issueId: '1', at: NOW - DAY_MS, closed: true, score: 5, exposed: true });
    const c = f.inst({ issueId: '1', at: NOW - DAY_MS, closed: true, score: 40 });
    const out = mergeInstances([a], [b, c], none, mp());
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ closed: true, score: 40, bulk: true, exposed: true });
    const dup = mergeInstances([a, a], [], none, mp());
    expect(dup).toHaveLength(1);
  });

  it('G-MG-11 does not mutate its inputs', () => {
    const f = instanceFactory();
    const prev = [f.inst({ issueId: '1', closed: false, at: NOW - 5 * DAY_MS })];
    const inc = [f.inst({ issueId: '2', bk: 'x' })];
    const before = JSON.stringify([prev, inc]);
    mergeInstances(prev, inc, new Set(['1']), mp());
    expect(JSON.stringify([prev, inc])).toBe(before);
  });

  it('G-MG-12 rejects invalid parameters (programmer error)', () => {
    expect(() => mergeInstances([], [], none, mp({ windowMs: 0 }))).toThrow();
    expect(() => mergeInstances([], [], none, mp({ lookbackDays: -1 }))).toThrow();
    expect(() => mergeInstances([], [], none, mp({ now: Number.NaN }))).toThrow();
  });

  it('G-MG-13 drops a previous row with a non-finite timestamp rather than keeping corrupt data', () => {
    const f = instanceFactory();
    const bad = f.inst({ at: Number.NaN });
    expect(mergeInstances([bad], [], none, mp())).toEqual([]);
  });
});

describe('mergeInstances — properties', () => {
  it('P-MERGE-idempotent: merging the same batch twice equals merging it once', async () => {
    await checkProperty(
      fc.property(arbScenario, ({ previous, incoming, reprocessed }) => {
        const once = mergeInstances(previous, incoming, reprocessed, mp());
        const twice = mergeInstances(once, incoming, reprocessed, mp());
        expect(twice).toEqual(once);
      }),
    );
  });

  it('P-MERGE-commutative: disjoint chunk sets merge to the same result in either order, and equal one combined merge', async () => {
    await checkProperty(
      fc.property(arbInstances(60, 25), arbInstances(50, 40), (previous, pool) => {
        const incA = pool.filter((i) => Number(i.issueId) % 2 === 0);
        const incB = pool.filter((i) => Number(i.issueId) % 2 === 1);
        const ra = issueSet(incA);
        const rb = issueSet(incB);
        const ab = mergeInstances(mergeInstances(previous, incA, ra, mp()), incB, rb, mp());
        const ba = mergeInstances(mergeInstances(previous, incB, rb, mp()), incA, ra, mp());
        const together = mergeInstances(
          previous,
          [...incA, ...incB],
          new Set([...ra, ...rb]),
          mp(),
        );
        expect(ba).toEqual(ab);
        expect(together).toEqual(ab);
      }),
    );
  });

  it('P-INC-merge: incremental merge == recomputation from the union (instances AND aggregates)', async () => {
    await checkProperty(
      fc.property(arbScenario, ({ previous, incoming, reprocessed }) => {
        // When a re-processed instance was flagged before, the stored flag is sticky; a fresh computation that
        // already knows those flags (the incoming rows carry them) must therefore be identical to the merge.
        const prevByKey = new Map(previous.map((p) => [instanceKey(p), p]));
        const withFlags = incoming.map((i) => {
          const p = prevByKey.get(instanceKey(i));
          return p === undefined
            ? i
            : { ...i, bulk: i.bulk || p.bulk, exposed: i.exposed || p.exposed };
        });
        const merged = mergeInstances(previous, withFlags, reprocessed, mp());
        const survivors = previous.filter((i) => !reprocessed.has(i.issueId));
        const fresh = mergeInstances([], [...survivors, ...withFlags], none, mp());
        expect(merged).toEqual(fresh);
        const params = {
          now: NOW,
          windowMs: WINDOW_MS,
          lossThreshold: LOSS_THRESHOLD,
          lookbackDays: LOOKBACK_DAYS,
          installAt: null,
        };
        expect(computeAggregates(merged, params)).toEqual(computeAggregates(fresh, params));
      }),
    );
  });

  it('P-MERGE-sticky: for every surviving key seen before on a reprocessed issue, bulk/exposed never regress', async () => {
    await checkProperty(
      fc.property(arbScenario, ({ previous, incoming, reprocessed }) => {
        const out = mergeInstances(previous, incoming, reprocessed, mp());
        const byKey = new Map(out.map((i) => [instanceKey(i), i]));
        for (const prev of previous) {
          const hit = byKey.get(instanceKey(prev));
          if (hit === undefined) continue;
          if (prev.bulk) expect(hit.bulk).toBe(true);
          if (prev.exposed) expect(hit.exposed).toBe(true);
        }
      }),
    );
  });

  it('P-MERGE-shape: sorted, unique keys, in lookback, no `bk`, untouched issues preserved, closed never regresses', async () => {
    await checkProperty(
      fc.property(arbScenario, ({ previous, incoming, reprocessed }) => {
        const out = mergeInstances(previous, incoming, reprocessed, mp());
        const start = NOW - LOOKBACK_DAYS * DAY_MS;
        const keys = out.map(instanceKey);
        expect(new Set(keys).size).toBe(keys.length);
        expect(out.every((i) => i.at >= start && !('bk' in i))).toBe(true);
        for (let i = 1; i < out.length; i++) {
          const a = out[i - 1];
          const b = out[i];
          if (a === undefined || b === undefined) continue;
          expect(Number(a.issueId) <= Number(b.issueId)).toBe(true);
          if (a.issueId === b.issueId) expect(a.at <= b.at).toBe(true);
        }
        // issues neither reprocessed nor in `incoming` keep their (in-lookback) rows
        const touched = new Set([...reprocessed, ...issueSet(incoming)]);
        for (const prev of previous) {
          if (touched.has(prev.issueId) || prev.at < start) continue;
          const hit = out.find((i) => instanceKey(i) === instanceKey(prev));
          expect(hit).toBeDefined();
          if (prev.closed) expect(hit?.closed).toBe(true);
        }
      }),
    );
  });

  it('P-MERGE-close: every pending row that the plan rule says is mature comes out closed, and nothing else changes closed→open', async () => {
    await checkProperty(
      fc.property(arbInstances(60, 12), (list) => {
        const out = mergeInstances([], list, none, mp());
        for (const o of out) {
          const sameIssue = out.filter((x) => x.issueId === o.issueId && x.at > o.at);
          const nextAt = sameIssue.reduce((m, x) => Math.min(m, x.at), Number.POSITIVE_INFINITY);
          const input = list.find((i) => instanceKey(i) === instanceKey(o));
          if (input === undefined) continue;
          const mustClose = NOW >= Math.min(o.at + WINDOW_MS, nextAt);
          expect(o.closed).toBe(input.closed || mustClose);
        }
      }),
    );
  });
});
