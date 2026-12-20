/**
 * Wilson score interval for a binomial proportion (plan/04 §8). Default z = 1.96 (95%).
 *
 *   p̂ = k/n;  d = 1 + z²/n;  c = (p̂ + z²/2n)/d;  h = z·√(p̂(1−p̂)/n + z²/4n²)/d;  CI = [c−h, c+h]
 *
 * Returns null when n = 0 (no information). Bounds are clamped to [0,1] to absorb float error.
 */
import { InvariantError } from '../../shared/result';

export const Z_95 = 1.959963984540054;

export function wilson(k: number, n: number, z: number = Z_95): [number, number] | null {
  if (!Number.isFinite(k) || !Number.isFinite(n) || n < 0 || k < 0 || k > n) {
    throw new InvariantError(`wilson: invalid counts k=${k} n=${n}`);
  }
  if (n === 0) return null;
  const p = k / n;
  const z2 = z * z;
  const d = 1 + z2 / n;
  const c = (p + z2 / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d;
  // Endpoints are exact in the degenerate cases (avoids 0.9999999999999999 float noise at k = n).
  const lo = k === 0 ? 0 : Math.max(0, c - h);
  const hi = k === n ? 1 : Math.min(1, c + h);
  return [lo, hi];
}

/**
 * Newcombe hybrid-score interval for the difference of two independent proportions p1 − p2 (method 10).
 * Used for the Guard "proof" risk difference. Returns null if either arm is empty.
 */
export function newcombeDiff(
  k1: number,
  n1: number,
  k2: number,
  n2: number,
  z: number = Z_95,
): [number, number] | null {
  const w1 = wilson(k1, n1, z);
  const w2 = wilson(k2, n2, z);
  if (!w1 || !w2) return null;
  const p1 = k1 / n1;
  const p2 = k2 / n2;
  const d = p1 - p2;
  const lower = d - Math.sqrt((p1 - w1[0]) ** 2 + (w2[1] - p2) ** 2);
  const upper = d + Math.sqrt((w1[1] - p1) ** 2 + (p2 - w2[0]) ** 2);
  return [Math.max(-1, lower), Math.min(1, upper)];
}
