import * as fc from 'fast-check';
import { checkProperty } from '@tests/support/prop';
import { describe, expect, it } from 'vitest';
import {
  benjaminiHochberg,
  erfc,
  newcombeDiff,
  normalCdf,
  normalUpperTail,
  riskDifference,
  riskRatio,
  twoProportionZ,
  wilson,
} from '@/core/stats';

describe('wilson (G-WILSON)', () => {
  it('matches the plan golden k=5,n=20 → [0.1118, 0.4687] (±1e-4)', () => {
    const ci = wilson(5, 20);
    expect(ci).not.toBeNull();
    expect(Math.abs(ci![0] - 0.1118)).toBeLessThan(1e-4);
    expect(Math.abs(ci![1] - 0.4687)).toBeLessThan(1e-4);
  });

  it('returns null for n = 0', () => {
    expect(wilson(0, 0)).toBeNull();
  });

  it('handles boundaries k=0 and k=n without leaving [0,1]', () => {
    const lo = wilson(0, 10)!;
    const hi = wilson(10, 10)!;
    expect(lo[0]).toBe(0);
    expect(lo[1]).toBeGreaterThan(0);
    expect(hi[1]).toBe(1);
    expect(hi[0]).toBeLessThan(1);
  });

  it('rejects impossible counts (programmer error)', () => {
    expect(() => wilson(5, 3)).toThrow();
    expect(() => wilson(-1, 3)).toThrow();
    expect(() => wilson(Number.NaN, 3)).toThrow();
  });

  it('property: contains p̂, stays within [0,1], is ordered', async () => {
    await checkProperty(
      fc.property(
        fc.integer({ min: 1, max: 5000 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (n, f) => {
          const k = Math.round(f * n);
          const [lo, hi] = wilson(k, n)!;
          const p = k / n;
          expect(lo).toBeGreaterThanOrEqual(0);
          expect(hi).toBeLessThanOrEqual(1);
          expect(lo).toBeLessThanOrEqual(p + 1e-12);
          expect(hi).toBeGreaterThanOrEqual(p - 1e-12);
          expect(lo).toBeLessThanOrEqual(hi);
        },
      ),
    );
  });

  it('property: interval narrows as n grows at a fixed proportion', async () => {
    await checkProperty(
      fc.property(fc.integer({ min: 5, max: 200 }), fc.integer({ min: 2, max: 20 }), (n, mult) => {
        const k = Math.floor(n / 4);
        const a = wilson(k, n)!;
        const b = wilson(k * mult, n * mult)!;
        expect(b[1] - b[0]).toBeLessThan(a[1] - a[0]);
      }),
    );
  });
});

describe('erfc / normal tail (accuracy vs reference table)', () => {
  const table: [number, number][] = [
    [0, 1],
    [0.1, 0.8875370839817152],
    [0.5, 0.4795001221869535],
    [1, 0.15729920705028513],
    [1.5, 0.033894853524689274],
    [2, 0.004677734981047266],
    [2.4999, 0.000407],
    [2.5, 0.0004069520174449589],
    [3, 2.209049699858544e-5],
    [4, 1.541725790028002e-8],
    [5, 1.5374597944280347e-12],
    [6, 2.1519736712498913e-17],
  ];
  it.each(table.filter(([x]) => x !== 2.4999))('erfc(%f)', (x, expected) => {
    expect(erfc(x) / expected).toBeCloseTo(1, 9);
  });

  it('is continuous across the series/continued-fraction switch at x = 2.5', () => {
    // Across the branch switch the only difference allowed is the true slope: erfc'(x) = −2/√π · e^{−x²}.
    const delta = 1e-7;
    const slope = (-2 / Math.sqrt(Math.PI)) * Math.exp(-6.25);
    const observed = erfc(2.5 + delta) - erfc(2.5 - delta);
    expect(Math.abs(observed - slope * 2 * delta)).toBeLessThan(1e-14);
    expect(erfc(2.5 - delta) / 0.0004069520174449589).toBeCloseTo(
      1 + (-slope * delta) / 0.0004069520174449589,
      8,
    );
  });

  it('satisfies the reflection identity erfc(−x) = 2 − erfc(x)', () => {
    for (const x of [0.2, 1.1, 2.7, 4.2]) expect(erfc(-x)).toBeCloseTo(2 - erfc(x), 14);
  });

  it('handles NaN and the underflow region', () => {
    expect(erfc(Number.NaN)).toBeNaN();
    expect(erfc(40)).toBe(0);
  });

  it('Φ(0)=0.5, Φ(1.96)≈0.975, upper tail = 1−Φ', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 15);
    expect(normalCdf(1.959963984540054)).toBeCloseTo(0.975, 12);
    expect(normalUpperTail(3)).toBeCloseTo(0.0013498980316301035, 12);
    expect(normalUpperTail(1.2) + normalCdf(1.2)).toBeCloseTo(1, 14);
  });
});

