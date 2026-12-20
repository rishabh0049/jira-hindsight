/**
 * Benjamini–Hochberg step-up FDR control (plan/04 §8).
 * Sort p ascending; find the largest i with p(i) ≤ q·i/m; reject hypotheses with rank ≤ i.
 * Returns flags aligned with the INPUT order. Ties are broken by input index (stable, deterministic).
 */
import { InvariantError } from '../../shared/result';

export function benjaminiHochberg(pvals: readonly number[], q: number): boolean[] {
  if (!(q > 0 && q < 1))
    throw new InvariantError(`benjaminiHochberg: q must be in (0,1), got ${q}`);
  const m = pvals.length;
  const out = new Array<boolean>(m).fill(false);
  if (m === 0) return out;
  const order = pvals
    .map((p, index) => ({ p, index }))
    .sort((a, b) => a.p - b.p || a.index - b.index);
  let cutoff = -1;
  for (let i = 0; i < m; i++) {
    const entry = order[i];
    if (entry === undefined) continue;
    if (entry.p <= (q * (i + 1)) / m) cutoff = i;
  }
  for (let i = 0; i <= cutoff; i++) {
    const entry = order[i];
    if (entry !== undefined) out[entry.index] = true;
  }
  return out;
}
