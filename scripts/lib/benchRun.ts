/**
 * Benchmark orchestration shared by `scripts/bench.ts` and `tests/perf/*`: the measurement set, gates (absolute budget
 * AND 2x the committed baseline, plan/08 §7), baseline file shape and the Markdown report. Numbers are only ever
 * produced by running code; nothing here is hand-typed.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cpus, platform, arch, totalmem } from 'node:os';
import {
  BUDGETS,
  CHUNK,
  buildCoreFixture,
  codecStats,
  computeAll,
  guardLatencies,
  inflate,
  measureFinalizeMemory,
  median,
  percentile,
  prefetch,
  round,
  simulateSync,
  strip,
  timeAggregates,
  timeCore,
  timeSample,
} from './bench';
import type { CoreFixture, RawChunk, SimResult, SimScenario } from './bench';
import type { GuardDigest } from '../../src/core/aggregate';
import type { Instance } from '../../src/core/types';

export const METRIC_KEYS = [
  'core10kMs',
  'core50kMs',
  'aggregate250kMs',
  'bytesPerInstance',
  'maxShardBytes25k',
  'sampleGenMs',
  'guardP95Ms',
  'finalizeHeapMb',
  'simBurstCalls',
  'simBurstVirtualMs',
  'simOutageCalls',
  'simOutageVirtualMs',
] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];
export type Metrics = Record<MetricKey, number>;

export interface Gate {
  label: string;
  unit: string;
  /** Absolute budget; `null` ⇒ only the 2x-baseline gate applies. */
  budget: number | null;
  /** Noise floor: sub-floor jitter never fails the 2x-baseline gate (only for tiny wall-clock numbers). */
  floor: number;
}

export const GATES: Record<MetricKey, Gate> = {
  core10kMs: { label: 'Core compute, 10k issues', unit: 'ms', budget: BUDGETS.core10kMs, floor: 0 },
  core50kMs: { label: 'Core compute, 50k issues', unit: 'ms', budget: BUDGETS.core50kMs, floor: 0 },
  aggregate250kMs: {
    label: 'computeAggregates, 250k instances',
    unit: 'ms',
    budget: BUDGETS.aggregate250kMs,
    floor: 0,
  },
  bytesPerInstance: { label: 'Encoded bytes / instance', unit: 'B', budget: null, floor: 0 },
  maxShardBytes25k: {
    label: 'Largest shard, 25k issues',
    unit: 'B',
    budget: BUDGETS.maxShardBytes25k,
    floor: 0,
  },
  sampleGenMs: { label: 'Sample generation', unit: 'ms', budget: BUDGETS.sampleGenMs, floor: 60 },
  guardP95Ms: { label: 'Guard core path p95', unit: 'ms', budget: BUDGETS.guardP95Ms, floor: 2 },
  finalizeHeapMb: {
    label: 'Finalize heap delta, 25k issues',
    unit: 'MB',
    budget: BUDGETS.finalizeHeapMb,
    floor: 0,
  },
  simBurstCalls: {
    label: 'Sync sim: Jira calls, 429 burst',
    unit: 'calls',
    budget: null,
    floor: 0,
  },
  simBurstVirtualMs: {
    label: 'Sync sim: fake-clock time, 429 burst',
    unit: 'ms',
    budget: null,
    floor: 0,
  },
  simOutageCalls: {
    label: 'Sync sim: Jira calls, 429 outage',
    unit: 'calls',
    budget: null,
    floor: 0,
  },
  simOutageVirtualMs: {
    label: 'Sync sim: fake-clock time, 429 outage',
    unit: 'ms',
    budget: null,
    floor: 0,
  },
};

/** Limit a measurement must not exceed: min(budget, max(2 x baseline, floor)). */
export function limitFor(key: MetricKey, baseline: number | undefined): number {
  const g = GATES[key];
  const rel = baseline === undefined ? Infinity : Math.max(2 * baseline, g.floor);
  return Math.min(g.budget ?? Infinity, rel);
}

export interface Baseline {
  schema: 1;
  node: string;
  machine: string;
  metrics: Metrics;
}

export const BASELINE_PATH = fileURLToPath(
  new URL('../../tests/perf/baseline.json', import.meta.url),
);

/** The committed baseline, or `undefined` when missing/malformed (the gate then fails loudly). */
export function readBaseline(): Baseline | undefined {
  try {
    const b = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Partial<Baseline>;
    const m = b.metrics as Partial<Metrics> | undefined;
    if (b.schema !== 1 || m === undefined) return undefined;
    return METRIC_KEYS.every((k) => typeof m[k] === 'number') ? (b as Baseline) : undefined;
  } catch {
    return undefined;
  }
}

