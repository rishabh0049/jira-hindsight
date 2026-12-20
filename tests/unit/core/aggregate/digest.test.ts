import { describe, expect, it } from 'vitest';
import { computeAggregates, topSignals } from '@/core/aggregate';
import type { AggregateParams, SignalStat } from '@/core/aggregate';
import { buildGuardDigest } from '@/core/aggregate/digest';
import { CONSTANTS, DAY_MS, HOUR_MS, SIGNALS } from '@/core/constants';
import type { Instance } from '@/core/types';
import { sampleSnapshot } from '@/core/sample';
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

const stat = (signal: SignalStat['signal'], count: number, n = 100): SignalStat => ({
  signal,
  count,
  rate: count / n,
});

describe('topSignals (guard "what usually goes wrong")', () => {
  it('G-GD-1 top 3 by rate desc, ties broken by canonical signal order, zero-count signals omitted', () => {
    const stats = [
      stat('bounce', 10),
      stat('reopen', 0),
      stat('clarify', 30),
      stat('scope', 10),
      stat('reassign', 10),
      stat('blocked', 20),
    ];
    expect(topSignals(stats).map((s) => s.signal)).toEqual(['clarify', 'blocked', 'bounce']);
    expect(topSignals(stats, 5).map((s) => s.signal)).toEqual([
      'clarify',
      'blocked',
      'bounce',
      'scope',
      'reassign',
    ]);
    expect(topSignals(stats.map((s) => ({ ...s, count: 0, rate: 0 })))).toEqual([]);
  });

  it('G-GD-2 is independent of input order and does not mutate its input', () => {
    const stats = SIGNALS.map((s, i) => stat(s, (i % 3) + 1));
    const frozen = JSON.stringify(stats);
    const a = topSignals(stats);
    const b = topSignals([...stats].reverse());
    expect(b).toEqual(a);
    expect(JSON.stringify(stats)).toBe(frozen);
  });
});

describe('guard digest', () => {
  it('G-GD-3 one entry per edge with data, keyed & ordered by edge id; empty (n=0) edges are omitted', () => {
    const f = instanceFactory();
    const list = [
      ...edgeBatch(f, 'verify>release', 20, 2),
      ...edgeBatch(f, 'build>review', 20, 4, { signals: ['bounce'] }),
      f.inst({ edge: 'define>build', closed: false }),
    ];
    const { guard, agg } = run(list);
    expect(guard.v).toBe(1);
    expect(guard.computedAt).toBe(NOW);
    expect(Object.keys(guard.edges)).toEqual(['build>review', 'verify>release']);
    const e = guard.edges['build>review'];
    const a = agg.edges.find((x) => x.id === 'build>review');
    expect(e).toMatchObject({ edgeId: 'build>review', n: 20, k: 4, rate: 0.2 });
    expect(e?.exampleIssueIds).toEqual(a?.exampleIssueIds);
    expect(e?.checklist.degenerate).toEqual([]); // dropped in the digest
    expect(e?.checklist.baseline).toBe(true);
    expect(e?.signals).toEqual(topSignals(a?.signals ?? []));
    // the digest never aliases aggregate arrays
    e?.exampleIssueIds.push('x');
    expect(a?.exampleIssueIds).not.toContain('x');
  });

  it('G-GD-4 buildGuardDigest is deterministic regardless of edge order', () => {
    const f = instanceFactory();
    const { agg } = run([
      ...edgeBatch(f, 'review>verify', 20, 5),
      ...edgeBatch(f, 'define>build', 20, 5),
    ]);
    const a = buildGuardDigest(agg.edges, NOW);
    const b = buildGuardDigest([...agg.edges].reverse(), NOW);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('G-GD-5 sample digest stays well under 12 KB (raw JSON)', () => {
    const { guard } = sampleSnapshot(1337, NOW);
    expect(JSON.stringify(guard).length).toBeLessThanOrEqual(12 * 1024);
  });
});

describe('replay digest', () => {
  it('G-RP-1 keeps the MAX_REPLAY_EVENTS most recent non-bulk handoffs ascending by time; total counts all', () => {
    const f = instanceFactory();
    const n = CONSTANTS.MAX_REPLAY_EVENTS + 500;
    const list: Instance[] = [];
    for (let i = 0; i < n; i++) {
      list.push(
        f.inst({ at: NOW - 80 * DAY_MS + i * 60_000, score: i % 100, closed: i % 7 !== 0 }),
      );
    }
    list.push(f.inst({ at: NOW - DAY_MS, bulk: true, score: 99 })); // bulk never appears
    const { replay } = run(list);
    expect(replay.total).toBe(n);
    expect(replay.events).toHaveLength(CONSTANTS.MAX_REPLAY_EVENTS);
    for (let i = 1; i < replay.events.length; i++) {
      expect(replay.events[i]?.at ?? 0).toBeGreaterThanOrEqual(replay.events[i - 1]?.at ?? 0);
    }
    // the newest handoff is present, the oldest 500 are not
    expect(replay.events.at(-1)?.at).toBe(NOW - 80 * DAY_MS + (n - 1) * 60_000);
    expect(replay.events[0]?.at).toBe(NOW - 80 * DAY_MS + 500 * 60_000);
    expect(replay.events[0]).toEqual({
      at: NOW - 80 * DAY_MS + 500 * 60_000,
      edge: 'define>build',
      score: 500 % 100,
    });
  });

  it('G-RP-2 includes PENDING non-bulk handoffs, excludes bulk and out-of-lookback, below the cap total == length', () => {
    const f = instanceFactory();
    const list = [
      f.inst({ at: NOW - 2 * HOUR_MS, closed: false, edge: 'build>agent', score: 10 }),
      f.inst({ at: NOW - 5 * DAY_MS, closed: true, score: 40 }),
      f.inst({ at: NOW - 6 * DAY_MS, bulk: true }),
      f.inst({ at: NOW - (LOOKBACK_DAYS + 1) * DAY_MS }),
    ];
    const { replay } = run(list);
    expect(replay.total).toBe(2);
    expect(replay.events).toEqual([
      { at: NOW - 5 * DAY_MS, edge: 'define>build', score: 40 },
      { at: NOW - 2 * HOUR_MS, edge: 'build>agent', score: 10 },
    ]);
  });

  it('G-RP-3 equal timestamps are ordered deterministically (issue id, then edge)', () => {
    const f = instanceFactory();
    const at = NOW - DAY_MS;
    const list = [
      f.inst({ issueId: '30', at, score: 3 }),
      f.inst({ issueId: '4', at, score: 1, edge: 'build>review' }),
      f.inst({ issueId: '4', at, score: 2, edge: 'define>build' }),
    ];
    const a = run(list).replay.events.map((e) => e.score);
    const b = run([...list].reverse()).replay.events.map((e) => e.score);
    expect(a).toEqual([1, 2, 3]);
    expect(b).toEqual(a);
  });
});
