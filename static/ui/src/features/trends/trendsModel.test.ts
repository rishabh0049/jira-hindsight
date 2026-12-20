import { describe, expect, it } from 'vitest';
import type { WeeklyPointDTO } from '@shared/defs';
import { WEEK_MS } from '@shared/vocab';
import { trendsFixture, wilson as fixtureWilson } from '../../../tests/mocks/fixtures';
import { chartGeometry, compareLatestWeeks, topEdges, wilson } from './trendsModel';

const pt = (i: number, n: number, k: number, partial = false): WeeklyPointDTO => ({
  weekStart: i * WEEK_MS,
  n,
  k,
  rate: n === 0 ? 0 : k / n,
  partial,
});

describe('wilson', () => {
  it('matches the backend formula (fixture implementation) and is vacuous for n=0', () => {
    for (const [k, n] of [
      [0, 10],
      [5, 10],
      [10, 10],
      [58, 112],
    ] as const) {
      const [lo, hi] = wilson(k, n);
      const [flo, fhi] = fixtureWilson(k, n);
      expect(lo).toBeCloseTo(flo, 3);
      expect(hi).toBeCloseTo(fhi, 3);
      expect(lo).toBeLessThanOrEqual(k / n);
      expect(hi).toBeGreaterThanOrEqual(k / n);
    }
    expect(wilson(0, 0)).toEqual([0, 1]);
  });
});

describe('compareLatestWeeks', () => {
  it('uses the two latest COMPLETE weeks and ignores the partial one', () => {
    const c = compareLatestWeeks([pt(0, 10, 5), pt(1, 10, 4), pt(2, 10, 3), pt(3, 2, 2, true)]);
    expect(c?.latest.weekStart).toBe(2 * WEEK_MS);
    expect(c?.prior.weekStart).toBe(WEEK_MS);
    expect(c?.deltaPts).toBeCloseTo(-10, 5);
  });
  it('returns null with fewer than two complete weeks', () => {
    expect(compareLatestWeeks([pt(0, 10, 5), pt(1, 4, 1, true)])).toBeNull();
    expect(compareLatestWeeks([])).toBeNull();
    expect(compareLatestWeeks([pt(0, 0, 0), pt(1, 10, 1)])).toBeNull();
  });
});

describe('topEdges', () => {
  it('sorts by total n desc with a stable id tie-break and limits', () => {
    const e = (edgeId: string, n: number) => ({ edgeId, points: [pt(0, n, 0)] });
    const out = topEdges([e('b', 5), e('a', 5), e('c', 9), e('d', 1)], 3);
    expect(out.map((x) => x.edgeId)).toEqual(['c', 'a', 'b']);
  });
  it('fixture: top 6 of 6', () => {
    expect(topEdges(trendsFixture({ mode: 'live' }).byEdge)).toHaveLength(6);
  });
});

describe('chartGeometry', () => {
  it('draws complete weeks as the line, the partial week as hatch + dashed connector', () => {
    const pts = [pt(0, 20, 10), pt(1, 20, 8), pt(2, 20, 6), pt(3, 3, 1, true)];
    const g = chartGeometry(pts, 15);
    expect(g.linePath.startsWith('M')).toBe(true);
    expect(g.bandPath).not.toBe('');
    expect(g.partialPath).toMatch(/^M.*L/);
    expect(g.hatch).not.toBeNull();
    expect(g.dots).toHaveLength(4);
    expect(g.dots[3]).toMatchObject({ partial: true, lowN: true });
    expect(g.dots[0]).toMatchObject({ partial: false, lowN: false });
    expect(g.xTicks).toHaveLength(2);
    expect(g.yTicks).toHaveLength(3);
    for (const d of g.dots) {
      expect(d.x).toBeGreaterThanOrEqual(g.plot.left);
      expect(d.x).toBeLessThanOrEqual(g.plot.right);
      expect(d.y).toBeGreaterThanOrEqual(g.plot.top);
      expect(d.y).toBeLessThanOrEqual(g.plot.bottom);
    }
  });
  it('handles empty, single-point and all-empty-week series', () => {
    expect(chartGeometry([], 15).dots).toEqual([]);
    expect(chartGeometry([], 15).xTicks).toEqual([]);
    const one = chartGeometry([pt(0, 5, 1)], 15);
    expect(one.dots).toHaveLength(1);
    expect(one.xTicks).toHaveLength(1);
    const zero = chartGeometry([pt(0, 0, 0), pt(1, 0, 0)], 15);
    expect(zero.dots).toEqual([]);
    expect(zero.hatch).toBeNull();
  });
});
