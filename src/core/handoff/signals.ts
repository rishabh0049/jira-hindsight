/**
 * Loss-signal extraction for ONE handoff (plan/04 §6).
 *
 * Only events with `h.at < t ≤ windowEnd` are considered: strictly AFTER the handoff (events at `h.at` belong to the
 * handoff itself) and up to and including the window end.
 *
 *  bounce   a status event moving to a stage earlier than the handoff target (for `→agent`: earlier than the stage the
 *           issue was handed off from), that is not a reopen.
 *  reopen   target is `done` and a status event moves out of `done`. Mutually exclusive with bounce (reopen wins).
 *  clarify  Σ questions over comments by someone other than the handoff actor. Counted: `atlassian` authors; on
 *           `→agent` edges also agent authors. Never counted: `customer`/`app`/`unknown` authors (EC-19/20), the
 *           handoff actor (EC-21) and — on non-agent edges — configured agents (EC-20). Capped at MAX_QUESTIONS.
 *  scope    description/AC length change ≥ max(20, 10 % of the old length), or ANY summary change (EC-23).
 *  reassign number of assignee events in the window (EC-24: null→x, x→null, deactivated users all count). When the
 *           window was cut by the NEXT handoff, an assignee event at exactly that instant is the next handoff's own
 *           assignment ("move to Review and assign the reviewer", or the `→agent` assignment itself), not a
 *           reassignment of this one — the mirror of "events at `h.at` belong to the handoff itself".
 *  blocked  a flag event with `set = true`.
 */
import { CONSTANTS, SIGNALS, STAGE_ORDER } from '../constants';
import type { Ms, Signal } from '../types';
import type { RawHandoff } from './detect';
import { slice } from './timeline';
import type { StageMove, Timeline } from './timeline';

export interface SignalOutcome {
  /** Present signals in canonical `SIGNALS` order. */
  signals: Signal[];
  /** Σ questions, 0..MAX_QUESTIONS. */
  questions: number;
  /** Assignee events inside the window. */
  reassignCount: number;
}

const SCOPE_MIN_DELTA = 20;

function nonNegativeInt(v: number): number {
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

/** A status event that leaves `done` for an open stage. */
function isReopen(m: StageMove): boolean {
  return m.from === 'done' && m.to !== null && m.to !== 'done';
}

/** |Δlen| ≥ max(20, 0.1·fromLen), evaluated in integers (×10) so no float rounding can flip the boundary. */
export function isScopeChange(fromLen: number, toLen: number): boolean {
  return Math.abs(toLen - fromLen) * 10 >= Math.max(SCOPE_MIN_DELTA * 10, fromLen);
}

/**
 * @param end     window end = min(h.at + W, nextAt)
 * @param nextAt  `at` of the next handoff of the issue (strictly greater), `Infinity` if none
 */
export function computeSignals(
  tl: Timeline,
  h: RawHandoff,
  end: Ms,
  nextAt: Ms = Infinity,
): SignalOutcome {
  const toAgent = h.to === 'agent';
  // For `→agent`, h.from IS stageAt(h.at) by construction (see detect.ts).
  const bounceBelow = h.to === 'agent' ? STAGE_ORDER[h.from] : STAGE_ORDER[h.to];

  let sawBounce = false;
  let sawReopen = false;
  for (const m of slice(tl.moves, h.at, end)) {
    if (isReopen(m)) {
      sawReopen = true;
    } else if (m.to !== null && STAGE_ORDER[m.to] < bounceBelow) {
      sawBounce = true;
    }
  }
  const reopen = h.to === 'done' && sawReopen;
  const bounce = !reopen && sawBounce;

  let rawQuestions = 0;
  for (const c of slice(tl.comments, h.at, end)) {
    if (c.author === h.actor) continue;
    const counts = toAgent
      ? c.authorType === 'atlassian' || c.isAgentAuthor
      : c.authorType === 'atlassian' && !c.isAgentAuthor;
    if (counts) rawQuestions += nonNegativeInt(c.questions);
  }
  const questions = Math.min(CONSTANTS.MAX_QUESTIONS, rawQuestions);

  let scope = false;
  for (const s of slice(tl.scopes, h.at, end)) {
    if (s.kind === 'summary' || isScopeChange(s.fromLen, s.toLen)) {
      scope = true;
      break;
    }
  }

  const cutByNext = end === nextAt;
  const reassignCount = slice(tl.assignees, h.at, end, !cutByNext).length;

  let blocked = false;
  for (const f of slice(tl.flags, h.at, end)) {
    if (f.set) {
      blocked = true;
      break;
    }
  }

  const active: Readonly<Record<Signal, boolean>> = {
    bounce,
    reopen,
    clarify: questions >= 1,
    scope,
    reassign: reassignCount >= 1,
    blocked,
  };
  return {
    signals: SIGNALS.filter((s) => active[s]),
    questions,
    reassignCount,
  };
}
