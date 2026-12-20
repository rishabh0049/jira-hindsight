/**
 * Performance gates (plan/08 §7, NFR-01/03). One file on purpose: timing-sensitive measurements must not share a CPU
 * with sibling test files. Every wall-clock number is a median; a measurement fails when it exceeds the absolute budget
 * OR 2x the committed baseline (`tests/perf/baseline.json`, produced only by `npx tsx scripts/bench.ts --write-baseline`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { CHUNK } from '../../scripts/lib/bench';
import {
  GATES,
  buildWorkload,
  limitFor,
  measureAggregate,
  measureCodec,
  measureCore,
  measureFinalizeHeapMb,
  measureGuardP95,
  measureSample,
  readBaseline,
} from '../../scripts/lib/benchRun';
import type { MetricKey, Workload } from '../../scripts/lib/benchRun';
import { decodeBlock, encodeBlock, shardOf } from '@/core/codec';
import { realCompressor } from '@tests/support/fakes';

const baseline = readBaseline();

function gate(key: MetricKey, measured: number): void {
  const lim = limitFor(key, baseline?.metrics[key]);
  const g = GATES[key];
  expect(
    measured,
    `${g.label}: ${String(measured)} ${g.unit} (limit ${String(lim)}; budget ${String(g.budget)}, baseline ${String(baseline?.metrics[key])})`,
  ).toBeLessThanOrEqual(lim);
}

describe('performance budgets', () => {
  let w: Workload;

  it('has a committed baseline (run: npx tsx scripts/bench.ts --write-baseline)', () => {
    expect(baseline, 'tests/perf/baseline.json missing or malformed').toBeDefined();
  });

  beforeAll(async () => {
    w = await buildWorkload();
  }, 180_000);

  it('workload really has 50k eligible issues', () => {
    expect(w.fx.ids.length).toBe(50_000);
    expect(w.chunks.length).toBe(50_000 / CHUNK);
    expect(w.instances.length).toBeGreaterThan(100_000);
  });

  it('NFR-01: normalize → computeInstances over 10k issues < 1.5 s (and ≤ 2x baseline)', () => {
    measureCore(w, 10_000, 1); // JIT warm-up, discarded
    gate('core10kMs', measureCore(w, 10_000, 5));
  });

  it('NFR-01: normalize → computeInstances over 50k issues < 8 s (and ≤ 2x baseline)', () => {
    gate('core50kMs', measureCore(w, 50_000, 3));
  }, 120_000);

  it('computeAggregates over 250k instances stays within budget', () => {
    gate('aggregate250kMs', measureAggregate(w, 250_000, 3));
  }, 120_000);

  it('NFR-03: codec at 25k issues — every shard < 200 KB, round-trips losslessly', () => {
    const stats = measureCodec(w, 25_000);
    expect(stats.instances).toBeGreaterThan(50_000);
    expect(stats.shards).toBeGreaterThan(0);
    gate('maxShardBytes25k', stats.maxShardBytes);
    gate('bytesPerInstance', stats.bytesPerInstance);

    // Round-trip a real shard (guards against measuring an encoder that silently drops data).
    const ids = new Set(w.fx.ids.slice(0, 25_000));
    const inst = w.instances.filter((i) => ids.has(i.issueId) && shardOf(i.issueId) === 0);
    const enc = encodeBlock(inst, { compressor: realCompressor });
    expect(enc.success).toBe(true);
    if (!enc.success) return;
    const dec = decodeBlock(enc.data, { compressor: realCompressor });
    expect(dec.success && dec.data.length).toBe(inst.length);
  });

  it('sample generator (seed 1337) < 300 ms', () => {
    measureSample(w, 2);
    gate('sampleGenMs', measureSample(w, 11));
  });

  it('Guard core path (mapper + normalizeIssue current-state + buildBrief) p95 is tight', () => {
    measureGuardP95(w, 500, 1);
    gate('guardP95Ms', measureGuardP95(w, 2_000, 3));
  });
});

describe('finalize memory (NFR-03)', () => {
  it('in-memory finalize of a 25k-issue snapshot grows the heap by < 256 MB', async () => {
    gate('finalizeHeapMb', await measureFinalizeHeapMb(25_000, 1));
  }, 180_000);
});
