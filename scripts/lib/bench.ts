/**
 * Shared measurements for `tests/perf/*` and `scripts/bench.ts` (plan/08 §7). Workloads are deterministic (seeded
 * worlds, fake clock); only wall-clock/heap results vary. Timed regions wrap the pure core only: fixtures (world
 * generation, FakeJira fetches) are built outside them.
 */
import { performance } from 'node:perf_hooks';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { loadSalt, makeTokenizers } from '../../src/app/sync/salt';
import { computeAggregates } from '../../src/core/aggregate';
import type { GuardDigest } from '../../src/core/aggregate';
import {
  buildFieldMap,
  featureMasksAt,
  featureMasksNow,
  normalizeIssue,
} from '../../src/core/changelog';
import { encodeBlock, shardOf } from '../../src/core/codec';
import { buildBrief } from '../../src/core/guard';
import { computeInstances } from '../../src/core/handoff';
import type { RawHistory, RawIssue } from '../../src/core/raw';
import { generateSample } from '../../src/core/sample';
import { buildStageMapper } from '../../src/core/stages';
import { asActorTok } from '../../src/core/types';
import type {
  DetectContext,
  Instance,
  NormalizeContext,
  RealStageId,
  StatusInfo,
} from '../../src/core/types';
import { DAY_MS, HOUR_MS } from '../../src/shared/vocab';
import { realCompressor } from '../../tests/support/fakes';
import { createTestApp, publishedInstances, runRecord } from '../../tests/support/harness';
import type { TestApp } from '../../tests/support/harness';

/** Absolute budgets. NFR-01 for core compute; the rest are plan/08 §7 / brief values. */
export const BUDGETS = {
  core10kMs: 1_500,
  core50kMs: 8_000,
  aggregate250kMs: 3_000,
  maxShardBytes25k: 200 * 1024,
  finalizeHeapMb: 256,
  sampleGenMs: 300,
  guardP95Ms: 5,
} as const;

export const SIM_BUDGETS = {
  /** Faulty run may use at most this multiple of the fault-free call count, plus slack. */
  callRatio: 2.5,
  callSlack: 40,
  /** Fake-clock wall time may exceed the fault-free time by at most this much. */
  timeSlackMs: 20 * 60_000,
} as const;

export function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

export function percentile(xs: readonly number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] ?? 0;
}

