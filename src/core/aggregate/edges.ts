/**
 * Per-edge statistics, hotspot ranking and the overall roll-up (plan/04 §8).
 */
import { wilson } from '../stats';
import { CONSTANTS, DAY_MS, SIGNALS } from '../constants';
import type { EdgeId, Instance, Ms, Signal } from '../types';
import { edgeOf } from '../types';
import { learnChecklist } from './checklist';
import type { EdgeAgg, OverallAgg, Rate, SignalStat, TrendCompare } from './types';
import { compareFractions, compareIssueIds, safeRate } from './util';

export interface EdgeBucket {
  id: EdgeId;
  from: Instance['from'];
  to: Instance['to'];
  /** Closed, non-bulk, in-lookback. */
  eligible: Instance[];
  /** Open, non-bulk, in-lookback. */
  pending: number;
}

export interface EdgeParams {
  now: Ms;
  lookbackDays: number;
  lossThreshold: number;
}

/** Groups instances into edges. Bulk and out-of-lookback instances never contribute (plan/04 §5). */
export function bucketize(
  instances: readonly Instance[],
  lookbackStart: Ms,
): { buckets: EdgeBucket[]; eligible: Instance[]; pending: number } {
  const map = new Map<EdgeId, EdgeBucket>();
  const eligible: Instance[] = [];
  let pending = 0;
  for (const inst of instances) {
    if (inst.bulk || inst.at < lookbackStart) continue;
    const id = edgeOf(inst);
    let b = map.get(id);
    if (b === undefined) {
      b = { id, from: inst.from, to: inst.to, eligible: [], pending: 0 };
      map.set(id, b);
    }
    if (inst.closed) {
      b.eligible.push(inst);
      eligible.push(inst);
    } else {
      b.pending += 1;
      pending += 1;
    }
  }
  const buckets = [...map.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { buckets, eligible, pending };
}

interface Tally {
  n: number;
  k: number;
  sumScore: number;
  signalCounts: Record<Signal, number>;
}

function tally(list: readonly Instance[], lossThreshold: number): Tally {
  const signalCounts: Record<Signal, number> = {
    bounce: 0,
    reopen: 0,
    clarify: 0,
    scope: 0,
    reassign: 0,
    blocked: 0,
  };
  let k = 0;
  let sumScore = 0;
  for (const inst of list) {
    if (inst.score >= lossThreshold) k += 1;
    sumScore += inst.score;
    // a signal counts once per instance even if a corrupt row repeats it
    for (const s of new Set(inst.signals)) signalCounts[s] += 1;
  }
  return { n: list.length, k, sumScore, signalCounts };
}

function signalStats(t: Tally): SignalStat[] {
  return SIGNALS.map((signal) => ({
    signal,
    count: t.signalCounts[signal],
    rate: safeRate(t.signalCounts[signal], t.n),
  }));
}

function rateOf(list: readonly Instance[], lossThreshold: number): Rate {
  let k = 0;
  for (const inst of list) if (inst.score >= lossThreshold) k += 1;
  return { n: list.length, k, rate: safeRate(k, list.length) };
}

/** Last 30 d vs the previous 60 d; null unless BOTH arms have at least MIN_SUPPORT instances. */
function trendOf(eligible: readonly Instance[], p: EdgeParams): TrendCompare | null {
  const recentStart = p.now - 30 * DAY_MS;
  const priorStart = p.now - 90 * DAY_MS;
  const recent: Instance[] = [];
  const prior: Instance[] = [];
  for (const inst of eligible) {
    if (inst.at >= recentStart) recent.push(inst);
    else if (inst.at >= priorStart) prior.push(inst);
  }
  if (recent.length < CONSTANTS.MIN_SUPPORT || prior.length < CONSTANTS.MIN_SUPPORT) return null;
  return { recent: rateOf(recent, p.lossThreshold), prior: rateOf(prior, p.lossThreshold) };
}

/** ≤ MAX_EXAMPLES_STORED most recent loss instances, distinct issues, deterministic order. */
function exampleIds(eligible: readonly Instance[], lossThreshold: number): string[] {
  // Only the issue id is reported and each issue appears once, so (at desc, issue id desc) fully determines the output;
  // two losses of the same issue at the same instant are interchangeable.
  const losses = eligible
    .filter((i) => i.score >= lossThreshold)
    .sort((a, b) => b.at - a.at || compareIssueIds(b.issueId, a.issueId));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const inst of losses) {
    if (seen.has(inst.issueId)) continue;
    seen.add(inst.issueId);
    out.push(inst.issueId);
    if (out.length >= CONSTANTS.MAX_EXAMPLES_STORED) break;
  }
  return out;
}

export function buildEdges(buckets: readonly EdgeBucket[], p: EdgeParams): EdgeAgg[] {
  const weeks = p.lookbackDays / 7;
  const rows = buckets.map((b) => {
    const t = tally(b.eligible, p.lossThreshold);
    const lowVolume = t.n < CONSTANTS.MIN_SUPPORT;
    const agg: EdgeAgg = {
      id: b.id,
      from: b.from,
      to: b.to,
      n: t.n,
      k: t.k,
      rate: safeRate(t.k, t.n),
      ci: wilson(t.k, t.n),
      meanScore: t.n > 0 ? t.sumScore / t.n : 0,
      signals: signalStats(t),
      pending: b.pending,
      volumePerWeek: t.n / weeks,
      trend: trendOf(b.eligible, p),
      rank: 0,
      lowVolume,
      checklist: learnChecklist(b.to, b.eligible, p.lossThreshold),
      exampleIssueIds: exampleIds(b.eligible, p.lossThreshold),
    };
    return { agg, sumScore: t.sumScore };
  });

  // Hotspot rank: n × meanScore (= Σ score, an exact integer) desc → rate desc (integer cross-multiply) → id asc.
  const ranked = rows
    .filter((r) => !r.agg.lowVolume)
    .sort(
      (a, b) =>
        b.sumScore - a.sumScore ||
        compareFractions(b.agg.k, b.agg.n, a.agg.k, a.agg.n) ||
        (a.agg.id < b.agg.id ? -1 : a.agg.id > b.agg.id ? 1 : 0),
    );
  ranked.forEach((r, idx) => {
    r.agg.rank = idx + 1;
  });
  const low = rows
    .filter((r) => r.agg.lowVolume)
    .sort((a, b) => (a.agg.id < b.agg.id ? -1 : a.agg.id > b.agg.id ? 1 : 0));
  return [...ranked, ...low].map((r) => r.agg);
}

export function buildOverall(
  eligible: readonly Instance[],
  pending: number,
  lossThreshold: number,
): OverallAgg {
  const t = tally(eligible, lossThreshold);
  return {
    n: t.n,
    k: t.k,
    rate: safeRate(t.k, t.n),
    ci: wilson(t.k, t.n),
    meanScore: t.n > 0 ? t.sumScore / t.n : 0,
    pending,
    handoffs: t.n,
  };
}
