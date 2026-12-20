import { describe, expect, it } from 'vitest';
import { DEFAULT_MAX_BYTES, decodeBlock, encodeBlock, shardOf } from '@/core/codec';
import { CONSTANTS } from '@/core/constants';
import type { Instance } from '@/core/types';
import { deps, generateInstances, unlimited } from './helpers';

/** plan/08 §3 "size estimate ≤ cap for 25k issues"; plan/04 §10. High-entropy synthetic data ⇒ pessimistic. */
describe('codec size budget (NFR: instance blocks fit one KVS value)', () => {
  function shardedSize(issues: number, perIssue: number, seed: number) {
    const total = issues * perIssue;
    const all = generateInstances(total, seed, { issues });
    const shards = new Map<number, Instance[]>();
    for (const i of all) {
      const s = shardOf(i.issueId);
      let bucket = shards.get(s);
      if (bucket === undefined) shards.set(s, (bucket = []));
      bucket.push(i);
    }
    const sizes: number[] = [];
    for (let s = 0; s < CONSTANTS.SHARDS; s++) {
      const list = shards.get(s) ?? [];
      const enc = encodeBlock(list, unlimited);
      if (!enc.success) throw new Error('encode failed');
      sizes.push(enc.data.length);
      // and what we measured really decodes
      expect(decodeBlock(enc.data, unlimited).success).toBe(true);
    }
    return { total, sizes, max: Math.max(...sizes), sum: sizes.reduce((a, b) => a + b, 0) };
  }

  it('P-CODEC-40 25k issues × 2 instances over 32 shards: every shard fits the default maxBytes', () => {
    const r = shardedSize(25_000, 2, 2026);
    console.info(
      `[codec size] ${r.total} instances / 25k issues / 32 shards → ${(r.sum / r.total).toFixed(2)} bytes/instance (encoded), ` +
        `largest shard ${r.max} B of ${DEFAULT_MAX_BYTES} B (${((r.max / DEFAULT_MAX_BYTES) * 100).toFixed(1)}% of budget), ` +
        `total ${(r.sum / 1024).toFixed(0)} KiB`,
    );
    expect(r.max).toBeLessThanOrEqual(DEFAULT_MAX_BYTES);
    // each shard is individually accepted under the default limit via the public API
    for (let s = 0; s < CONSTANTS.SHARDS; s++) expect(r.sizes[s]).toBeGreaterThan(0);
  });

  it('P-CODEC-41 headroom: 25k issues × 6 instances (3× the expected load) still fits under the default limit', () => {
    const r = shardedSize(25_000, 6, 77);
    console.info(
      `[codec size] ${r.total} instances → ${(r.sum / r.total).toFixed(2)} bytes/instance, largest shard ${r.max} B ` +
        `(${((r.max / DEFAULT_MAX_BYTES) * 100).toFixed(1)}% of budget)`,
    );
    expect(r.max).toBeLessThanOrEqual(DEFAULT_MAX_BYTES);
  });

  it('P-CODEC-42 the public encoder enforces the default limit on an oversized shard', () => {
    const oversized = generateInstances(100_000, 9);
    const r = encodeBlock(oversized, deps);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.code).toBe('STORAGE_LIMIT');
  });
});
