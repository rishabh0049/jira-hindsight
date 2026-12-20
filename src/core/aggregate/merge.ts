/**
 * Finalizer merge (plan/05 §3.3 steps 3–4): fold freshly processed instances into the stored set.
 *
 * Pure and deterministic. Properties (tested): idempotent; commutative over disjoint chunk sets;
 * incremental result == recomputation from the union; sticky flags never regress.
 */
import { DAY_MS } from '../constants';
import type { Instance, Ms } from '../types';
import { instanceKey } from '../types';
import { InvariantError } from '../result';
import { compareInstances } from './util';

export interface MergeParams {
  now: Ms;
  windowMs: Ms;
  lookbackDays: number;
}

interface Sticky {
  bulk: boolean;
  exposed: boolean;
}

function copyWithout(i: Instance, bulk: boolean, exposed: boolean): Instance {
  // `bk` is a chunk-only token: it must never reach a published block.
  return {
    issueId: i.issueId,
    at: i.at,
    from: i.from,
    to: i.to,
    closed: i.closed,
    bulk,
    exposed,
    signals: [...i.signals],
    questions: i.questions,
    reassignCount: i.reassignCount,
    score: i.score,
    present: i.present,
    detect: i.detect,
  };
}

/** Two rows with the same key can only be a duplicate delivery; keep the more informative one, deterministically. */
function preferred(a: Instance, b: Instance): Instance {
  if (a.closed !== b.closed) return a.closed ? a : b;
  if (a.score !== b.score) return a.score > b.score ? a : b;
  return a;
}

export function mergeInstances(
  previous: readonly Instance[],
  incoming: readonly Instance[],
  reprocessedIssueIds: ReadonlySet<string>,
  p: MergeParams,
): Instance[] {
  if (!Number.isFinite(p.now) || !(p.windowMs > 0) || !(p.lookbackDays > 0)) {
    throw new InvariantError(
      'mergeInstances: now/windowMs/lookbackDays must be finite and positive',
    );
  }
  const lookbackStart = p.now - p.lookbackDays * DAY_MS;

  // An issue that appears in `incoming` has, by definition, been re-processed (guards against stale duplicates).
  const refreshed = new Set<string>(reprocessedIssueIds);
  for (const i of incoming) refreshed.add(i.issueId);

  const sticky = new Map<string, Sticky>();
  const byKey = new Map<string, { inst: Instance; bulk: boolean; exposed: boolean }>();

  const put = (inst: Instance, bulk: boolean, exposed: boolean): void => {
    const key = instanceKey(inst);
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, { inst, bulk, exposed });
      return;
    }
    existing.inst = preferred(existing.inst, inst);
    existing.bulk = existing.bulk || bulk;
    existing.exposed = existing.exposed || exposed;
  };

  for (const prev of previous) {
    if (refreshed.has(prev.issueId)) {
      const key = instanceKey(prev);
      const s = sticky.get(key);
      sticky.set(key, {
        bulk: (s?.bulk ?? false) || prev.bulk,
        exposed: (s?.exposed ?? false) || prev.exposed,
      });
    } else {
      put(prev, prev.bulk, prev.exposed);
    }
  }
  for (const inc of incoming) {
    const s = sticky.get(instanceKey(inc));
    put(inc, inc.bulk || (s?.bulk ?? false), inc.exposed || (s?.exposed ?? false));
  }

  const merged = [...byKey.values()]
    .filter(({ inst }) => Number.isFinite(inst.at) && inst.at >= lookbackStart)
    .map(({ inst, bulk, exposed }) => copyWithout(inst, bulk, exposed))
    .sort(compareInstances);

  closeMature(merged, p.now, p.windowMs);
  return merged;
}

/**
 * Closes pending instances whose observation window has elapsed: `closed ||= now ≥ min(at + W, nextForwardAt)`
 * (plan/04 §6), where `nextForwardAt` is the next strictly later handoff of the same issue. `merged` is sorted by
 * (issueId, at, …), so each issue is a contiguous run and the next later handoff is found in one backward pass.
 */
function closeMature(merged: Instance[], now: Ms, windowMs: Ms): void {
  let nextAt = Number.POSITIVE_INFINITY;
  for (let idx = merged.length - 1; idx >= 0; idx--) {
    const cur = merged[idx];
    if (cur === undefined) continue;
    const following = merged[idx + 1];
    if (following?.issueId !== cur.issueId) {
      nextAt = Number.POSITIVE_INFINITY;
    } else if (following.at > cur.at) {
      nextAt = following.at;
    }
    if (!cur.closed && now >= Math.min(cur.at + windowMs, nextAt)) cur.closed = true;
  }
}
