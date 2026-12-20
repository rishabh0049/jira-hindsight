import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkProperty } from '@tests/support/prop';
import { DAY_MS, FEATURE_BIT, HOUR_MS, WEEK_MS } from '@/core/constants';
import { generateSample, SAMPLE_WEEKS } from '@/core/sample';
import {
  allocate,
  businessTime,
  exposureProbability,
  MAX_SAMPLE_HANDOFFS,
  pickRecipe,
  quantizeNow,
  sanitizeHandoffs,
  SAMPLE_HANDOFFS,
} from '@/core/sample/generator';
import type { Recipe } from '@/core/sample/generator';
import { NOW } from '@tests/support/instanceBuilders';

const SHARES = [0.3, 0.12, 0.28, 0.08, 0.22];

describe('allocate — largest-remainder apportionment', () => {
  it('sums to the total, never strays more than 1 from the exact quota, and gives the extra units to the largest remainders', async () => {
    await checkProperty(
      fc.property(fc.integer({ min: 0, max: 5000 }), (total) => {
        const out = allocate(total, SHARES);
        expect(out.reduce((a, b) => a + b, 0)).toBe(total);
        const quotas = SHARES.map((s) => s * total);
        out.forEach((v, i) => {
          const q = quotas[i] ?? 0;
          expect(v).toBeGreaterThanOrEqual(Math.floor(q + 1e-9) - 1);
          expect(v).toBeLessThanOrEqual(Math.ceil(q - 1e-9) + 1);
          expect(Math.abs(v - q)).toBeLessThan(1 + 1e-9);
        });
        // an edge that got the extra unit has a remainder at least as large as one that did not
        const rem = quotas.map((q) => q - Math.floor(q + 1e-9));
        out.forEach((v, i) => {
          out.forEach((w, j) => {
            if (
              v > Math.floor((quotas[i] ?? 0) + 1e-9) &&
              w === Math.floor((quotas[j] ?? 0) + 1e-9)
            ) {
              expect(rem[i] ?? 0).toBeGreaterThanOrEqual((rem[j] ?? 0) - 1e-9);
            }
          });
        });
      }),
      { numRuns: 300 },
    );
  });

  it('known apportionments (ties go to the lowest index)', () => {
    expect(allocate(7, SHARES)).toEqual([2, 1, 2, 1, 1]);
    expect(allocate(0, SHARES)).toEqual([0, 0, 0, 0, 0]);
    expect(allocate(1200, SHARES)).toEqual([360, 144, 336, 96, 264]);
    expect(allocate(3, [0.5, 0.5])).toEqual([2, 1]); // 1.5 / 1.5 tie ⇒ index 0 gets the extra unit
    expect(allocate(1, [0.25, 0.25, 0.25, 0.25])).toEqual([1, 0, 0, 0]);
    expect(allocate(2, [0.25, 0.25, 0.25, 0.25])).toEqual([1, 1, 0, 0]);
  });
});

describe('exposureProbability — ramp from week 7', () => {
  it('0 before week 7, then 15 % / 30 % / 45 % / 60 %, capped at 60 %', () => {
    for (let w = 0; w < 6; w += 1) expect(exposureProbability(w)).toBe(0);
    expect(exposureProbability(6)).toBeCloseTo(0.15, 12);
    expect(exposureProbability(7)).toBeCloseTo(0.3, 12);
    expect(exposureProbability(8)).toBeCloseTo(0.45, 12);
    expect(exposureProbability(9)).toBeCloseTo(0.6, 12);
    for (let w = 10; w <= 30; w += 1) expect(exposureProbability(w)).toBe(0.6);
  });
});

describe('pickRecipe — weighted selection by cumulative weight', () => {
  const r = (weight: number): Recipe => ({ weight, signals: [], questions: 0, reassign: 0 });
  const [a, b, c] = [r(1), r(2), r(3)];

  it('u in [0,1) lands in the recipe whose cumulative band contains it (band boundaries belong to the NEXT recipe)', () => {
    const recipes = [a, b, c];
    expect(pickRecipe(recipes, 0)).toBe(a);
    expect(pickRecipe(recipes, 1 / 6 - 1e-9)).toBe(a);
    expect(pickRecipe(recipes, 1 / 6)).toBe(b);
    expect(pickRecipe(recipes, 0.49)).toBe(b);
    expect(pickRecipe(recipes, 0.5)).toBe(c);
    expect(pickRecipe(recipes, 0.999999)).toBe(c);
  });

  it('empirical frequencies follow the weights', () => {
    const counts = new Map<Recipe, number>();
    const N = 6000;
    for (let i = 0; i < N; i += 1) {
      const pick = pickRecipe([a, b, c], (i + 0.5) / N);
      counts.set(pick, (counts.get(pick) ?? 0) + 1);
    }
    expect([counts.get(a), counts.get(b), counts.get(c)]).toEqual([1000, 2000, 3000]);
  });

  it('an empty recipe list still returns a valid, signal-free recipe', () => {
    expect(pickRecipe([], 0.3)).toMatchObject({ signals: [], questions: 0, reassign: 0 });
  });
});

