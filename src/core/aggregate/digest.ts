/**
 * Small read-optimised digests derived from the aggregate: the Guard digest (`gd`) read on every issue view,
 * and the replay digest (`rp`) read by the Replay tab.
 */
import { CONSTANTS, SIGNALS } from '../constants';
import type { Instance, Ms } from '../types';
import { edgeOf } from '../types';
import type {
  EdgeAgg,
  GuardDigest,
  GuardEdgeDigest,
  ReplayDigest,
  ReplayEvent,
  SignalStat,
} from './types';
import { compareInstances, compareFractions } from './util';

const GUARD_TOP_SIGNALS = 3;

/** Top signals by rate (integer compare; ties → canonical SIGNALS order). Signals never observed are omitted. */
export function topSignals(
  signals: readonly SignalStat[],
  limit = GUARD_TOP_SIGNALS,
): SignalStat[] {
  const order = new Map<string, number>(SIGNALS.map((s, i) => [s, i]));
  return signals
    .filter((s) => s.count > 0)
    .map((s) => ({ ...s }))
    .sort(
      (a, b) =>
        compareFractions(b.count, 1, a.count, 1) ||
        (order.get(a.signal) ?? 0) - (order.get(b.signal) ?? 0),
    )
    .slice(0, limit);
}

/**
 * Guard digest: one compact entry per edge that has data. `degenerate` is dropped from the embedded checklist
 * (the brief never reads it; the full checklist lives in the aggregate) to keep the digest well under 12 KB.
 */
export function buildGuardDigest(edges: readonly EdgeAgg[], now: Ms): GuardDigest {
  const out: GuardDigest['edges'] = {};
  const sorted = [...edges].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const e of sorted) {
    if (e.n === 0) continue;
    const entry: GuardEdgeDigest = {
      edgeId: e.id,
      n: e.n,
      k: e.k,
      rate: e.rate,
      checklist: { ...e.checklist, degenerate: [] },
      signals: topSignals(e.signals),
      exampleIssueIds: [...e.exampleIssueIds],
    };
    out[e.id] = entry;
  }
  return { v: 1, computedAt: now, edges: out };
}

/** Most recent non-bulk handoffs (closed or pending) in the lookback, ascending by time; `total` is pre-truncation. */
export function buildReplayDigest(
  instances: readonly Instance[],
  lookbackStart: Ms,
  now: Ms,
): ReplayDigest {
  const rows = instances.filter((i) => !i.bulk && i.at >= lookbackStart).sort(compareByTime);
  const kept = rows.slice(Math.max(0, rows.length - CONSTANTS.MAX_REPLAY_EVENTS));
  const events: ReplayEvent[] = kept.map((i) => ({ at: i.at, edge: edgeOf(i), score: i.score }));
  return { v: 1, computedAt: now, events, total: rows.length };
}

function compareByTime(a: Instance, b: Instance): number {
  return a.at - b.at || compareInstances(a, b);
}
