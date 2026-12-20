/**
 * Aggregation (plan/04 §8): all instances → AggregateSnapshot + GuardDigest + ReplayDigest.
 *
 * Pure and deterministic: no clock, no randomness, input order irrelevant, inputs never mutated.
 * Every count is an integer; rates are derived last and no decision is taken on a float equality.
 */
import { DAY_MS, HOUR_MS } from '../constants';
import { InvariantError } from '../result';
import type { Instance, Ms } from '../types';
import { buildEdges, buildOverall, bucketize } from './edges';
import { buildGuardDigest, buildReplayDigest } from './digest';
import { buildProof, weeklySeries } from './trends';
import type { AggregateSnapshot, GuardDigest, ReplayDigest, TrendsAgg } from './types';
import { isWellFormed } from './util';

export interface AggregateParams {
  now: Ms;
  windowMs: Ms;
  lossThreshold: number;
  lookbackDays: number;
  /** First Guard exposure ever in this project; `null` ⇒ no proof. */
  installAt: Ms | null;
}

export type { MergeParams } from './merge';
export { mergeInstances } from './merge';
export { baselineFeaturesFor } from './baseline';
export { evidenceText } from './checklist';
export { weekStartOf } from './trends';
export { topSignals } from './digest';
export { compareFractions, percentRounded } from './util';
export type * from './types';

function validate(p: AggregateParams): void {
  if (
    !Number.isFinite(p.now) ||
    !(p.windowMs > 0) ||
    !Number.isFinite(p.windowMs) ||
    !(p.lookbackDays > 0) ||
    !Number.isFinite(p.lookbackDays) ||
    !Number.isFinite(p.lossThreshold)
  ) {
    throw new InvariantError(
      'computeAggregates: now, windowMs, lookbackDays and lossThreshold must be finite (windowMs, lookbackDays > 0)',
    );
  }
}

export function computeAggregates(
  instances: readonly Instance[],
  p: AggregateParams,
): { agg: AggregateSnapshot; guard: GuardDigest; replay: ReplayDigest } {
  validate(p);
  const lookbackStart = p.now - p.lookbackDays * DAY_MS;
  const clean = instances.filter(isWellFormed);
  const { buckets, eligible, pending } = bucketize(clean, lookbackStart);

  const edgeParams = { now: p.now, lookbackDays: p.lookbackDays, lossThreshold: p.lossThreshold };
  const edges = buildEdges(buckets, edgeParams);

  const weekly = {
    now: p.now,
    windowMs: p.windowMs,
    lookbackDays: p.lookbackDays,
    lossThreshold: p.lossThreshold,
  };
  const byEdge: TrendsAgg['byEdge'] = {};
  for (const b of buckets) {
    if (b.eligible.length > 0) byEdge[b.id] = weeklySeries(b.eligible, weekly);
  }
  const trends: TrendsAgg = { overall: weeklySeries(eligible, weekly), byEdge };

  const agg: AggregateSnapshot = {
    v: 1,
    computedAt: p.now,
    windowHours: p.windowMs / HOUR_MS,
    lossThreshold: p.lossThreshold,
    lookbackDays: p.lookbackDays,
    overall: buildOverall(eligible, pending, p.lossThreshold),
    edges,
    trends,
    proof: buildProof(eligible, p.installAt, p.lossThreshold),
  };
  return {
    agg,
    guard: buildGuardDigest(edges, p.now),
    replay: buildReplayDigest(clean, lookbackStart, p.now),
  };
}