export function round(n: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

const ms = (t0: number): number => performance.now() - t0;

// ───────────────────────────── core pipeline fixture ─────────────────────────────

export interface RawChunk {
  raws: RawIssue[];
  logs: Map<string, RawHistory[]>;
}

export interface CoreFixture {
  app: TestApp;
  now: number;
  windowMs: number;
  lossThreshold: number;
  lookbackDays: number;
  ids: string[];
  normCtx: NormalizeContext;
  detectCtx: DetectContext;
  statuses: StatusInfo[];
  fieldMap: NormalizeContext['fields'];
  fetchChunk: (ids: string[]) => Promise<RawChunk>;
}

export const CHUNK = 50;

/** World of `issues` generated issues + the contexts the sync pipeline would build (settings, catalogue, tokenizers). */
export async function buildCoreFixture(issues: number, seed = 7): Promise<CoreFixture> {
  const app = createTestApp({ issues: Math.ceil(issues * 1.15), seed });
  const settings = await app.enable();
  const o = { as: 'app', timeoutMs: 20_000 } as const;
  const [ps, all, fields] = await Promise.all([
    app.deps.jira.getProjectStatuses(app.project, o),
    app.deps.jira.getStatuses(o),
    app.deps.jira.getFields(o),
  ]);
  if (!ps.success || !all.success || !fields.success) throw new Error('catalogue fetch failed');
  const byId = new Map<string, StatusInfo>();
  for (const s of [...all.data.data, ...ps.data.data]) {
    const key = s.statusCategory?.key;
    byId.set(s.id, {
      id: s.id,
      name: s.name,
      category: key === 'new' || key === 'done' ? key : 'indeterminate',
    });
  }
  const statuses = [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id));
  const fm = buildFieldMap(fields.data.data);
  const salt = await loadSalt(app.deps);
  if (!salt.success) throw new Error('salt');
  const tok = makeTokenizers(app.deps, salt.data);
  const mapper = buildStageMapper(statuses, { statusOverrides: settings.statusOverrides });
  const now = app.clock.now();
  const windowMs = settings.windowHours * HOUR_MS;
  const normCtx: NormalizeContext = {
    fields: fm,
    agentAccountIds: new Set(settings.agentAccountIds),
    tokenize: tok.tokenize,
    extraLexicon: settings.extraLexicon,
    projectKey: app.project,
  };
  const detectCtx: DetectContext = {
    stageOf: mapper.resolve,
    excludedResolutions: new Set(settings.excludedResolutions.map((r) => r.toLowerCase())),
    windowMs,
    now,
    bulkToken: tok.bulkToken,
    lookbackStart: now - settings.lookbackDays * DAY_MS,
    masksAt: featureMasksAt,
  };
  const types = new Set(settings.issueTypes);
  const ids = app.world
    .issuesIn(app.project)
    .filter((i) => types.has(i.issueType) && i.updated >= detectCtx.lookbackStart)
    .map((i) => i.id)
    .sort((a, b) => Number(a) - Number(b))
    .slice(0, issues);
  const fieldIds = [
    'issuetype',
    'status',
    'project',
    'created',
    'resolution',
    'assignee',
    'summary',
    'description',
    'components',
    'fixVersions',
    'labels',
    'issuelinks',
    'attachment',
    'parent',
    'comment',
    ...(fm.acFieldId === undefined ? [] : [fm.acFieldId]),
    ...fm.estimateFieldIds,
    ...(fm.epicLinkFieldId === undefined ? [] : [fm.epicLinkFieldId]),
  ];
  const fetchChunk = async (chunkIds: string[]): Promise<RawChunk> => {
    const found = await app.deps.jira.searchIssues({ ids: chunkIds, fields: fieldIds }, o);
    const logs = await app.deps.jira.fetchChangelogs(chunkIds, o);
    if (!found.success || !logs.success) throw new Error('fetch failed');
    return { raws: found.data.data.issues, logs: logs.data.data };
  };
  return {
    app,
    now,
    windowMs,
    lossThreshold: settings.lossThreshold,
    lookbackDays: settings.lookbackDays,
    ids,
    normCtx,
    detectCtx,
    statuses,
    fieldMap: fm,
    fetchChunk,
  };
}

/** Pre-fetches raw chunks once so several iterations only time the core (cheaper than refetching). */
export async function prefetch(fx: CoreFixture): Promise<RawChunk[]> {
  const out: RawChunk[] = [];
  for (let i = 0; i < fx.ids.length; i += CHUNK)
    out.push(await fx.fetchChunk(fx.ids.slice(i, i + CHUNK)));
  return out;
}

export function computeAll(fx: CoreFixture, chunks: readonly RawChunk[]): Instance[] {
  const out: Instance[] = [];
  for (const { raws, logs } of chunks) {
    for (const raw of raws) {
      const norm = normalizeIssue(raw, logs.get(raw.id) ?? [], undefined, fx.normCtx);
      for (const inst of computeInstances(norm, fx.detectCtx)) out.push(inst);
    }
  }
  return out;
}

export function timeCore(
  fx: CoreFixture,
  chunks: readonly RawChunk[],
): { ms: number; instances: number } {
  const t0 = performance.now();
  let instances = 0;
  for (const { raws, logs } of chunks) {
    for (const raw of raws) {
      const norm = normalizeIssue(raw, logs.get(raw.id) ?? [], undefined, fx.normCtx);
      instances += computeInstances(norm, fx.detectCtx).length;
    }
  }
  return { ms: ms(t0), instances };
}

// ───────────────────────────── aggregates / codec ─────────────────────────────

/** Deterministically inflates `base` to exactly `n` instances (distinct issue ids, same shape). */
export function inflate(base: readonly Instance[], n: number): Instance[] {
  if (base.length === 0) throw new Error('inflate: empty base');
  const out: Instance[] = [];
  for (let k = 0; out.length < n; k++) {
    for (const b of base) {
      if (out.length >= n) break;
      out.push(
        k === 0
          ? { ...b }
          : { ...b, issueId: `${b.issueId}${String(k).padStart(3, '0')}` as Instance['issueId'] },
      );
    }
  }
  return out;
}

export function strip(instances: readonly Instance[]): Instance[] {
  return instances.map(({ bk: _bk, ...rest }) => rest);
}

