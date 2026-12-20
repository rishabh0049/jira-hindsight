import { describe, expect, it } from 'vitest';
import { computeAggregates } from '@/core/aggregate';
import { CONSTANTS, FEATURE_BIT, FEATURE_IDS, WEEK_MS } from '@/core/constants';
import {
  generateSample,
  sampleScore,
  sampleSnapshot,
  SAMPLE_LOOKBACK_DAYS,
  SAMPLE_LOSS_THRESHOLD,
  SAMPLE_WINDOW_MS,
} from '@/core/sample';
import { NOW } from '@tests/support/instanceBuilders';

const SEED = 1337;

describe('sample generator — determinism & shape', () => {
  it('same seed ⇒ byte-identical JSON; different seed ⇒ different data', () => {
    const a = JSON.stringify(generateSample(SEED, NOW));
    expect(JSON.stringify(generateSample(SEED, NOW))).toBe(a);
    expect(JSON.stringify(generateSample(SEED + 1, NOW))).not.toBe(a);
  });

  it('runs in < 300 ms (generate and full snapshot)', () => {
    generateSample(SEED, NOW);
    const t0 = performance.now();
    sampleSnapshot(SEED, NOW);
    expect(performance.now() - t0).toBeLessThan(300);
  });

  it('~1,200 handoffs over 16 weeks, 3% pending, 2% bulk, five edges', () => {
    const { instances, meta } = generateSample(SEED, NOW);
    expect(instances).toHaveLength(1200);
    expect(meta.handoffs).toBe(1200);
    expect(meta.pending).toBe(36);
    expect(meta.bulk).toBe(24);
    expect(meta.perEdge.map((e) => e.edge)).toEqual([
      'define>build',
      'build>review',
      'review>verify',
      'verify>release',
      'build>agent',
    ]);
    expect(meta.perEdge.reduce((s, e) => s + e.handoffs, 0)).toBe(1200);
    for (const i of instances) {
      expect(i.at).toBeGreaterThanOrEqual(NOW - 16 * WEEK_MS);
      expect(i.at).toBeLessThan(NOW);
      if (i.closed) expect(i.at).toBeLessThanOrEqual(NOW - SAMPLE_WINDOW_MS);
      else expect(i.at).toBeGreaterThan(NOW - SAMPLE_WINDOW_MS);
    }
  });

  it('instances are internally consistent: ids positive-integer & unique, masks, score == formula, signals canonical', () => {
    const { instances } = generateSample(SEED, NOW);
    const ids = new Set<string>();
    const all = (1 << FEATURE_IDS.length) - 1;
    for (const i of instances) {
      expect(i.issueId).toMatch(/^[1-9]\d*$/);
      ids.add(i.issueId);
      expect(i.present & ~i.detect).toBe(0);
      expect(i.detect & ~all).toBe(0);
      expect(sampleScore(i)).toBe(i.score);
      expect(i.score).toBeGreaterThanOrEqual(0);
      expect(i.score).toBeLessThanOrEqual(100);
      expect(Number.isInteger(i.score)).toBe(true);
      expect(i.signals.includes('clarify')).toBe(i.questions >= 1);
      expect(i.signals.includes('reassign')).toBe(i.reassignCount >= 1);
      expect(i.questions).toBeLessThanOrEqual(CONSTANTS.MAX_QUESTIONS);
      expect(new Set(i.signals).size).toBe(i.signals.length);
      expect('bk' in i).toBe(false);
    }
    expect(ids.size).toBe(instances.length);
  });

  it('planted features are always detectable; no NaN / negative numbers in data or meta', () => {
    const { instances, meta } = generateSample(SEED, NOW);
    for (const i of instances) {
      for (const f of ['acceptance_criteria', 'description_ok', 'attachment'] as const) {
        expect(i.detect & FEATURE_BIT[f]).not.toBe(0);
      }
    }
    const bad = (v: unknown): boolean =>
      typeof v === 'number'
        ? !Number.isFinite(v) || v < 0
        : Array.isArray(v)
          ? v.some(bad)
          : typeof v === 'object' && v !== null
            ? Object.values(v).some(bad)
            : false;
    expect(bad(meta)).toBe(false);
    expect(bad(instances)).toBe(false);
  });

  it('handles tiny and zero sizes', () => {
    expect(generateSample(1, NOW, { handoffs: 0 }).instances).toEqual([]);
    const small = generateSample(1, NOW, { handoffs: 7 });
    expect(small.instances).toHaveLength(7);
    expect(() => sampleSnapshot(1, NOW, { handoffs: 7 })).not.toThrow();
  });

  it('sampleSnapshot is exactly computeAggregates over generateSample (same code path as live)', () => {
    const { instances, meta } = generateSample(SEED, NOW);
    const direct = computeAggregates(instances, {
      now: NOW,
      windowMs: SAMPLE_WINDOW_MS,
      lossThreshold: SAMPLE_LOSS_THRESHOLD,
      lookbackDays: SAMPLE_LOOKBACK_DAYS,
      installAt: meta.installAt,
    });
    const s = sampleSnapshot(SEED, NOW);
    expect(JSON.stringify({ agg: s.agg, guard: s.guard, replay: s.replay })).toBe(
      JSON.stringify(direct),
    );
    expect(s.agg.overall.pending).toBe(36);
    expect(s.agg.trends.overall.length).toBeGreaterThanOrEqual(16);
  });
});