export function machineClass(): string {
  const c = cpus();
  const model = c[0]?.model.replace(/\s+/g, ' ').trim() ?? 'unknown CPU';
  return `${platform()} ${arch()} · ${String(c.length)} vCPU (${model}) · ${String(Math.round(totalmem() / 2 ** 30))} GB RAM`;
}

// ───────────────────────────── workload (shared fixture) ─────────────────────────────

export interface Workload {
  fx: CoreFixture;
  chunks: RawChunk[];
  /** Instances of all 50k issues, `bk` stripped. */
  instances: Instance[];
  digest: GuardDigest;
}

export async function buildWorkload(issues = 50_000): Promise<Workload> {
  const fx = await buildCoreFixture(issues);
  const chunks = await prefetch(fx);
  const instances = strip(computeAll(fx, chunks));
  const digest = timeAggregates(instances, fx).digest;
  return { fx, chunks, instances, digest };
}

const chunksFor = (w: Workload, issues: number): RawChunk[] =>
  w.chunks.slice(0, Math.ceil(issues / CHUNK));

export function measureCore(w: Workload, issues: number, iterations: number): number {
  const chunks = chunksFor(w, issues);
  const runs: number[] = [];
  for (let i = 0; i < iterations; i++) runs.push(timeCore(w.fx, chunks).ms);
  return median(runs);
}

export function measureAggregate(w: Workload, instances: number, iterations: number): number {
  const input = inflate(w.instances, instances);
  const runs: number[] = [];
  for (let i = 0; i < iterations; i++) runs.push(timeAggregates(input, w.fx).ms);
  return median(runs);
}

/** Codec stats for the first `issues` issues (instances of those issues only). */
export function measureCodec(w: Workload, issues: number): ReturnType<typeof codecStats> {
  const ids = new Set(w.fx.ids.slice(0, issues));
  return codecStats(
    w.instances.filter((i) => ids.has(i.issueId)),
    issues,
  );
}

export function measureSample(w: Pick<Workload, 'fx'>, iterations: number): number {
  const runs: number[] = [];
  for (let i = 0; i < iterations; i++) runs.push(timeSample(w.fx.now));
  return median(runs);
}

/** Median over `rounds` of the p95 of `calls` Guard-path evaluations. */
export function measureGuardP95(w: Workload, calls: number, rounds: number): number {
  const first = w.chunks[0];
  if (first === undefined) throw new Error('empty workload');
  const p95s: number[] = [];
  for (let r = 0; r < rounds; r++)
    p95s.push(percentile(guardLatencies(w.fx, first, w.digest, calls), 95));
  return median(p95s);
}

export async function measureFinalizeHeapMb(issues: number, iterations: number): Promise<number> {
  const runs: number[] = [];
  for (let i = 0; i < iterations; i++) runs.push((await measureFinalizeMemory(issues)).deltaMb);
  return median(runs);
}

export async function simulations(): Promise<Record<SimScenario, SimResult>> {
  return {
    clean: await simulateSync('clean'),
    latency: await simulateSync('latency'),
    burst429: await simulateSync('burst429'),
    outage429: await simulateSync('outage429'),
  };
}

export interface BenchOptions {
  /** Multiplier on the default iteration counts (1 = defaults). */
  scale?: number;
  log?: (line: string) => void;
}

export interface BenchResult {
  metrics: Metrics;
  detail: {
    eligible50k: number;
    instances50k: number;
    instances25k: number;
    totalBytes25k: number;
    shards25k: number;
    finalizePeakMb: number;
    sims: Record<SimScenario, SimResult>;
  };
}

