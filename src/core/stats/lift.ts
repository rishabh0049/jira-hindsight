/**
 * Lift / effect-size helpers for the learned checklist (plan/04 §8).
 */

/** Continuity-corrected risk ratio of the *missing* group vs the *present* group: ((kM+.5)/(nM+1)) / ((kP+.5)/(nP+1)). */
export function riskRatio(kM: number, nM: number, kP: number, nP: number): number {
  return (kM + 0.5) / (nM + 1) / ((kP + 0.5) / (nP + 1));
}

/** Risk difference rate(M) − rate(P); 0 when either group is empty. */
export function riskDifference(kM: number, nM: number, kP: number, nP: number): number {
  if (nM <= 0 || nP <= 0) return 0;
  return kM / nM - kP / nP;
}