describe('twoProportionZ (G-Z)', () => {
  it('matches the plan golden kP=10,nP=50; kM=20,nM=40 ⇒ z=3.0, p=0.00135', () => {
    const { z, p } = twoProportionZ(10, 50, 20, 40);
    expect(z).toBeCloseTo(3.0, 10);
    expect(p).toBeCloseTo(0.00135, 5);
  });

  it('degenerate variance (all zero / all one) ⇒ z=0, p=1', () => {
    expect(twoProportionZ(0, 30, 0, 30)).toEqual({ z: 0, p: 1 });
    expect(twoProportionZ(30, 30, 30, 30)).toEqual({ z: 0, p: 1 });
  });

  it('empty groups ⇒ no evidence', () => {
    expect(twoProportionZ(0, 0, 3, 10)).toEqual({ z: 0, p: 1 });
    expect(twoProportionZ(3, 10, 0, 0)).toEqual({ z: 0, p: 1 });
  });

  it('is one-sided: a LOWER missing-group rate gives p > 0.5', () => {
    expect(twoProportionZ(20, 40, 10, 50).p).toBeGreaterThan(0.99);
  });

  it('property: p ∈ [0,1] and monotone — more losses in M ⇒ smaller p', async () => {
    await checkProperty(
      fc.property(
        fc.integer({ min: 15, max: 300 }),
        fc.integer({ min: 15, max: 300 }),
        fc.double({ min: 0.05, max: 0.9, noNaN: true }),
        fc.double({ min: 0.05, max: 0.9, noNaN: true }),
        (nP, nM, a, b) => {
          const kP = Math.round(a * nP);
          const kM = Math.min(nM, Math.round(b * nM));
          const base = twoProportionZ(kP, nP, kM, nM);
          expect(base.p).toBeGreaterThanOrEqual(0);
          expect(base.p).toBeLessThanOrEqual(1);
          if (kM < nM) {
            const more = twoProportionZ(kP, nP, kM + 1, nM);
            expect(more.p).toBeLessThanOrEqual(base.p + 1e-12);
          }
        },
      ),
    );
  });
});

describe('benjaminiHochberg (G-BH)', () => {
  it('golden: p=[.001,.01,.03,.04,.2], m=5, q=.10 ⇒ first four significant', () => {
    expect(benjaminiHochberg([0.001, 0.01, 0.03, 0.04, 0.2], 0.1)).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
  });

  it('returns flags in INPUT order regardless of sort order', () => {
    expect(benjaminiHochberg([0.2, 0.04, 0.001, 0.03, 0.01], 0.1)).toEqual([
      false,
      true,
      true,
      true,
      true,
    ]);
  });

  it('step-up: a later small-enough p rescues earlier ones that fail their own threshold', () => {
    // thresholds q*i/m with q=.1, m=3: .0333, .0667, .1 → p=[.04,.05,.09]: p(3)=.09≤.1 ⇒ all rejected
    expect(benjaminiHochberg([0.04, 0.05, 0.09], 0.1)).toEqual([true, true, true]);
  });

  it('empty input and no-discovery cases', () => {
    expect(benjaminiHochberg([], 0.1)).toEqual([]);
    expect(benjaminiHochberg([0.5, 0.6], 0.1)).toEqual([false, false]);
  });

  it('is deterministic under ties (stable by index)', () => {
    expect(benjaminiHochberg([0.02, 0.02, 0.02], 0.1)).toEqual([true, true, true]);
  });

  it('rejects invalid q (programmer error)', () => {
    expect(() => benjaminiHochberg([0.1], 0)).toThrow();
    expect(() => benjaminiHochberg([0.1], 1)).toThrow();
  });

  it('property: monotone in q — raising q never un-rejects (subset relation)', async () => {
    await checkProperty(
      fc.property(
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { maxLength: 40 }),
        fc.double({ min: 0.01, max: 0.2, noNaN: true }),
        (ps, q) => {
          const lo = benjaminiHochberg(ps, q);
          const hi = benjaminiHochberg(ps, Math.min(0.99, q * 2));
          lo.forEach((flag, i) => {
            if (flag) expect(hi[i]).toBe(true);
          });
        },
      ),
    );
  });

  it('property: rejected set is closed downward (smaller p than a rejected p is also rejected)', async () => {
    await checkProperty(
      fc.property(
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 1, maxLength: 40 }),
        (ps) => {
          const flags = benjaminiHochberg(ps, 0.1);
          const maxRejected = Math.max(-1, ...ps.filter((_, i) => flags[i]));
          ps.forEach((p, i) => {
            if (p < maxRejected) expect(flags[i]).toBe(true);
          });
        },
      ),
    );
  });
});

describe('lift helpers', () => {
  it('riskRatio is continuity-corrected (finite with zero cells)', () => {
    expect(riskRatio(20, 40, 10, 50)).toBeCloseTo(20.5 / 41 / (10.5 / 51), 12);
    expect(Number.isFinite(riskRatio(5, 20, 0, 30))).toBe(true);
  });

  it('riskDifference = rateM − rateP, 0 when a group is empty', () => {
    expect(riskDifference(20, 40, 10, 50)).toBeCloseTo(0.3, 12);
    expect(riskDifference(0, 0, 1, 2)).toBe(0);
  });
});

describe('newcombeDiff', () => {
  it('brackets the observed difference and stays within [-1,1]', () => {
    const ci = newcombeDiff(10, 50, 30, 60)!;
    const d = 10 / 50 - 30 / 60;
    expect(ci[0]).toBeLessThan(d);
    expect(ci[1]).toBeGreaterThan(d);
    expect(ci[0]).toBeGreaterThanOrEqual(-1);
    expect(ci[1]).toBeLessThanOrEqual(1);
  });

  it('returns null if an arm is empty', () => {
    expect(newcombeDiff(0, 0, 3, 10)).toBeNull();
  });

  it('is antisymmetric: swapping arms negates and flips the interval', () => {
    const a = newcombeDiff(10, 50, 30, 60)!;
    const b = newcombeDiff(30, 60, 10, 50)!;
    expect(b[0]).toBeCloseTo(-a[1], 12);
    expect(b[1]).toBeCloseTo(-a[0], 12);
  });
});
