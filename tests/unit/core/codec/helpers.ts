/** Test-only helpers for the codec suites: a real gzip Compressor (node:zlib), a seeded PRNG and instance generators. */
import { gunzipSync, gzipSync } from 'node:zlib';
import * as fc from 'fast-check';
import { REAL_STAGE_IDS, SIGNALS, STAGE_ORDER } from '@/core/constants';
import type { Compressor } from '@/core/codec';
import type { Instance, RealStageId, StageId } from '@/core/types';
import { asIssueId } from '@/core/types';

export const zlibCompressor: Compressor = {
  gzip: (d) => new Uint8Array(gzipSync(d)),
  gunzip: (d) => new Uint8Array(gunzipSync(d)),
};

export const deps = { compressor: zlibCompressor } as const;
export const unlimited = { compressor: zlibCompressor, maxBytes: Number.MAX_SAFE_INTEGER } as const;

/** mulberry32 — tiny deterministic PRNG for large generated data sets. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every legal edge: forward real-stage pairs plus `<stage>>agent` for each non-done stage. */
export const LEGAL_EDGES: readonly { from: RealStageId; to: StageId }[] = [
  ...REAL_STAGE_IDS.flatMap((from) =>
    REAL_STAGE_IDS.filter((to) => STAGE_ORDER[to] > STAGE_ORDER[from]).map((to) => ({ from, to })),
  ),
  ...REAL_STAGE_IDS.filter((s) => s !== 'done').map((from) => ({ from, to: 'agent' as const })),
];

export const arbInstance: fc.Arbitrary<Instance> = fc
  .record({
    issue: fc.oneof(
      fc.integer({ min: 0, max: 2_000_000 }),
      fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
    ),
    at: fc.integer({ min: 0, max: 4_102_444_800_000 }),
    edge: fc.constantFrom(...LEGAL_EDGES),
    closed: fc.boolean(),
    bulk: fc.boolean(),
    exposed: fc.boolean(),
    signals: fc.subarray([...SIGNALS]),
    questions: fc.integer({ min: 0, max: 5 }),
    reassignCount: fc.integer({ min: 0, max: 40 }),
    score: fc.integer({ min: 0, max: 100 }),
    present: fc.integer({ min: 0, max: 0xffff }),
    detect: fc.integer({ min: 0, max: 0xffff }),
  })
  .map((r) => ({
    issueId: asIssueId(String(r.issue)),
    at: r.at,
    from: r.edge.from,
    to: r.edge.to,
    closed: r.closed,
    bulk: r.bulk,
    exposed: r.exposed,
    signals: r.signals,
    questions: r.questions,
    reassignCount: r.reassignCount,
    score: r.score,
    present: r.present,
    detect: r.detect,
  }));

/**
 * Deterministic, realistic-ish instances: sequential-ish issue ids, timestamps uniform over 90 days, mostly closed,
 * a few bulk/exposed, random signals and feature masks (high entropy ⇒ a pessimistic size estimate).
 */
export function generateInstances(
  count: number,
  seed: number,
  opts: { issues?: number; end?: number } = {},
): Instance[] {
  const rnd = mulberry32(seed);
  const end = opts.end ?? Date.UTC(2026, 11, 1);
  const issues = opts.issues ?? count;
  const out: Instance[] = [];
  for (let k = 0; k < count; k++) {
    const edge = LEGAL_EDGES[Math.floor(rnd() * LEGAL_EDGES.length)] ?? LEGAL_EDGES[0]!;
    const signals = SIGNALS.filter(() => rnd() < 0.18);
    out.push({
      issueId: asIssueId(String(10_000 + Math.floor(rnd() * issues))),
      at: end - Math.floor(rnd() * 90 * 86_400_000),
      from: edge.from,
      to: edge.to,
      closed: rnd() < 0.97,
      bulk: rnd() < 0.02,
      exposed: rnd() < 0.2,
      signals,
      questions: signals.includes('clarify') ? 1 + Math.floor(rnd() * 5) : 0,
      reassignCount: signals.includes('reassign') ? 1 + Math.floor(rnd() * 3) : 0,
      score: Math.floor(rnd() * 101),
      present: Math.floor(rnd() * 1024),
      detect: rnd() < 0.8 ? 1023 : Math.floor(rnd() * 1024),
    });
  }
  return out;
}