export async function measureAll(o: BenchOptions = {}): Promise<BenchResult> {
  const log = o.log ?? ((): void => undefined);
  const k = Math.max(1, Math.round(o.scale ?? 1));
  log('building 50k workload…');
  let w: Workload | undefined = await buildWorkload();
  log('core compute…');
  // First pass warms the JIT; medians are taken over the following ones.
  measureCore(w, 10_000, 1);
  const core10kMs = measureCore(w, 10_000, 5 * k);
  const core50kMs = measureCore(w, 50_000, 3 * k);
  log('aggregates…');
  const aggregate250kMs = measureAggregate(w, 250_000, 3 * k);
  log('codec…');
  const codec = measureCodec(w, 25_000);
  const sampleGenMs = measureSample(w, 15 * k);
  log('guard…');
  const guardP95Ms = measureGuardP95(w, 2_000, 3 * k);
  const detailBase = {
    eligible50k: w.fx.ids.length,
    instances50k: w.instances.length,
    instances25k: codec.instances,
    totalBytes25k: codec.totalBytes,
    shards25k: codec.shards,
  };
  w = undefined;
  log('finalize memory (25k issues)…');
  const fin = await measureFinalizeMemory(25_000);
  const finalizeHeapMb = k > 1 ? await measureFinalizeHeapMb(25_000, k) : fin.deltaMb;
  log('sync simulations…');
  const sims = await simulations();
  const metrics: Metrics = {
    core10kMs: round(core10kMs),
    core50kMs: round(core50kMs),
    aggregate250kMs: round(aggregate250kMs),
    bytesPerInstance: round(codec.bytesPerInstance),
    maxShardBytes25k: codec.maxShardBytes,
    sampleGenMs: round(sampleGenMs),
    guardP95Ms: round(guardP95Ms, 3),
    finalizeHeapMb: round(finalizeHeapMb),
    simBurstCalls: sims.burst429.calls,
    simBurstVirtualMs: sims.burst429.virtualMs,
    simOutageCalls: sims.outage429.calls,
    simOutageVirtualMs: sims.outage429.virtualMs,
  };
  return { metrics, detail: { ...detailBase, finalizePeakMb: fin.peakMb, sims } };
}

// ───────────────────────────── report ─────────────────────────────

export interface TestStats {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  files: number;
  source: string;
}

export interface CoverageStats {
  lines: number;
  statements: number;
  branches: number;
  functions: number;
  source: string;
}

const fmt = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 3 });

export function renderMarkdown(args: {
  node: string;
  machine: string;
  result: BenchResult;
  baseline: Baseline | undefined;
  tests: TestStats | undefined;
  coverage: CoverageStats | undefined;
}): string {
  const { result, baseline } = args;
  const rows = METRIC_KEYS.map((key) => {
    const g = GATES[key];
    const base = baseline?.metrics[key];
    return `| ${g.label} | ${fmt(result.metrics[key])} ${g.unit} | ${g.budget === null ? '—' : `${fmt(g.budget)} ${g.unit}`} | ${base === undefined ? '—' : `${fmt(base)} ${g.unit}`} |`;
  });
  const d = result.detail;
  const lines = [
    '# Hindsight benchmark report',
    '',
    `Generated by \`npm run bench:report\`. Node ${args.node} · ${args.machine}`,
    '',
    '| Measurement | Measured (median) | Budget | Baseline |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    `Workload: ${fmt(d.eligible50k)} eligible issues → ${fmt(d.instances50k)} handoff instances (50k run); ` +
      `25k-issue codec run: ${fmt(d.instances25k)} instances in ${fmt(d.shards25k)} shards, ${fmt(d.totalBytes25k)} bytes total; ` +
      `finalize peak sampled heap ${fmt(d.finalizePeakMb)} MB.`,
    '',
    '## Sync simulation (fake clock, FakeJira)',
    '',
    '| Scenario | Status | Jira calls | 429 responses | Fake-clock time | Queue deliveries |',
    '| --- | --- | --- | --- | --- | --- |',
    ...(['clean', 'latency', 'burst429', 'outage429'] as const).map((s) => {
      const r = d.sims[s];
      return `| ${s} (${fmt(r.issues)} issues) | ${r.status} | ${fmt(r.calls)} | ${fmt(r.rateLimited)} | ${fmt(r.virtualMs / 1000)} s | ${fmt(r.deliveries)} |`;
    }),
    '',
    '## Tests and coverage',
    '',
  ];
  if (args.tests === undefined) {
    lines.push('Test counts: not available (no vitest JSON report found).');
  } else {
    const t = args.tests;
    lines.push(
      `Tests: ${fmt(t.passed)} passed / ${fmt(t.total)} total (${fmt(t.failed)} failed, ${fmt(t.skipped)} skipped) in ${fmt(t.files)} files — from \`${t.source}\`.`,
    );
  }
  lines.push('');
  if (args.coverage === undefined) {
    lines.push('Coverage: not available (no coverage/coverage-summary.json found).');
  } else {
    const c = args.coverage;
    lines.push(
      `Coverage (all included sources): lines ${fmt(c.lines)}% · statements ${fmt(c.statements)}% · branches ${fmt(c.branches)}% · functions ${fmt(c.functions)}% — from \`${c.source}\`.`,
    );
  }
  lines.push('');
  return lines.join('\n');
}
