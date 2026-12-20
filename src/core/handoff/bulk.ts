/**
 * Bulk-cleanup exclusion (EC-10).
 *
 * Each chunk tags its instances with a transient token `bk = HMAC(actor, floor(at / BULK_MOVE_SEC))`. The finalizer
 * counts tokens across ALL chunks of a run; a token with total ≥ BULK_MOVE_N means one actor moved ≥ N issues inside
 * one S-second bucket, so those instances become `bulk` (excluded from rates, learning and replay).
 * `bulk` is STICKY: once true it stays true on incremental reprocessing, and `bk` is always stripped (it is derived
 * from an actor identity and must never be persisted in a published block).
 */
import { InvariantError } from '../../shared/result';
import type { Instance } from '../types';

/** Number of instances carrying each bulk token. Instances without a token are ignored. */
export function countBulkTokens(instances: readonly Instance[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const i of instances) {
    if (i.bk !== undefined) counts.set(i.bk, (counts.get(i.bk) ?? 0) + 1);
  }
  return counts;
}

/** Sums per-chunk token counts (commutative and associative). */
export function mergeBulkCounts(maps: Iterable<ReadonlyMap<string, number>>): Map<string, number> {
  const total = new Map<string, number>();
  for (const m of maps) {
    for (const [token, n] of m) total.set(token, (total.get(token) ?? 0) + n);
  }
  return total;
}

/**
 * `bulk = existing bulk OR total(bk) ≥ threshold`; strips `bk`. Returns new objects only where something changed
 * (an instance without `bk` and with unchanged `bulk` is returned by reference).
 */
export function applyBulkTokens(
  instances: readonly Instance[],
  totals: ReadonlyMap<string, number>,
  threshold: number,
): Instance[] {
  if (!Number.isInteger(threshold) || threshold < 1) {
    throw new InvariantError(
      `applyBulkTokens: threshold must be an integer ≥ 1 (got ${threshold})`,
    );
  }
  return instances.map((i) => {
    if (i.bk === undefined) return i;
    const { bk, ...rest } = i;
    return { ...rest, bulk: i.bulk || (totals.get(bk) ?? 0) >= threshold };
  });
}