export function aggregateParams(
  fx: Pick<CoreFixture, 'now' | 'windowMs' | 'lossThreshold' | 'lookbackDays'>,
) {
  return {
    now: fx.now,
    windowMs: fx.windowMs,
    lossThreshold: fx.lossThreshold,
    lookbackDays: fx.lookbackDays,
    installAt: null,
  };
}

export function timeAggregates(
  instances: readonly Instance[],
  fx: CoreFixture,
): { ms: number; digest: GuardDigest } {
  const t0 = performance.now();
  const { guard } = computeAggregates(instances, aggregateParams(fx));
  return { ms: ms(t0), digest: guard };
}

export interface CodecStats {
  issues: number;
  instances: number;
  shards: number;
  totalBytes: number;
  maxShardBytes: number;
  bytesPerInstance: number;
  encodeMs: number;
}

/** Shards instances by issue id (as finalize does) and encodes every block with the real gzip compressor. */
export function codecStats(instances: readonly Instance[], issues: number): CodecStats {
  const shards = new Map<number, Instance[]>();
  for (const i of instances) {
    const s = shardOf(i.issueId);
    const arr = shards.get(s);
    if (arr === undefined) shards.set(s, [i]);
    else arr.push(i);
  }
  const t0 = performance.now();
  let total = 0;
  let max = 0;
  for (const [, list] of [...shards].sort((a, b) => a[0] - b[0])) {
    const enc = encodeBlock(list, {
      compressor: realCompressor,
      maxBytes: Number.MAX_SAFE_INTEGER,
    });
    if (!enc.success) throw new Error(`encodeBlock failed: ${enc.error.code}`);
    total += enc.data.length;
    max = Math.max(max, enc.data.length);
  }
  return {
    issues,
    instances: instances.length,
    shards: shards.size,
    totalBytes: total,
    maxShardBytes: max,
    bytesPerInstance: total / Math.max(1, instances.length),
    encodeMs: ms(t0),
  };
}

// ───────────────────────────── sample generator ─────────────────────────────

export function timeSample(now: number): number {
  const t0 = performance.now();
  generateSample(1337, now);
  return ms(t0);
}

// ───────────────────────────── guard path ─────────────────────────────

/** Per-call latencies (ms) of the pure Guard path: mapper + normalizeIssue (current state) + masks + buildBrief. */
export function guardLatencies(
  fx: CoreFixture,
  chunk: RawChunk,
  digest: GuardDigest,
  calls: number,
): number[] {
  const out: number[] = [];
  const stages: (RealStageId | null)[] = ['build', 'review', 'verify', 'release', 'define'];
  const raws = chunk.raws;
  const ctx: NormalizeContext = {
    ...fx.normCtx,
    tokenize: () => asActorTok('guard'),
    extraLexicon: [],
  };
  for (let i = 0; i < calls; i++) {
    const raw = raws[i % raws.length];
    if (raw === undefined) throw new Error('guardLatencies: no issues');
    const t0 = performance.now();
    const mapper = buildStageMapper(fx.statuses, { statusOverrides: {} });
    const cur = raw.fields.status?.id;
    const stage = typeof cur === 'string' ? (mapper.resolve(cur) ?? null) : null;
    const masks = featureMasksNow(normalizeIssue(raw, [], undefined, ctx));
    buildBrief({
      currentStage: stage ?? stages[i % stages.length] ?? null,
      present: masks.present,
      detect: masks.detect,
      digest,
      agentEdgeEnabled: true,
    });
    out.push(ms(t0));
  }
  return out;
}

// ───────────────────────────── finalize memory ─────────────────────────────

let gcFn: (() => void) | undefined;
function gc(): void {
  if (gcFn === undefined) {
    setFlagsFromString('--expose-gc');
    gcFn = runInNewContext('gc') as () => void;
  }
  gcFn();
}

export interface FinalizeMemory {
  issues: number;
  instances: number;
  baselineMb: number;
  peakMb: number;
  deltaMb: number;
  finalizeMs: number;
}

/**
 * Full in-memory sync of `issues` issues; heap is sampled at every storage call made while the finalize event is
 * being handled (`getMany`/`set`/`transact`…), so the delta is (peak sampled heap − heap before finalize, after GC).
 */
