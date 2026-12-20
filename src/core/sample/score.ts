/**
 * INTERNAL copy of the plan/04 §7 scoring formula, used only to label generated sample instances.
 * (The production scorer lives in core/handoff; the sample module deliberately does not import it — a test table
 * pins this copy to the plan's golden cases.)
 *
 *   score = round(100 · min(1, Σ w)), bounce/reopen mutually exclusive (reopen wins).
 */
import { SIGNAL_WEIGHTS } from '../constants';
import type { Signal } from '../types';

export interface ScoreFacts {
  signals: readonly Signal[];
  /** Σ clarification questions, capped at 5 by the caller. */
  questions: number;
  reassignCount: number;
}

export function sampleScore(f: ScoreFacts): number {
  const has = (s: Signal): boolean => f.signals.includes(s);
  let w = 0;
  if (has('reopen')) w += SIGNAL_WEIGHTS.reopen;
  else if (has('bounce')) w += SIGNAL_WEIGHTS.bounce;
  if (has('clarify') && f.questions >= 1) {
    w += Math.min(
      SIGNAL_WEIGHTS.clarifyCap,
      SIGNAL_WEIGHTS.clarifyBase + SIGNAL_WEIGHTS.clarifyPerExtraQuestion * (f.questions - 1),
    );
  }
  if (has('scope')) w += SIGNAL_WEIGHTS.scope;
  if (has('reassign')) {
    if (f.reassignCount >= 2) w += SIGNAL_WEIGHTS.reassignMany;
    else if (f.reassignCount === 1) w += SIGNAL_WEIGHTS.reassignOne;
  }
  if (has('blocked')) w += SIGNAL_WEIGHTS.blocked;
  return Math.round(100 * Math.min(1, w));
}
