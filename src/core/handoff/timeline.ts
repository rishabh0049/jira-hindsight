/**
 * Per-issue, time-ordered view of a `NormIssue` shared by detection and signal extraction.
 *
 * Responsibilities
 *  - Order every event stream by `(at, hid)` (stable: original index is the final tie-break, EC-06).
 *  - Resolve every status id to a stage ONCE (`stageOf` may be a map lookup, but this keeps the hot loops cheap).
 *  - Answer `stageAt(T)` and window slicing with binary search so a whole issue is O(h log e).
 *
 * Pure: no clock, no randomness, never mutates its input.
 */
import { STAGE_ORDER } from '../constants';
import type { ActorTok, Ms, NormIssue, RealStageId, StageId, StageResolver } from '../types';
import type { AssigneeEvent, CommentSig, FlagEvent, ScopeEvent } from '../types';

/** Rank used to order edges deterministically; `agent` sorts after every real stage. */
export const AGENT_RANK = 1000;

export function stageRank(stage: StageId): number {
  return stage === 'agent' ? AGENT_RANK : STAGE_ORDER[stage];
}

/** A status transition with both ends already mapped to stages (`null` ⇒ cannot be classified). */
export interface StageMove {
  readonly at: Ms;
  readonly hid: number;
  readonly actor: ActorTok;
  readonly from: RealStageId | null;
  readonly to: RealStageId | null;
  readonly resolutionAfter: string | null;
}

export interface Timeline {
  readonly moves: readonly StageMove[];
  readonly assignees: readonly AssigneeEvent[];
  readonly scopes: readonly ScopeEvent[];
  readonly flags: readonly FlagEvent[];
  readonly comments: readonly CommentSig[];
  /** Stage of `initialStatusId` (the stage the issue was created in); `null` if unclassifiable. */
  readonly initialStage: RealStageId | null;
}

interface Timed {
  readonly at: Ms;
}
interface Ordered extends Timed {
  readonly hid: number;
}

const byAtHid = (a: Ordered, b: Ordered): number => a.at - b.at || a.hid - b.hid;
const byAt = (a: Timed, b: Timed): number => a.at - b.at;

/** Returns `arr` itself when already ordered (the normaliser normally guarantees it), else a sorted copy. */
function ordered<T>(arr: readonly T[], cmp: (a: T, b: T) => number): readonly T[] {
  let prev: T | undefined;
  for (const cur of arr) {
    if (prev !== undefined && cmp(prev, cur) > 0) return [...arr].sort(cmp);
    prev = cur;
  }
  return arr;
}

export function buildTimeline(issue: NormIssue, stageOf: StageResolver): Timeline {
  const moves: StageMove[] = issue.statusEvents.map((e) => ({
    at: e.at,
    hid: e.hid,
    actor: e.actor,
    from: stageOf(e.fromId),
    to: stageOf(e.toId),
    resolutionAfter: e.resolutionAfter ?? null,
  }));
  moves.sort(byAtHid); // V8's TimSort is O(n) on already ordered input and stable otherwise.
  return {
    moves,
    assignees: ordered(issue.assigneeEvents, byAtHid),
    scopes: ordered(issue.scopeEvents, byAtHid),
    flags: ordered(issue.flagEvents, byAtHid),
    comments: ordered(issue.comments, byAt),
    initialStage: stageOf(issue.initialStatusId),
  };
}

/** Index of the first element with `at > t` (arrays must be ordered by `at`). */
export function upperBound(arr: readonly Timed[], t: Ms): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const item = arr[mid];
    if (item !== undefined && item.at <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Index of the first element with `at ≥ t` (arrays must be ordered by `at`). */
export function lowerBound(arr: readonly Timed[], t: Ms): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const item = arr[mid];
    if (item !== undefined && item.at < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Elements with `after < at ≤ until` (strictly after the handoff; the window end is inclusive).
 * With `untilInclusive = false` the end is exclusive: `after < at < until`.
 */
export function slice<T extends Timed>(
  arr: readonly T[],
  after: Ms,
  until: Ms,
  untilInclusive = true,
): readonly T[] {
  const lo = upperBound(arr, after);
  const hi = untilInclusive ? upperBound(arr, until) : lowerBound(arr, until);
  return lo >= hi ? [] : arr.slice(lo, hi);
}

/**
 * Stage the issue was in at time `t`: the target of the last status event with `at ≤ t`, else the creation stage.
 * Moves are ordered by `(at, hid)`, so two events in the same millisecond resolve to the higher history id.
 * `null` when that status cannot be classified.
 */
export function stageAt(tl: Timeline, t: Ms): RealStageId | null {
  const idx = upperBound(tl.moves, t) - 1;
  const last = idx < 0 ? undefined : tl.moves[idx];
  return last === undefined ? tl.initialStage : last.to;
}
