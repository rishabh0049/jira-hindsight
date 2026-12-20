/**
 * Normal-distribution helpers and the one-sided two-proportion z-test (plan/04 §8).
 *
 * `erfc` is implemented to ~1e-15 (power series for |x| < 2.5, Lentz continued fraction beyond) — far tighter
 * than the 1.5e-7 the plan requires (Abramowitz–Stegun 7.1.26 would only guarantee that much).
 */

const SQRT_PI = Math.sqrt(Math.PI);

/** erf via Maclaurin series; accurate for |x| ≤ ~3. */
function erfSeries(x: number): number {
  const x2 = x * x;
  let term = x;
  let sum = x;
  for (let n = 1; n < 100; n++) {
    term *= -x2 / n;
    const add = term / (2 * n + 1);
    sum += add;
    if (Math.abs(add) < 1e-17 * Math.abs(sum)) break;
  }
  return (2 / SQRT_PI) * sum;
}

/** erfc for x ≥ 0 via the continued fraction  erfc(x) = e^{−x²}/√π · 1/(x + ½/(x + 1/(x + 3⁄2/(x + …)))). */
function erfcContinuedFraction(x: number): number {
  const tiny = 1e-300;
  // Evaluate K = x + (1/2)/(x + 1/(x + (3/2)/(x + ...))) with the modified Lentz algorithm.
  let f = x;
  let c = x;
  let d = 0;
  for (let i = 1; i < 500; i++) {
    const a = i / 2;
    d = x + a * d;
    d = d === 0 ? tiny : d;
    c = x + a / c;
    c = c === 0 ? tiny : c;
    d = 1 / d;
    const delta = c * d;
    f *= delta;
    if (Math.abs(delta - 1) < 1e-16) break;
  }
  return Math.exp(-x * x) / (SQRT_PI * f);
}

export function erfc(x: number): number {
  if (Number.isNaN(x)) return Number.NaN;
  if (x < 0) return 2 - erfc(-x);
  if (x === 0) return 1;
  if (x < 2.5) return 1 - erfSeries(x);
  if (x > 27) return 0; // underflow region
  return erfcContinuedFraction(x);
}

/** Standard normal CDF Φ(z). */
export function normalCdf(z: number): number {
  return 0.5 * erfc(-z / Math.SQRT2);
}

/** Upper tail 1 − Φ(z), computed directly (no catastrophic cancellation for large z). */
export function normalUpperTail(z: number): number {
  return 0.5 * erfc(z / Math.SQRT2);
}

export interface TwoProportionTest {
  z: number;
  /** One-sided p-value for H1: rate(M) > rate(P). */
  p: number;
}

/**
 * One-sided two-proportion z-test with pooled variance.
 * H1: the *missing* group (M) loses context more often than the *present* group (P).
 * Degenerate variance (se = 0, e.g. all-zero or all-one outcomes) ⇒ z = 0, p = 1 (no evidence).
 */
export function twoProportionZ(kP: number, nP: number, kM: number, nM: number): TwoProportionTest {
  if (nP <= 0 || nM <= 0) return { z: 0, p: 1 };
  const rateP = kP / nP;
  const rateM = kM / nM;
  const pooled = (kP + kM) / (nP + nM);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / nP + 1 / nM));
  if (se === 0) return { z: 0, p: 1 };
  const z = (rateM - rateP) / se;
  return { z, p: normalUpperTail(z) };
}
