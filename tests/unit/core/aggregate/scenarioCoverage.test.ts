import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { instanceKey } from '@/core/types';
import { arbMergeScenario as arbScenario } from '@tests/support/instanceBuilders';

describe('merge scenario generator is non-vacuous', () => {
  it('P-MERGE-coverage: scenarios routinely re-emit previous keys (sticky flags), mix pending rows and multi-handoff issues', async () => {
    const samples = await fc.sample(arbScenario, { numRuns: 300, seed: 20261216 });
    let collisions = 0;
    let stickyOpportunities = 0;
    let pending = 0;
    let multi = 0;
    for (const { previous, incoming } of samples) {
      const prevByKey = new Map(previous.map((p) => [instanceKey(p), p]));
      const hits = incoming.filter((i) => prevByKey.has(instanceKey(i)));
      if (hits.length > 0) collisions += 1;
      if (
        hits.some(
          (i) =>
            prevByKey.get(instanceKey(i))?.bulk === true ||
            prevByKey.get(instanceKey(i))?.exposed === true,
        )
      )
        stickyOpportunities += 1;
      if (previous.some((p) => !p.closed)) pending += 1;
      const counts = new Map<string, number>();
      for (const p of previous) counts.set(p.issueId, (counts.get(p.issueId) ?? 0) + 1);
      if ([...counts.values()].some((c) => c > 1)) multi += 1;
    }
    expect(collisions).toBeGreaterThan(samples.length * 0.8);
    expect(stickyOpportunities).toBeGreaterThan(samples.length * 0.5);
    expect(pending).toBeGreaterThan(samples.length * 0.8);
    expect(multi).toBeGreaterThan(samples.length * 0.4);
  });
});
