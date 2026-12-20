import { describe, expect, it } from 'vitest';
import { computeAggregates } from '@/core/aggregate';
import { buildEdges, bucketize } from '@/core/aggregate/edges';
import { CONSTANTS, DAY_MS } from '@/core/constants';
import type { Instance } from '@/core/types';
import {
  edgeBatch,
  instanceFactory,
  LOOKBACK_DAYS,
  LOSS_SCORE,
  LOSS_THRESHOLD,
  NOW,
  QUIET_SCORE,
  WINDOW_MS,
} from '@tests/support/instanceBuilders';

const PARAMS = { now: NOW, lookbackDays: LOOKBACK_DAYS, lossThreshold: LOSS_THRESHOLD };
const LOOKBACK_START = NOW - LOOKBACK_DAYS * DAY_MS;

const aggregate = (list: readonly Instance[]) =>
  computeAggregates(list, {
    now: NOW,
    windowMs: WINDOW_MS,
    lossThreshold: LOSS_THRESHOLD,
    lookbackDays: LOOKBACK_DAYS,
    installAt: null,
  });

describe('bucketize — deterministic bucket order', () => {
  it('buckets are ordered by edge id (ascending) whatever the input order', () => {
    const f = instanceFactory();
    const list = [
      ...edgeBatch(f, 'verify>release', 2, 0),
      ...edgeBatch(f, 'build>review', 2, 0),
      ...edgeBatch(f, 'define>build', 2, 0),
      ...edgeBatch(f, 'build>agent', 2, 0),
    ];
    expect(bucketize(list, LOOKBACK_START).buckets.map((b) => b.id)).toEqual([
      'build>agent',
      'build>review',
      'define>build',
      'verify>release',
    ]);
    expect(bucketize([...list].reverse(), LOOKBACK_START).buckets.map((b) => b.id)).toEqual([
      'build>agent',
      'build>review',
      'define>build',
      'verify>release',
    ]);
  });
});

describe('buildEdges — ranking ties and low-volume ordering do not depend on the bucket order', () => {
  const reversed = (list: readonly Instance[]) =>
    buildEdges([...bucketize(list, LOOKBACK_START).buckets].reverse(), PARAMS);

  it('equal hotspot score and equal rate ⇒ edge id ascending', () => {
    const f = instanceFactory();
    const list = [
      ...edgeBatch(f, 'verify>release', 15, 3),
      ...edgeBatch(f, 'define>build', 15, 3),
      ...edgeBatch(f, 'build>review', 15, 3),
    ];
    const edges = reversed(list);
    expect(edges.map((e) => [e.id, e.rank])).toEqual([
      ['build>review', 1],
      ['define>build', 2],
      ['verify>release', 3],
    ]);
  });

  it('equal hotspot score, different rate ⇒ the higher rate ranks first (exact integer comparison)', () => {
    const f = instanceFactory();
    // both edges: sum of scores = 3 × 35 = 105; rate 3/15 vs 3/21
    const list = [...edgeBatch(f, 'build>review', 21, 3), ...edgeBatch(f, 'define>build', 15, 3)];
    expect(reversed(list).map((e) => [e.id, e.rank])).toEqual([
      ['define>build', 1],
      ['build>review', 2],
    ]);
  });

  it('low-volume edges come after the ranked ones, by id, rank 0, and every edge appears exactly once', () => {
    const f = instanceFactory();
    const list = [
      ...edgeBatch(f, 'verify>release', 3, 3),
      ...edgeBatch(f, 'review>verify', 2, 0),
      ...edgeBatch(f, 'build>agent', 14, 14),
      ...edgeBatch(f, 'define>build', 16, 1),
      ...edgeBatch(f, 'build>review', 15, 15),
    ];
    const edges = reversed(list);
    expect(edges.map((e) => e.id)).toEqual([
      'build>review', // 15 × 35 = 525
      'define>build', // 16 × … = 35  (ranked: n ≥ 15)
      'build>agent', // low volume (14)
      'review>verify',
      'verify>release',
    ]);
    expect(edges.map((e) => e.rank)).toEqual([1, 2, 0, 0, 0]);
    expect(edges.map((e) => e.lowVolume)).toEqual([false, false, true, true, true]);
  });
});

