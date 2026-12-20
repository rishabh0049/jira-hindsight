/**
 * Loss score (plan/04 §7), an integer 0..100.
 *
 *   w_bounce   = .35  \  only one of the two applies (reopen wins upstream; here: either ⇒ .35 once)
 *   w_reopen   = .35  /
 *   w_clarify  = q ≥ 1 ? min(.25, .15 + .05·(q − 1)) : 0
 *   w_scope    = .15
 *   w_reassign = n ≥ 2 ? .15 : n = 1 ? .10 : 0
 *   w_blocked  = .10
 *   score      = round(100 · min(1, Σ w))
 *
 * Computed in integer percentage points (weights come from SIGNAL_WEIGHTS, converted once with `Math.round`), so no
 * float summation error can move a score across a boundary (e.g. 0.15 + 0.15 + 0.1 ≠ 0.4 in IEEE-754).
 *
 * The `signals` array decides WHICH weights apply; `questions` / `reassignCount` only size the graded ones
 * (clarify, reassign) and are floored at 1 when their signal is present, so a present signal can never score 0.
 * Monotone: adding a signal, a question or a reassignment never lowers the score.
 */
import { CONSTANTS, SIGNAL_WEIGHTS } from '../constants';
import type { Signal } from '../types';

const pct = (w: number): number => Math.round(w * 100);

const BOUNCE_OR_REOPEN = pct(SIGNAL_WEIGHTS.bounce); // == pct(SIGNAL_WEIGHTS.reopen)
const CLARIFY_BASE = pct(SIGNAL_WEIGHTS.clarifyBase);
const CLARIFY_STEP = pct(SIGNAL_WEIGHTS.clarifyPerExtraQuestion);
const CLARIFY_CAP = pct(SIGNAL_WEIGHTS.clarifyCap);
const SCOPE = pct(SIGNAL_WEIGHTS.scope);
const REASSIGN_ONE = pct(SIGNAL_WEIGHTS.reassignOne);
const REASSIGN_MANY = pct(SIGNAL_WEIGHTS.reassignMany);
const BLOCKED = pct(SIGNAL_WEIGHTS.blocked);

function clampInt(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, Math.floor(v)));
}

export interface ScoreInput {
  readonly signals: readonly Signal[];
  readonly questions: number;
  readonly reassignCount: number;
}

export function scoreInstance(s: ScoreInput): number {
  const has = (sig: Signal): boolean => s.signals.includes(sig);
  let points = 0;
  if (has('bounce') || has('reopen')) points += BOUNCE_OR_REOPEN;
  if (has('clarify')) {
    const q = clampInt(s.questions, 1, CONSTANTS.MAX_QUESTIONS);
    points += Math.min(CLARIFY_CAP, CLARIFY_BASE + CLARIFY_STEP * (q - 1));
  }
  if (has('scope')) points += SCOPE;
  if (has('reassign')) {
    points +=
      clampInt(s.reassignCount, 1, Number.MAX_SAFE_INTEGER) >= 2 ? REASSIGN_MANY : REASSIGN_ONE;
  }
  if (has('blocked')) points += BLOCKED;
  return Math.min(100, points);
}
