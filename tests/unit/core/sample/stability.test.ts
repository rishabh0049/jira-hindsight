import { describe, expect, it } from 'vitest';
import { sampleSnapshot } from '@/core/sample';

/**
 * The demo story must not depend on the wall clock: the same seed must show the same learned items, proof and
 * counts on every day, otherwise the judged demo and the recorded video could disagree.
 */
describe('sample data is stable across `now`', () => {
  const summary = (now: number) => {
    const s = sampleSnapshot(1337, now);
    return {
      learned: s.agg.edges
        .flatMap((e) => e.checklist.items.map((i) => `${e.id}:${i.feature}`))
        .sort(),
      proofExcludesZero: s.agg.proof !== null && s.agg.proof.riskDifferenceCi[1] < 0,
      handoffs: s.agg.overall.n,
      edgeCounts: s.agg.edges.map((e) => `${e.id}=${e.n}/${e.k}`).sort(),
    };
  };

  it('same seed ⇒ same story on different days, weeks and hours', () => {
    const base = Date.UTC(2026, 5, 15, 12);
    const reference = summary(base);
    expect(reference.learned).toEqual([
      'build>agent:description_ok',
      'define>build:acceptance_criteria',
      'review>verify:attachment',
    ]);
    expect(reference.proofExcludesZero).toBe(true);
    for (const offsetHours of [1, 7, 25, 49, 24 * 6 + 5, 24 * 8, 24 * 30 + 3, 24 * 200 + 17]) {
      expect(summary(base + offsetHours * 3_600_000)).toEqual(reference);
    }
  });
});

import { generateSample } from '@/core/sample';
describe('sample timeline ends at the real "now"', () => {
  it('newest handoff is just before now and pending ones are within the 72 h window', () => {
    const now = Date.UTC(2026, 11, 17, 9);
    const { instances } = generateSample(1337, now);
    const newest = Math.max(...instances.map((i) => i.at));
    expect(newest).toBeLessThanOrEqual(now);
    expect(now - newest).toBeLessThan(3 * 86_400_000);
    for (const i of instances.filter((x) => !x.closed))
      expect(now - i.at).toBeLessThanOrEqual(72 * 3_600_000);
  });
});
