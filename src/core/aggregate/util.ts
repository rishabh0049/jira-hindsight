/**
 * Small exact-arithmetic helpers shared by aggregation, guard and sample modules.
 *
 * Rule of the module: decisions (thresholds, ranking, rounding) are taken on INTEGER counts wherever possible,
 * never on `k/n` floats, so that results do not depend on binary rounding noise.
 */
import type { Instance } from '../types';

/**
 * Sign of `k1/n1 − k2/n2` for positive denominators, computed exactly on integers
 * (counts stay far below 2^53 / 2, so the products are exact).
 */
export function compareFractions(k1: number, n1: number, k2: number, n2: number): number {
  return k1 * n2 - k2 * n1;
}

/** `round(100·k/n)` with ties rounded up, computed on integers (naive `Math.round(k/n*100)` mis-rounds e.g. 57/200). */
export function percentRounded(k: number, n: number): number {
  if (n <= 0) return 0;
  return Math.floor((200 * k + n) / (2 * n));
}

/** Total order on Jira issue ids: numeric ascending for digit strings (length, then lexicographic); stable for anything else. */
export function compareIssueIds(a: string, b: string): number {
  if (a.length !== b.length) return a.length - b.length;
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Deterministic total order on instances: (issueId numeric, at, from, to). Equal only for the same instance key. */
export function compareInstances(
  a: Pick<Instance, 'issueId' | 'at' | 'from' | 'to'>,
  b: Pick<Instance, 'issueId' | 'at' | 'from' | 'to'>,
): number {
  const byIssue = compareIssueIds(a.issueId, b.issueId);
  if (byIssue !== 0) return byIssue;
  if (a.at !== b.at) return a.at - b.at;
  if (a.from !== b.from) return a.from < b.from ? -1 : 1;
  if (a.to !== b.to) return a.to < b.to ? -1 : 1;
  return 0;
}

/** Defensive filter: the codec validates instances, but one corrupt row must never poison the whole snapshot. */
export function isWellFormed(i: Instance): boolean {
  return Number.isFinite(i.at) && Number.isFinite(i.score);
}

/** `rate` as a number that is never NaN: an empty group has rate 0 (its CI is null, so nobody reads the 0 as data). */
export function safeRate(k: number, n: number): number {
  return n > 0 ? k / n : 0;
}
