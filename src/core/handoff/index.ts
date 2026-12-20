/**
 * Handoff pipeline: detect → windows/closing → signals → score → feature masks (plan/04 §5–§7).
 *
 * `computeInstances` is the single entry point used by the sync chunk processor. It is pure and deterministic
 * (no clock, no randomness; `ctx.now` is a parameter) and linear in the size of the issue: events are ordered once
 * and every window is a binary-searched slice, so windows never re-scan the whole history.
 */
import { InvariantError } from '../../shared/result';
import type { DetectContext, Instance, NormIssue } from '../types';
import { detectFromTimeline, excludedResolutionKeys } from './detect';
import { scoreInstance } from './score';
import { computeSignals } from './signals';
import { buildTimeline } from './timeline';
import { isClosed, nextAtLookup, windowEnd } from './window';

export { detectHandoffs } from './detect';
export type { RawHandoff } from './detect';
export { closePending, isClosed, nextAtLookup, nextHandoffAt, windowEnd } from './window';
export { scoreInstance } from './score';
export type { ScoreInput } from './score';
export { computeSignals, isScopeChange } from './signals';
export type { SignalOutcome } from './signals';
export { applyBulkTokens, countBulkTokens, mergeBulkCounts } from './bulk';

function assertContext(ctx: DetectContext): void {
  if (!Number.isFinite(ctx.windowMs) || ctx.windowMs <= 0) {
    throw new InvariantError(`computeInstances: windowMs must be a positive finite number`);
  }
  if (!Number.isFinite(ctx.now)) {
    throw new InvariantError(`computeInstances: now must be a finite timestamp`);
  }
}

/** All handoff instances of one issue, sorted by `(at, from, to)`. Unfinalised: `exposed = false`, `bulk = false`. */
export function computeInstances(issue: NormIssue, ctx: DetectContext): Instance[] {
  assertContext(ctx);
  const tl = buildTimeline(issue, ctx.stageOf);
  const handoffs = detectFromTimeline(tl, excludedResolutionKeys(ctx.excludedResolutions));
  const nextAt = nextAtLookup(handoffs);

  return handoffs.map((h) => {
    const next = nextAt(h.at);
    const end = windowEnd(h.at, next, ctx.windowMs);
    const outcome = computeSignals(tl, h, end, next);
    const { present, detect } = ctx.masksAt(issue, h.at);
    return {
      issueId: issue.id,
      at: h.at,
      from: h.from,
      to: h.to,
      closed: isClosed(ctx.now, end),
      bulk: false,
      exposed: false,
      signals: outcome.signals,
      questions: outcome.questions,
      reassignCount: outcome.reassignCount,
      score: scoreInstance(outcome),
      present,
      detect,
      bk: ctx.bulkToken(h.actor, h.at),
    };
  });
}