describe('trend arms use the same loss threshold rule (score ≥ threshold) as the headline rate', () => {
  it('an instance scoring exactly the threshold is a loss in BOTH trend arms', () => {
    const f = instanceFactory();
    const recent = Array.from({ length: CONSTANTS.MIN_SUPPORT }, (_, i) =>
      f.inst({ edge: 'define>build', at: NOW - DAY_MS - i * 60_000, score: LOSS_THRESHOLD }),
    );
    const prior = Array.from({ length: CONSTANTS.MIN_SUPPORT }, (_, i) =>
      f.inst({ edge: 'define>build', at: NOW - 45 * DAY_MS - i * 60_000, score: LOSS_THRESHOLD }),
    );
    const justBelow = Array.from({ length: CONSTANTS.MIN_SUPPORT }, (_, i) =>
      f.inst({ edge: 'build>review', at: NOW - DAY_MS - i * 60_000, score: LOSS_THRESHOLD - 1 }),
    );
    const { agg } = aggregate([...recent, ...prior, ...justBelow]);
    const e = agg.edges.find((x) => x.id === 'define>build');
    expect(e?.k).toBe(30);
    expect(e?.trend?.recent).toMatchObject({ n: 15, k: 15, rate: 1 });
    expect(e?.trend?.prior).toMatchObject({ n: 15, k: 15, rate: 1 });
    expect(agg.edges.find((x) => x.id === 'build>review')?.k).toBe(0);
  });

  it('the 30-day boundary: an instance exactly 30 d old is "recent", one millisecond older is "prior"', () => {
    const f = instanceFactory();
    const mk = (age: number, n: number) =>
      Array.from({ length: n }, (_, i) =>
        f.inst({
          edge: 'define>build',
          at: NOW - age - i * 0,
          score: i === 0 ? LOSS_SCORE : QUIET_SCORE,
        }),
      );
    const list = [
      ...mk(30 * DAY_MS, CONSTANTS.MIN_SUPPORT), // all exactly 30 d old ⇒ recent
      ...mk(30 * DAY_MS + 1, CONSTANTS.MIN_SUPPORT), // 1 ms older ⇒ prior
      ...mk(90 * DAY_MS, 1), // exactly 90 d old ⇒ still inside the prior arm
      ...mk(90 * DAY_MS + 1, 1), // outside both arms (but inside the 90 d lookback? no: dropped by lookback)
    ];
    const e = aggregate(list).agg.edges.find((x) => x.id === 'define>build');
    expect(e?.trend?.recent.n).toBe(CONSTANTS.MIN_SUPPORT);
    expect(e?.trend?.prior.n).toBe(CONSTANTS.MIN_SUPPORT + 1);
  });
});

describe('example issues', () => {
  const examples = (list: readonly Instance[], edge = 'define>build') =>
    aggregate(list).agg.edges.find((e) => e.id === edge)?.exampleIssueIds;

  it('a loss scoring exactly the threshold is an example; a score one below is not', () => {
    const f = instanceFactory(100);
    const list = [
      ...edgeBatch(f, 'define>build', 14, 0),
      f.inst({ edge: 'define>build', score: LOSS_THRESHOLD, issueId: '7' }),
      f.inst({ edge: 'define>build', score: LOSS_THRESHOLD - 1, issueId: '8' }),
    ];
    expect(examples(list)).toEqual(['7']);
  });

  it('one issue appears once however many losses it had; newest first; ties by larger issue id; capped at 10', () => {
    const f = instanceFactory(1000);
    const t = NOW - 5 * DAY_MS;
    const list = [
      ...edgeBatch(f, 'define>build', 15, 0),
      // issue 5: two losses (the older one must not add a second entry)
      f.inst({ edge: 'define>build', score: LOSS_SCORE, issueId: '5', at: t }),
      f.inst({ edge: 'define>build', score: LOSS_SCORE, issueId: '5', at: t - 1000 }),
      // same instant, different issues ⇒ larger id first
      f.inst({ edge: 'define>build', score: LOSS_SCORE, issueId: '20', at: t }),
      f.inst({ edge: 'define>build', score: LOSS_SCORE, issueId: '3', at: t }),
      // newest
      f.inst({ edge: 'define>build', score: LOSS_SCORE, issueId: '1', at: t + 1000 }),
      // older ones beyond the cap
      ...Array.from({ length: 12 }, (_, i) =>
        f.inst({
          edge: 'define>build',
          score: LOSS_SCORE,
          issueId: String(900 + i),
          at: t - 10_000 - i,
        }),
      ),
    ];
    const ids = examples(list);
    expect(ids).toHaveLength(CONSTANTS.MAX_EXAMPLES_STORED);
    expect(ids?.slice(0, 4)).toEqual(['1', '20', '5', '3']);
    expect(new Set(ids).size).toBe(ids?.length);
    expect(ids?.slice(4)).toEqual(['900', '901', '902', '903', '904', '905']);
  });
});
