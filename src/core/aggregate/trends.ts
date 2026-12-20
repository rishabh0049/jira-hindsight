/**
 * Weekly trend buckets and the Guard "proof" comparison (plan/04 §8 "Trends & proof").
 *
 * Time arithmetic is pure integer math on epoch milliseconds: a bucket is Monday 00:00 UTC, so daylight-saving
 * transitions and the host time zone cannot shift an instance into a different week (EC-32).
 */
import { newcombeDiff, wilson } from '../stats';
import { CONSTANTS, DAY_MS, WEEK_MS } from '../constants';
import type { Instance, Ms } from '../types';
import type { ProofAgg, ProofArm, WeeklyPoint } from './types';
import { safeRate } from './util';

/** 1970-01-05 00:00 UTC, the first Monday after the epoch (the epoch itself is a Thursday). */
const FIRST_MONDAY_MS = 4 * DAY_MS;

/** Monday 00:00 UTC of the week containing `t`. */
export function weekStartOf(t: Ms): Ms {
  return Math.floor((t - FIRST_MONDAY_MS) / WEEK_MS) * WEEK_MS + FIRST_MONDAY_MS;
}

export interface WeeklyParams {
  now: Ms;
  windowMs: Ms;
  lookbackDays: number;
  lossThreshold: number;
}

/** Number of weekly buckets plotted: every week overlapping the lookback, capped at MAX_TREND_WEEKS. */
export function trendWeekStarts(p: Pick<WeeklyParams, 'now' | 'lookbackDays'>): Ms[] {
  const last = weekStartOf(p.now);
  const firstInLookback = weekStartOf(p.now - p.lookbackDays * DAY_MS);
  const first = Math.max(firstInLookback, last - (CONSTANTS.MAX_TREND_WEEKS - 1) * WEEK_MS);
  const out: Ms[] = [];
  for (let ws = first; ws <= last; ws += WEEK_MS) out.push(ws);
  return out;
}

/**
 * Continuous weekly series over `eligible` instances. Empty weeks are emitted as n=0 points (continuous chart axis).
 * A week is `partial` iff `weekEnd + window > now`: some of its handoffs may still be open, so its rate is biased.
 */
export function weeklySeries(eligible: readonly Instance[], p: WeeklyParams): WeeklyPoint[] {
  const starts = trendWeekStarts(p);
  const first = starts[0];
  if (first === undefined) return [];
  const n = new Array<number>(starts.length).fill(0);
  const k = new Array<number>(starts.length).fill(0);
  for (const inst of eligible) {
    const idx = Math.round((weekStartOf(inst.at) - first) / WEEK_MS);
    if (idx < 0 || idx >= starts.length) continue;
    n[idx] = (n[idx] ?? 0) + 1;
    if (inst.score >= p.lossThreshold) k[idx] = (k[idx] ?? 0) + 1;
  }
  return starts.map((weekStart, idx) => {
    const nn = n[idx] ?? 0;
    const kk = k[idx] ?? 0;
    return {
      weekStart,
      n: nn,
      k: kk,
      rate: safeRate(kk, nn),
      partial: weekStart + WEEK_MS + p.windowMs > p.now,
    };
  });
}

function arm(k: number, n: number): ProofArm {
  return { n, k, rate: safeRate(k, n), ci: wilson(k, n) };
}

/**
 * Exposure comparison. Only instances at/after the first-ever exposure are comparable; both arms need MIN_SUPPORT.
 * Always an ASSOCIATION (the Guard is opt-in per viewer; self-selection is possible).
 */
export function buildProof(
  eligible: readonly Instance[],
  installAt: Ms | null,
  lossThreshold: number,
): ProofAgg | null {
  if (installAt === null || !Number.isFinite(installAt)) return null;
  let nE = 0;
  let kE = 0;
  let nU = 0;
  let kU = 0;
  for (const inst of eligible) {
    if (inst.at < installAt) continue;
    const loss = inst.score >= lossThreshold ? 1 : 0;
    if (inst.exposed) {
      nE += 1;
      kE += loss;
    } else {
      nU += 1;
      kU += loss;
    }
  }
  if (nE < CONSTANTS.MIN_SUPPORT || nU < CONSTANTS.MIN_SUPPORT) return null;
  const ci = newcombeDiff(kE, nE, kU, nU);
  /* c8 ignore next -- unreachable: both arms are non-empty here */
  if (ci === null) return null;
  return {
    installAt,
    exposed: arm(kE, nE),
    unexposed: arm(kU, nU),
    riskDifference: kE / nE - kU / nU,
    riskDifferenceCi: ci,
    kind: 'association',
  };
}