export async function measureFinalizeMemory(issues: number, seed = 7): Promise<FinalizeMemory> {
  const app = createTestApp({ issues: Math.ceil(issues * 1.15), seed, jira: { idPageSize: 5000 } });
  await app.enable();
  const mb = (b: number): number => b / (1024 * 1024);
  let inFinalize = false;
  let base = 0;
  let peak = 0;
  let best = { base: 0, peak: 0, ms: 0 };
  const sample = (): void => {
    if (inFinalize) peak = Math.max(peak, process.memoryUsage().heapUsed);
  };
  for (const name of ['get', 'getMany', 'set', 'setIfAbsent', 'delete', 'transact'] as const) {
    const store = app.storage as unknown as Record<string, unknown>;
    const orig = store[name];
    if (typeof orig !== 'function') continue;
    store[name] = async (...args: unknown[]): Promise<unknown> => {
      sample();
      const r: unknown = await (orig as (...a: unknown[]) => Promise<unknown>).apply(
        app.storage,
        args,
      );
      sample();
      return r;
    };
  }
  const baseConsume = app.consume;
  // The finalizer polls (re-queues itself until every chunk reported); the invocation that publishes is the one with
  // the largest heap growth, so keep the maximum over invocations.
  const consume: typeof baseConsume = async (ev, meta) => {
    if (ev.type !== 'finalize') return baseConsume(ev, meta);
    gc();
    base = process.memoryUsage().heapUsed;
    peak = base;
    inFinalize = true;
    const t0 = performance.now();
    try {
      return await baseConsume(ev, meta);
    } finally {
      sample();
      inFinalize = false;
      if (peak - base >= best.peak - best.base) best = { base, peak, ms: ms(t0) };
    }
  };
  const started = await app.start();
  if (!started.success) throw new Error('startSync failed');
  await app.queue.drain(consume, { guard: 100_000 });
  const instances = (await publishedInstances(app)).length;
  return {
    issues,
    instances,
    baselineMb: round(mb(best.base)),
    peakMb: round(mb(best.peak)),
    deltaMb: round(mb(best.peak - best.base)),
    finalizeMs: round(best.ms),
  };
}

// ───────────────────────────── sync simulation (retry storms) ─────────────────────────────

export type SimScenario = 'clean' | 'latency' | 'burst429' | 'outage429';

export interface SimResult {
  scenario: SimScenario;
  issues: number;
  status: string;
  /** Jira calls made by the whole sync (every attempt, including failed ones). */
  calls: number;
  /** Calls answered with an injected 429. */
  rateLimited: number;
  /** Virtual (fake-clock) wall time from start to the drained queue. */
  virtualMs: number;
  deliveries: number;
  outageMs: number;
}

const OUTAGE_MS = 10 * 60_000;

/** Full sync of `issues` issues against FakeJira under one fault profile; everything runs on the fake clock. */
export async function simulateSync(
  scenario: SimScenario,
  issues = 600,
  seed = 11,
): Promise<SimResult> {
  const app = createTestApp({ issues, seed });
  await app.enable();
  const t0 = app.clock.now();
  const chunkCalls = ['searchIssues', 'fetchChangelogs'] as const;
  if (scenario === 'latency') app.jira.latency(1_500);
  let limiter: ReturnType<typeof app.jira.rateLimit> | undefined;
  if (scenario === 'burst429') {
    limiter = app.jira.rateLimit({
      reason: 'jira-burst-based',
      retryAfterSec: 2,
      calls: 25,
      methods: chunkCalls,
    });
  }
  if (scenario === 'outage429') {
    limiter = app.jira.rateLimit({
      reason: 'jira-quota-tenant-based',
      retryAfterSec: 30,
      untilMs: t0 + OUTAGE_MS,
      methods: chunkCalls,
    });
  }
  const started = await app.start();
  if (!started.success) throw new Error('startSync failed');
  const report = await app.drain({ guard: 100_000 });
  const run = runRecord(app, started.data.runId);
  return {
    scenario,
    issues,
    status: run.status,
    calls: app.jira.totalCalls,
    rateLimited: limiter?.hits ?? 0,
    virtualMs: app.clock.now() - t0,
    deliveries: report.deliveries,
    outageMs: scenario === 'outage429' ? OUTAGE_MS : 0,
  };
}
