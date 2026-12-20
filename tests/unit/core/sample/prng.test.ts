import { describe, expect, it } from 'vitest';
import { mulberry32 } from '@/core/sample';

describe('mulberry32', () => {
  it('is deterministic per seed and differs across seeds', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const c = mulberry32(43);
    const sa = Array.from({ length: 20 }, () => a());
    expect(Array.from({ length: 20 }, () => b())).toEqual(sa);
    expect(Array.from({ length: 20 }, () => c())).not.toEqual(sa);
  });
  it('stays in [0,1) and is roughly uniform', () => {
    const r = mulberry32(7);
    let sum = 0;
    for (let i = 0; i < 20000; i++) {
      const x = r();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
      sum += x;
    }
    expect(Math.abs(sum / 20000 - 0.5)).toBeLessThan(0.01);
  });
  it('treats seeds as uint32 (negative / fractional seeds are stable)', () => {
    expect(mulberry32(-1)()).toBe(mulberry32(0xffffffff)());
  });
});