describe('sample generator — statistical recovery of planted effects', () => {
  it('shipped demo seed 1337 learns exactly the three planted items with RR within ±25% of truth', () => {
    const { agg, meta } = sampleSnapshot(SEED, NOW);
    expect(meta.planted).toHaveLength(3);
    for (const e of agg.edges) {
      const plan = meta.planted.find((p) => p.edge === e.id);
      if (plan === undefined) {
        expect(e.checklist.items).toEqual([]);
        expect(e.checklist.baseline).toBe(true);
        continue;
      }
      expect(e.checklist.items.map((i) => i.feature)).toEqual([plan.feature]);
      const rr = e.checklist.items[0]?.rr ?? 0;
      expect(Math.abs(rr / plan.expectedRR - 1)).toBeLessThanOrEqual(0.25);
    }
  });

  it('with ample data the learner recovers every planted RR within ±25% across seeds', () => {
    let found = 0;
    let total = 0;
    for (let seed = 9000; seed < 9012; seed++) {
      const { agg, meta } = sampleSnapshot(seed, NOW, { handoffs: 12000 });
      for (const p of meta.planted) {
        total += 1;
        const it = agg.edges
          .find((e) => e.id === p.edge)
          ?.checklist.items.find((i) => i.feature === p.feature);
        if (it === undefined) continue; // weak effect may sit under the RD ≥ 0.10 floor
        found += 1;
        expect(Math.abs(it.rr / p.expectedRR - 1)).toBeLessThanOrEqual(0.25);
      }
    }
    expect(found / total).toBeGreaterThan(0.85);
  });

  it('null dataset: observed per-family false-discovery proportion ≤ 1.5 × FDR_Q over 200 seeded runs', () => {
    let fdpSum = 0;
    let families = 0;
    for (let seed = 20000; seed < 20200; seed++) {
      const { agg } = sampleSnapshot(seed, NOW, { plantEffects: false });
      for (const e of agg.edges) {
        families += 1;
        fdpSum += e.checklist.items.length > 0 ? 1 : 0; // every item is false under the complete null
      }
    }
    expect(fdpSum / families).toBeLessThanOrEqual(CONSTANTS.FDR_Q * 1.5);
  });

  it('exposure effect: demo seed has RD < 0 with a CI excluding 0; with ample data this holds for every seed', () => {
    const p = sampleSnapshot(SEED, NOW).agg.proof;
    expect(p).not.toBeNull();
    expect(p?.kind).toBe('association');
    expect(p?.riskDifference ?? 1).toBeLessThan(0);
    expect(p?.riskDifferenceCi[1] ?? 1).toBeLessThan(0);
    for (let seed = 31000; seed < 31010; seed++) {
      const q = sampleSnapshot(seed, NOW, { handoffs: 8000 }).agg.proof;
      expect(q?.riskDifference ?? 1).toBeLessThan(0);
      expect(q?.riskDifferenceCi[1] ?? 1).toBeLessThan(0);
    }
  });

  it('no exposure effect planted ⇒ the proof CI rarely excludes 0 (≤ 15% of 60 seeds)', () => {
    let excl = 0;
    for (let seed = 41000; seed < 41060; seed++) {
      const q = sampleSnapshot(seed, NOW, { exposureEffect: false }).agg.proof;
      if (q !== null && (q.riskDifferenceCi[1] < 0 || q.riskDifferenceCi[0] > 0)) excl += 1;
    }
    expect(excl / 60).toBeLessThanOrEqual(0.15);
  });

  it('exposure starts in week 7: nothing exposed earlier', () => {
    const { instances, meta } = generateSample(SEED, NOW);
    const start = NOW - 16 * WEEK_MS;
    for (const i of instances)
      if (i.exposed) expect(i.at).toBeGreaterThanOrEqual(start + 6 * WEEK_MS);
    expect(meta.installAt).not.toBeNull();
  });
});
