import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { scoreInstance } from '@/core/handoff/score';
import { SIGNALS } from '@/core/constants';
import type { Signal } from '@/core/types';
import { checkProperty } from '@tests/support/prop';

const sc = (signals: Signal[], questions = 0, reassignCount = 0): number =>
  scoreInstance({ signals, questions, reassignCount });

describe('scoreInstance — plan/04 §7 golden cases (G-SC)', () => {
  it('G-SC-01 {} → 0', () => {
    expect(sc([])).toBe(0);
  });
  it('G-SC-02 {clarify q=1} → 15', () => {
    expect(sc(['clarify'], 1)).toBe(15);
  });
  it('G-SC-03 {clarify q=1, scope} → 30', () => {
    expect(sc(['clarify', 'scope'], 1)).toBe(30);
  });
  it('G-SC-04 {bounce} → 35', () => {
    expect(sc(['bounce'])).toBe(35);
  });
  it('G-SC-05 {reopen, clarify q=3, scope, reassign n=2, blocked} → 100', () => {
    expect(sc(['reopen', 'clarify', 'scope', 'reassign', 'blocked'], 3, 2)).toBe(100);
  });
  it('G-SC-06 {clarify q=2, scope, reassign n=1} → 45', () => {
    expect(sc(['clarify', 'scope', 'reassign'], 2, 1)).toBe(45);
  });
});

describe('scoreInstance — weights', () => {
  it('G-SC-07 clarify grows 15 → 20 → 25 and is capped at 25', () => {
    expect([1, 2, 3, 4, 5, 9].map((q) => sc(['clarify'], q))).toEqual([15, 20, 25, 25, 25, 25]);
  });

  it('G-SC-08 reassign is 10 for one move and 15 for two or more', () => {
    expect([1, 2, 3, 50].map((n) => sc(['reassign'], 0, n))).toEqual([10, 15, 15, 15]);
  });

  it('G-SC-09 single signals: reopen 35, scope 15, blocked 10', () => {
    expect(sc(['reopen'])).toBe(35);
    expect(sc(['scope'])).toBe(15);
    expect(sc(['blocked'])).toBe(10);
  });

  it('G-SC-10 bounce and reopen count once if (wrongly) both are supplied', () => {
    expect(sc(['bounce', 'reopen'])).toBe(35);
  });

  it('G-SC-11 a present signal can never score 0 even with a zero/garbage count', () => {
    expect(sc(['clarify'], 0)).toBe(15);
    expect(sc(['clarify'], Number.NaN)).toBe(15);
    expect(sc(['reassign'], 0, 0)).toBe(10);
    expect(sc(['reassign'], 0, Number.NaN)).toBe(10);
    expect(sc(['reassign'], 0, -4)).toBe(10);
  });

  it('G-SC-12 counts of absent signals are ignored', () => {
    expect(sc([], 5, 5)).toBe(0);
  });

  it('G-SC-13 no float drift: every combination is the exact integer sum of the plan weights', () => {
    // Exact integer-percent reference, evaluated independently of the implementation.
    const ref = (set: ReadonlySet<Signal>, q: number, n: number): number => {
      let p = 0;
      if (set.has('bounce') || set.has('reopen')) p += 35;
      if (set.has('clarify')) p += Math.min(25, 15 + 5 * (Math.min(5, Math.max(1, q)) - 1));
      if (set.has('scope')) p += 15;
      if (set.has('reassign')) p += n >= 2 ? 15 : 10;
      if (set.has('blocked')) p += 10;
      return Math.min(100, p);
    };
    let checked = 0;
    for (let mask = 0; mask < 1 << SIGNALS.length; mask++) {
      const set = new Set(SIGNALS.filter((_, b) => (mask & (1 << b)) !== 0));
      for (let q = 0; q <= 6; q++) {
        for (let n = 0; n <= 4; n++) {
          const got = sc([...set], q, n);
          expect(got).toBe(ref(set, q, n));
          expect(Number.isInteger(got)).toBe(true);
          checked++;
        }
      }
    }
    expect(checked).toBe(64 * 7 * 5);
  });
});

describe('scoreInstance — properties', () => {
  const sigSet = fc.subarray([...SIGNALS]);

  it('G-SC-14 bounds: always an integer in 0..100', async () => {
    await checkProperty(
      fc.property(
        sigSet,
        fc.integer({ min: 0, max: 50 }),
        fc.integer({ min: 0, max: 50 }),
        (s, q, n) => {
          const v = sc(s, q, n);
          expect(Number.isInteger(v) && v >= 0 && v <= 100).toBe(true);
        },
      ),
    );
  });

  it('G-SC-15 monotonicity: adding a signal, a question or a reassignment never lowers the score', async () => {
    await checkProperty(
      fc.property(
        sigSet,
        fc.constantFrom(...SIGNALS),
        fc.integer({ min: 0, max: 8 }),
        fc.integer({ min: 0, max: 8 }),
        (s, extra, q, n) => {
          const before = sc(s, q, n);
          const withSignal = sc([...new Set([...s, extra])], q, n);
          expect(withSignal).toBeGreaterThanOrEqual(before);
          expect(sc(s, q + 1, n)).toBeGreaterThanOrEqual(before);
          expect(sc(s, q, n + 1)).toBeGreaterThanOrEqual(before);
        },
      ),
    );
  });

  it('G-SC-16 order and duplicates of the signals array do not matter', async () => {
    await checkProperty(
      fc.property(
        fc.array(fc.constantFrom(...SIGNALS), { maxLength: 12 }),
        fc.integer({ min: 0, max: 6 }),
        (arr, q) => {
          expect(sc(arr, q, 2)).toBe(sc([...new Set(arr)].reverse(), q, 2));
        },
      ),
    );
  });
});
