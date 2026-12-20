/**
 * The 5-step loss ramp (tokens.css `--hs-loss-N*`). Colour is never the only channel: every step also has
 * a stroke pattern id (see `LossPatternDefs`) and callers must print the numeric rate.
 */
export type LossStep = 1 | 2 | 3 | 4 | 5;
export const LOSS_STEPS: readonly LossStep[] = [1, 2, 3, 4, 5];

/** Upper-exclusive rate boundaries for steps 1..4; step 5 is everything above. */
export const LOSS_BOUNDARIES: readonly [number, number, number, number] = [0.1, 0.2, 0.35, 0.5];

export const LOSS_PATTERNS = ['solid', 'dots', 'diagonal', 'cross', 'dense'] as const;
export type LossPattern = (typeof LOSS_PATTERNS)[number];

export function lossStep(rate: number): LossStep {
  if (!Number.isFinite(rate)) return 1;
  if (rate < LOSS_BOUNDARIES[0]) return 1;
  if (rate < LOSS_BOUNDARIES[1]) return 2;
  if (rate < LOSS_BOUNDARIES[2]) return 3;
  if (rate < LOSS_BOUNDARIES[3]) return 4;
  return 5;
}

/** CSS `var()` references. `mark` = fills/strokes, `text` = text on surface, `bg` = tint behind `text`. */
export function lossVar(step: LossStep, part: 'mark' | 'text' | 'bg' = 'mark'): string {
  return part === 'mark' ? `var(--hs-loss-${step})` : `var(--hs-loss-${step}-${part})`;
}

export function lossPattern(step: LossStep): LossPattern {
  return LOSS_PATTERNS[step - 1] ?? 'solid';
}

export function lossPatternId(step: LossStep): string {
  return `hs-loss-pattern-${step}`;
}
