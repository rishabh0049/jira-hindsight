import { describe, expect, it } from 'vitest';
import { LOSS_STEPS, lossPattern, lossPatternId, lossStep, lossVar } from './lossRamp';
import { cx } from './cx';

describe('lossRamp', () => {
  it.each([
    [0, 1],
    [0.099, 1],
    [0.1, 2],
    [0.2, 3],
    [0.35, 4],
    [0.5, 5],
    [1, 5],
    [Number.NaN, 1],
  ])('rate %f -> step %i', (rate, step) => {
    expect(lossStep(rate)).toBe(step);
  });
  it('builds var() references and distinct patterns', () => {
    expect(lossVar(3)).toBe('var(--hs-loss-3)');
    expect(lossVar(3, 'text')).toBe('var(--hs-loss-3-text)');
    expect(lossVar(3, 'bg')).toBe('var(--hs-loss-3-bg)');
    expect(new Set(LOSS_STEPS.map(lossPattern)).size).toBe(5);
    expect(lossPatternId(2)).toBe('hs-loss-pattern-2');
  });
  it('cx joins truthy', () => {
    expect(cx('a', false, null, undefined, '', 'b')).toBe('a b');
  });
});
