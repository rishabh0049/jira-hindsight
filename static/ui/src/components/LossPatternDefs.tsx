import { LOSS_STEPS, lossPatternId } from '@ui/lib/lossRamp';
import styles from './LossPatternDefs.module.css';

/**
 * Render ONCE inside any `<svg>` that uses the loss ramp. Defines `<pattern id="hs-loss-pattern-N">` for
 * N = 1..5 (solid, dots, diagonal, cross, dense) so fills are distinguishable without colour (WCAG 1.4.1).
 * Use `fill="url(#hs-loss-pattern-3)"` or `lossPatternId(step)`.
 */
export function LossPatternDefs() {
  return (
    <defs>
      {LOSS_STEPS.map((step) => (
        <pattern
          key={step}
          id={lossPatternId(step)}
          width="8"
          height="8"
          patternUnits="userSpaceOnUse"
        >
          <rect width="8" height="8" className={styles[`bg${step}`]} />
          {step === 2 ? <circle cx="4" cy="4" r="1.5" className={styles.ink} /> : null}
          {step === 3 ? <path d="M-1 1l2-2M0 8l8-8M7 9l2-2" className={styles.stroke} /> : null}
          {step === 4 ? <path d="M0 0l8 8M8 0L0 8" className={styles.stroke} /> : null}
          {step === 5 ? <path d="M0 2h8M0 6h8M2 0v8M6 0v8" className={styles.stroke} /> : null}
        </pattern>
      ))}
    </defs>
  );
}
