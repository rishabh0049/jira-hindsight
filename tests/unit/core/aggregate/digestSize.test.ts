import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { computeAggregates } from '@/core/aggregate';
import { parseEdgeId } from '@/core/constants';
import type { EdgeId, FeatureId, Instance } from '@/core/types';
import { mulberry32 } from '@/core/sample';
import {
  cellInstances,
  instanceFactory,
  LOOKBACK_DAYS,
  LOSS_THRESHOLD,
  NOW,
  WINDOW_MS,
} from '@tests/support/instanceBuilders';

const stored = (value: unknown): number =>
  gzipSync(Buffer.from(JSON.stringify(value))).toString('base64').length;

/** Every legal edge (20) with several learned items and VARIED counts (identical rows would compress unrealistically). */
function worstCase(): Instance[] {
  const f = instanceFactory();
  const rng = mulberry32(7);
  const int = (lo: number, hi: number): number => lo + Math.floor(rng() * (hi - lo + 1));
  const stages = ['define', 'build', 'review', 'verify', 'release', 'done', 'agent'] as const;
  const learnedFeatures: FeatureId[] = ['labels', 'component', 'attachment'];
  const list: Instance[] = [];
  for (const from of stages) {
    for (const to of stages) {
      const id = `${from}>${to}`;
      if (parseEdgeId(id) === null) continue;
      const edge = id as EdgeId;
      list.push(...cellInstances(f, edge, [], int(150, 300), int(10, 40)));
      for (const feature of learnedFeatures) {
        const n = int(40, 90);
        list.push(...cellInstances(f, edge, [feature], n, Math.floor(n * (0.5 + rng() * 0.3))));
      }
    }
  }
  return list;
}

describe('stored size of the read-optimised snapshot blocks (NFR: guard digest ≤ 12 KB, agg ≤ 120 KB)', () => {
  const { agg, guard } = computeAggregates(worstCase(), {
    now: NOW,
    windowMs: WINDOW_MS,
    lossThreshold: LOSS_THRESHOLD,
    lookbackDays: LOOKBACK_DAYS,
    installAt: null,
  });

  it('G-GD-6 guard digest: all 20 legal edges × ~3 learned items ≤ 12 KB as stored (gzip + base64)', () => {
    expect(Object.keys(guard.edges)).toHaveLength(20);
    const learned = Object.values(guard.edges).map((e) => e.checklist.items.length);
    expect(Math.min(...learned)).toBeGreaterThanOrEqual(2);
    expect(learned.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(55);
    expect(stored(guard)).toBeLessThanOrEqual(12 * 1024);
    // raw JSON is linear in edges and bounded (the codec compresses before storing)
    expect(JSON.stringify(guard).length).toBeLessThan(40 * 1024);
  });

  it('G-AGG-size aggregate block: worst case ≤ 120 KB, raw and stored', () => {
    expect(JSON.stringify(agg).length).toBeLessThanOrEqual(120 * 1024);
    expect(stored(agg)).toBeLessThanOrEqual(120 * 1024);
  });
});