describe('businessTime', () => {
  const MONDAY = Date.UTC(2026, 0, 5); // 2026-01-05 is a Monday
  const SATURDAY = Date.UTC(2026, 0, 10);
  const seq =
    (...values: number[]) =>
    () => {
      const v = values.shift();
      if (v === undefined) throw new Error('rng exhausted');
      return v;
    };

  it('weekday, first draw: day from the first draw, hour = 8 + 10 × mean of the next two draws', () => {
    // draws: day 0 → Monday; (0.5 + 0.5) / 2 = 0.5 ⇒ 13:00
    const t = businessTime(seq(0, 0.5, 0.5), MONDAY, MONDAY + DAY_MS);
    expect(t).toBe(MONDAY + 13 * HOUR_MS);
    // extremes of the triangular hour: 8:00 and (just under) 18:00
    expect(businessTime(seq(0, 0, 0), MONDAY, MONDAY + DAY_MS)).toBe(MONDAY + 8 * HOUR_MS);
    expect(businessTime(seq(0, 0.9999, 0.9999), MONDAY, MONDAY + DAY_MS)).toBeLessThan(
      MONDAY + 18 * HOUR_MS,
    );
  });

  it('a candidate outside [lo, hi) is rejected and redrawn; hi is exclusive and lo inclusive', () => {
    const lo = MONDAY + 14 * HOUR_MS;
    const hi = MONDAY + 16 * HOUR_MS;
    // first candidate 13:00 (< lo) ⇒ redraw; second candidate 15:00 accepted
    expect(businessTime(seq(0, 0.5, 0.5, 0, 0.7, 0.7), lo, hi)).toBe(MONDAY + 15 * HOUR_MS);
    // a candidate exactly at lo is accepted: hour 14 ⇒ mean 0.6
    expect(businessTime(seq(0, 0.6, 0.6), lo, hi)).toBe(lo);
    // a candidate exactly at hi is rejected: hour 16 ⇒ mean 0.8, then a valid 15:00
    expect(businessTime(seq(0, 0.8, 0.8, 0, 0.7, 0.7), lo, hi)).toBe(MONDAY + 15 * HOUR_MS);
  });

  it('weekend days are skipped (except with probability 12 %): the weekday that follows is used', () => {
    // lo..hi spans Sat, Sun, Mon. Draw 1: day index 0 (Saturday) → weekend → next draw 0.9 > 0.12 ⇒ redraw.
    // Draw 2: day index 2 (Monday), 11:00.
    const t = businessTime(seq(0, 0.9, 0.99, 0.3, 0.3), SATURDAY, SATURDAY + 3 * DAY_MS);
    expect(t).toBe(SATURDAY + 2 * DAY_MS + 11 * HOUR_MS);
    // the 12 % exception keeps a weekend candidate (draw 0.1 ≤ 0.12): Saturday 13:00
    expect(businessTime(seq(0, 0.1, 0.5, 0.5), SATURDAY, SATURDAY + 3 * DAY_MS)).toBe(
      SATURDAY + 13 * HOUR_MS,
    );
    // exactly 0.12 is NOT greater than 0.12 ⇒ the weekend is kept
    expect(businessTime(seq(0, 0.12, 0.5, 0.5), SATURDAY, SATURDAY + 3 * DAY_MS)).toBe(
      SATURDAY + 13 * HOUR_MS,
    );
  });

  it('gives up after exactly 40 attempts and falls back to a uniform draw in [lo, hi)', () => {
    let calls = 0;
    const rng = (): number => {
      calls += 1;
      return 0.9;
    };
    const hi = SATURDAY + 2 * DAY_MS; // Saturday + Sunday only: every attempt is a rejected weekend day
    const t = businessTime(rng, SATURDAY, hi);
    expect(calls).toBe(40 * 2 + 1); // per attempt: day draw + weekend check; plus the fallback draw
    expect(t).toBe(SATURDAY + Math.floor(0.9 * (hi - SATURDAY)));
  });

  it('property: always inside [lo, hi), on any range (even empty-of-weekdays)', async () => {
    await checkProperty(
      fc.property(
        fc.integer({ min: 0, max: 4_000_000_000_000 }),
        fc.integer({ min: 1, max: 40 * 86_400_000 }),
        fc.integer({ min: 1, max: 2 ** 31 }),
        (lo, span, seed) => {
          let s = seed >>> 0;
          const rng = (): number => {
            s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
            return s / 4294967296;
          };
          const t = businessTime(rng, lo, lo + span);
          expect(t).toBeGreaterThanOrEqual(lo);
          expect(t).toBeLessThan(lo + span);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe('quantizeNow', () => {
  const ANCHOR = Date.UTC(2026, 0, 5); // a Monday 00:00 UTC
  it('rounds DOWN to the Monday 00:00 UTC grid anchored at 2026-01-05', () => {
    expect(quantizeNow(ANCHOR)).toBe(ANCHOR);
    expect(quantizeNow(ANCHOR + 3 * DAY_MS)).toBe(ANCHOR);
    expect(quantizeNow(ANCHOR + WEEK_MS - 1)).toBe(ANCHOR);
    expect(quantizeNow(ANCHOR + WEEK_MS)).toBe(ANCHOR + WEEK_MS);
    expect(quantizeNow(ANCHOR - 1)).toBe(ANCHOR - WEEK_MS);
    expect(quantizeNow(ANCHOR + 10 * WEEK_MS + 5 * HOUR_MS)).toBe(ANCHOR + 10 * WEEK_MS);
    expect(new Date(quantizeNow(NOW)).getUTCDay()).toBe(1);
  });
});

describe('sanitizeHandoffs', () => {
  it('default for absent / non-finite, floor, clamp to [0, MAX_SAMPLE_HANDOFFS]', () => {
    expect(sanitizeHandoffs(undefined)).toBe(SAMPLE_HANDOFFS);
    expect(sanitizeHandoffs(Number.NaN)).toBe(SAMPLE_HANDOFFS);
    expect(sanitizeHandoffs(Number.POSITIVE_INFINITY)).toBe(SAMPLE_HANDOFFS);
    expect(sanitizeHandoffs(Number.NEGATIVE_INFINITY)).toBe(SAMPLE_HANDOFFS);
    expect(sanitizeHandoffs(10.9)).toBe(10);
    expect(sanitizeHandoffs(0)).toBe(0);
    expect(sanitizeHandoffs(-5)).toBe(0);
    expect(sanitizeHandoffs(1e300)).toBe(MAX_SAMPLE_HANDOFFS);
    expect(sanitizeHandoffs(MAX_SAMPLE_HANDOFFS + 1)).toBe(MAX_SAMPLE_HANDOFFS);
  });

  it('a non-finite `handoffs` option can neither hang nor allocate without bound', () => {
    expect(generateSample(1, NOW, { handoffs: Number.POSITIVE_INFINITY }).instances).toHaveLength(
      SAMPLE_HANDOFFS,
    );
    expect(generateSample(1, NOW, { handoffs: Number.NaN }).instances).toHaveLength(
      SAMPLE_HANDOFFS,
    );
    expect(generateSample(1, NOW, { handoffs: -3 }).instances).toHaveLength(0);
  });
});

describe('generateSample — meta is the ground truth of the data it describes', () => {
  // generated INSIDE each test (not at describe level) so mutation testing sees the mutant in the data under test
  const sample = () => generateSample(1337, NOW);

  it('perEdge, closed, pending, bulk, exposed are exact counts of the instances', () => {
    const { instances, meta } = sample();
    expect(meta.handoffs).toBe(instances.length);
    for (const e of meta.perEdge) {
      const [from, to] = e.edge.split('>');
      expect(e.handoffs).toBe(instances.filter((i) => i.from === from && i.to === to).length);
    }
    expect(meta.perEdge.map((e) => e.handoffs)).toEqual([360, 144, 336, 96, 264]);
    expect(meta.closed).toBe(instances.filter((i) => i.closed).length);
    expect(meta.pending).toBe(instances.filter((i) => !i.closed).length);
    expect(meta.closed + meta.pending).toBe(instances.length);
    expect(meta.bulk).toBe(instances.filter((i) => i.bulk).length);
    expect(meta.exposed).toBe(instances.filter((i) => i.exposed).length);
    expect(meta.exposed).toBeGreaterThan(50);
  });

  it('an empty sample still has finite ground truth (no 0/0 exposure share)', () => {
    const { meta } = generateSample(1, NOW, { handoffs: 0 });
    expect(meta.planted).toHaveLength(3);
    for (const p of meta.planted) {
      expect(Number.isFinite(p.expectedRR) && Number.isFinite(p.expectedRD)).toBe(true);
      expect(p.expectedRR).toBeCloseTo(p.pMissing / p.pPresent, 12); // no exposed handoffs ⇒ no exposure mix
      expect(p.expectedRD).toBeCloseTo(p.pMissing - p.pPresent, 12);
    }
  });

  it('installAt is the earliest exposed handoff', () => {
    const { instances, meta } = sample();
    const exposedAt = instances.filter((i) => i.exposed).map((i) => i.at);
    expect(meta.installAt).toBe(Math.min(...exposedAt));
    expect(generateSample(1337, NOW, { handoffs: 0 }).meta.installAt).toBeNull();
  });

  it('planted expectedRR / expectedRD follow the generative model (logit-odds, exposure mix)', () => {
    const { instances, meta } = sample();
    const logit = (p: number): number => Math.log(p / (1 - p));
    const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));
    const BASE: Record<string, number> = {
      'define>build': 0.3,
      'review>verify': 0.18,
      'build>agent': 0.34,
    };
    expect(meta.planted.map((p) => p.edge).sort()).toEqual(Object.keys(BASE).sort());
    for (const p of meta.planted) {
      const [from, to] = p.edge.split('>');
      const eligible = instances.filter(
        (i) => i.from === from && i.to === to && i.closed && !i.bulk,
      );
      const share = eligible.filter((i) => i.exposed).length / eligible.length;
      const a = logit(BASE[p.edge] ?? 0);
      const lnOr = Math.log(p.oddsRatio);
      const lnExp = Math.log(0.65);
      const present = (1 - share) * sigmoid(a) + share * sigmoid(a + lnExp);
      const missing = (1 - share) * sigmoid(a + lnOr) + share * sigmoid(a + lnOr + lnExp);
      expect(p.pPresent).toBeCloseTo(sigmoid(a), 12);
      expect(p.pMissing).toBeCloseTo(sigmoid(a + lnOr), 12);
      expect(p.expectedRR).toBeCloseTo(missing / present, 12);
      expect(p.expectedRD).toBeCloseTo(missing - present, 12);
      expect(p.expectedRR).toBeGreaterThan(1);
      expect(p.expectedRD).toBeGreaterThan(0);
    }
    // the share must ignore pending AND bulk rows: a different filter would change these numbers
    const dbEdge = meta.planted.find((p) => p.edge === 'define>build');
    expect(dbEdge?.expectedRR).toBeCloseTo(1.93, 1);
  });
});

describe('generateSample — large-sample distributions match the generative model', () => {
  // 60k handoffs: every cell below has hundreds of observations. Generated inside each test (see above), ~0.3 s each.
  const big = () => generateSample(2024, NOW, { handoffs: 60_000 });

  it('issue ids are 10000, 10001, … in chronological order', () => {
    const { instances } = big();
    expect(instances[0]?.issueId).toBe('10000');
    expect(instances.at(-1)?.issueId).toBe(String(10_000 + instances.length - 1));
    for (let i = 1; i < instances.length; i += 1) {
      expect((instances[i]?.at ?? 0) >= (instances[i - 1]?.at ?? 0)).toBe(true);
    }
  });

  it('exposure share per week follows 0 % ×6, then 15/30/45/60 % and a 60 % plateau', () => {
    const { instances } = big();
    const quantizedNow = quantizeNow(NOW);
    const first = quantizedNow - SAMPLE_WEEKS * WEEK_MS + (NOW - quantizedNow);
    const share = (week: number): number => {
      const rows = instances.filter(
        (i) => Math.floor((i.at - first) / WEEK_MS) === week && !i.bulk && i.closed,
      );
      return rows.filter((i) => i.exposed).length / Math.max(1, rows.length);
    };
    for (let w = 0; w < 6; w += 1) expect(share(w)).toBe(0);
    expect(share(6)).toBeGreaterThan(0.12);
    expect(share(6)).toBeLessThan(0.18);
    expect(share(7)).toBeGreaterThan(0.27);
    expect(share(7)).toBeLessThan(0.33);
    expect(share(8)).toBeGreaterThan(0.42);
    expect(share(8)).toBeLessThan(0.48);
    for (let w = 9; w < SAMPLE_WEEKS; w += 1) {
      expect(share(w)).toBeGreaterThan(0.56);
      expect(share(w)).toBeLessThan(0.64);
    }
  });

  it('non-planted features are present 40–85 % of the time, planted ones at their configured rate', () => {
    const { instances, meta } = big();
    const edges = [...new Set(instances.map((i) => `${i.from}>${i.to}`))];
    for (const e of edges) {
      const rows = instances.filter((i) => `${i.from}>${i.to}` === e);
      for (const [f, bit] of Object.entries(FEATURE_BIT)) {
        const detectable = rows.filter((i) => (i.detect & bit) !== 0);
        const present =
          detectable.filter((i) => (i.present & bit) !== 0).length / detectable.length;
        const planted = meta.planted.find((p) => p.edge === e && p.feature === f);
        if (planted !== undefined) expect(present).toBeCloseTo(planted.presenceProbability, 1);
        else {
          expect(present).toBeGreaterThan(0.36);
          expect(present).toBeLessThan(0.89);
        }
      }
    }
  });

  it('only `estimate` (92 %) and `parent_link` (80 %) are ever undetectable', () => {
    const { instances } = big();
    const share = (bit: number): number =>
      instances.filter((i) => (i.detect & bit) !== 0).length / instances.length;
    expect(share(FEATURE_BIT.estimate)).toBeGreaterThan(0.9);
    expect(share(FEATURE_BIT.estimate)).toBeLessThan(0.94);
    expect(share(FEATURE_BIT.parent_link)).toBeGreaterThan(0.78);
    expect(share(FEATURE_BIT.parent_link)).toBeLessThan(0.82);
    for (const [f, bit] of Object.entries(FEATURE_BIT)) {
      if (f === 'estimate' || f === 'parent_link') continue;
      expect(instances.every((i) => (i.detect & bit) !== 0)).toBe(true);
    }
    // an undetectable feature is never "present"
    expect(instances.every((i) => (i.present & ~i.detect) === 0)).toBe(true);
  });

  it('pending handoffs are spread over the whole open window and end a minute before now; bulk ones are a tight cluster per edge', () => {
    const { instances, meta } = big();
    const pending = instances.filter((i) => !i.closed);
    expect(pending.length).toBeGreaterThan(1000);
    const ats = pending.map((i) => i.at);
    expect(Math.max(...ats)).toBeLessThanOrEqual(NOW - 60_000);
    expect(Math.min(...ats)).toBeGreaterThan(NOW - 72 * HOUR_MS);
    expect(Math.max(...ats) - Math.min(...ats)).toBeGreaterThan(60 * HOUR_MS);

    for (const e of meta.perEdge) {
      const [from, to] = e.edge.split('>');
      const bulk = instances
        .filter((i) => i.bulk && i.from === from && i.to === to)
        .map((i) => i.at);
      expect(bulk.length).toBeGreaterThan(90); // 2 % of the edge's handoffs (verify>release: 4,800 → 96)
      const span = Math.max(...bulk) - Math.min(...bulk);
      expect(span).toBeLessThan(50_000);
      expect(span).toBeGreaterThan(25_000);
    }
  });

  it('loss draw matches the planted odds: P(loss | missing) / P(loss | present) ≈ the modelled ratio on unexposed handoffs', () => {
    const { instances, meta } = big();
    for (const p of meta.planted) {
      const [from, to] = p.edge.split('>');
      const rows = instances.filter(
        (i) => i.from === from && i.to === to && i.closed && !i.bulk && !i.exposed,
      );
      const bit = FEATURE_BIT[p.feature];
      const rate = (sel: (i: (typeof rows)[number]) => boolean): number => {
        const g = rows.filter(sel);
        return g.filter((i) => i.score >= 25).length / g.length;
      };
      const rm = rate((i) => (i.present & bit) === 0);
      const rp = rate((i) => (i.present & bit) !== 0);
      expect(Math.abs(rp - p.pPresent)).toBeLessThan(0.03);
      expect(Math.abs(rm - p.pMissing)).toBeLessThan(0.03);
      const expected = p.pMissing / p.pPresent;
      expect(Math.abs(rm / rp / expected - 1)).toBeLessThan(0.12);
      expect(rm / rp).toBeGreaterThan(1.4);
    }
  });
});
