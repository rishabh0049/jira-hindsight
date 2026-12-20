/**
 * `createTestApp()` — wires AppDeps with the in-memory fakes (FakeClock, InMemoryStorage, InMemoryQueue, FakeJira over a
 * JiraWorld, FakeCrypto + real gzip, CapturingLogger) and exposes helpers to drive the whole sync pipeline.
 *
 * @example
 * const app = createTestApp({ issues: 300 });
 * await app.enable();
 * const r = await app.sync();           // startSync + drain the queue until idle
 * const snap = await app.snapshot();    // loadSnapshot(agg+guard+replay)
 */
import { handleSyncEvent } from '@/app/sync/consumer';
import { startSync } from '@/app/sync/orchestrator';
import type { StartSyncRequest } from '@/app/sync/orchestrator';
import { enableProject, saveSettings, loadSettings, toSettingsInput } from '@/app/settings/service';
import { loadSnapshot, readManifest } from '@/app/publish/manifest';
import type { AppDeps } from '@/app/context';
import type { SyncEvent, SyncOutcome } from '@/app/ports';
import type { SettingsInput } from '@/shared/schemas';
import type { ProjectSettings } from '@/core/types';
import {
  CapturingLogger,
  FakeClock,
  FakeCrypto,
  FakeJira,
  InMemoryQueue,
  InMemoryStorage,
  JiraWorld,
  realCompressor,
} from '@tests/support/fakes';
import type {
  DeliveryMeta,
  DrainOptions,
  DrainReport,
  FakeJiraOptions,
  GenerateOptions,
  InMemoryQueueOptions,
  InMemoryStorageOptions,
} from '@tests/support/fakes';

import { featureMasksAt, normalizeIssue } from '@/core/changelog';
import { computeAggregates, mergeInstances } from '@/core/aggregate';
import type { AggregateSnapshot } from '@/core/aggregate';
import {
  applyBulkTokens,
  computeInstances,
  countBulkTokens,
  mergeBulkCounts,
} from '@/core/handoff';
import { buildStageMapper } from '@/core/stages';
import type { DetectContext, Instance, NormalizeContext } from '@/core/types';
import { CatalogSchema, RunSchema } from '@/app/records';
import type { Run } from '@/app/records';
import { toFieldMap } from '@/app/sync/convert';
import { loadSalt, makeTokenizers } from '@/app/sync/salt';
import { CONSTANTS, DAY_MS, HOUR_MS } from '@/shared/vocab';
import { Keys } from '@/app/keys';
import { decodeBlob, decodeBlock } from '@/core/codec';

export interface TestAppOptions {
  /** Pre-built world (otherwise a fresh one; generated when `issues > 0`). */
  world?: JiraWorld;
  issues?: number;
  seed?: number;
  generate?: Partial<GenerateOptions>;
  /** Initial virtual time (default `DEFAULT_NOW`). */
  clockStart?: number;
  /** Default true: `sleep` completes instantly (virtual time still passes). */
  autoAdvance?: boolean;
  cryptoSeed?: string;
  storage?: InMemoryStorageOptions;
  queue?: InMemoryQueueOptions;
  jira?: FakeJiraOptions;
  project?: string;
}

export interface TestApp {
  deps: AppDeps;
  clock: FakeClock;
  storage: InMemoryStorage;
  queue: InMemoryQueue;
  jira: FakeJira;
  world: JiraWorld;
  logger: CapturingLogger;
  crypto: FakeCrypto;
  project: string;
  /** The queue consumer used by `drain` (router → handlers). */
  consume: (ev: SyncEvent, meta: DeliveryMeta) => Promise<SyncOutcome>;
  enable: () => Promise<ProjectSettings>;
  /** Saves settings (current version) with `patch` applied on top of current values. */
  changeSettings: (patch: Partial<SettingsInput>) => Promise<ProjectSettings>;
  start: (req?: Partial<StartSyncRequest>) => ReturnType<typeof startSync>;
  drain: (opts?: DrainOptions) => Promise<DrainReport>;
  /** startSync + drain until idle. Returns the runId (throws if start failed). */
  sync: (req?: Partial<StartSyncRequest>, opts?: DrainOptions) => Promise<string>;
  manifest: () => Promise<Awaited<ReturnType<typeof readManifest>>>;
  snapshot: () => ReturnType<typeof loadSnapshot>;
  /** All storage entries (key → value). */
  dump: () => Record<string, unknown>;
}

export function createTestApp(o: TestAppOptions = {}): TestApp {
  const clock = new FakeClock({
    autoAdvance: o.autoAdvance ?? true,
    ...(o.clockStart === undefined ? {} : { start: o.clockStart }),
  });
  const world = o.world ?? new JiraWorld();
  if (o.world === undefined && (o.issues ?? 0) > 0) {
    world.generate({ seed: o.seed ?? 7, issues: o.issues ?? 0, ...o.generate });
  }
  const project = o.project ?? 'PK';
  const storage = new InMemoryStorage({ clock, ...o.storage });
  const queue = new InMemoryQueue({ clock, ...o.queue });
  const jira = new FakeJira(world, { clock, ...o.jira });
  const logger = new CapturingLogger();
  const crypto = new FakeCrypto(o.cryptoSeed === undefined ? {} : { seed: o.cryptoSeed });
  const deps: AppDeps = {
    storage,
    queue,
    jira,
    clock,
    logger,
    crypto,
    compressor: realCompressor,
  };
  const consume = async (ev: SyncEvent, meta: DeliveryMeta): Promise<SyncOutcome> =>
    handleSyncEvent(deps, ev, { retryCount: meta.retryCount });
  const drain = (opts?: DrainOptions): Promise<DrainReport> => queue.drain(consume, opts);
  const start: TestApp['start'] = (req) =>
    startSync(deps, { projectKey: project, trigger: 'manual', ...req });
  return {
    deps,
    clock,
    storage,
    queue,
    jira,
    world,
    logger,
    crypto,
    project,
    consume,
    drain,
    start,
    enable: async () => {
      const r = await enableProject(deps, project);
      if (!r.success) throw new Error(`enable failed: ${r.error.code}`);
      return r.data;
    },
    changeSettings: async (patch) => {
      const cur = await loadSettings(deps, project);
      if (!cur.success) throw new Error(cur.error.code);
      const r = await saveSettings(deps, project, cur.data.version, {
        ...toSettingsInput(cur.data),
        ...patch,
      });
      if (!r.success) throw new Error(`save failed: ${r.error.code}`);
      return r.data;
    },
    sync: async (req, opts) => {
      const r = await start(req);
      if (!r.success) throw new Error(`startSync failed: ${r.error.code}`);
      await drain(opts);
      return r.data.runId;
    },
    manifest: () => readManifest(deps, project),
    snapshot: () => loadSnapshot(deps, project, { agg: true, guard: true, replay: true }),
    dump: () => storage.dump(),
  };
}

// ───────────────────────── differential helper ─────────────────────────

/**
 * Re-implements the chunk pipeline directly over the world (no chunking, no storage round-trip of instances) using
 * the CORE only, and returns the aggregate snapshot the app should have published for `runId`.
 */
export async function directAggregate(
  app: TestApp,
  runId: string,
): Promise<{ agg: AggregateSnapshot; instances: Instance[] }> {
  const runRaw = app.storage.dump()[Keys.run(app.project, runId)];
  const run = RunSchema.parse(runRaw);
  const catalog = CatalogSchema.parse(app.storage.dump()[Keys.catalog(runId)]);
  const salt = await loadSalt(app.deps);
  if (!salt.success) throw new Error('salt');
  const tok = makeTokenizers(app.deps, salt.data);
  const s = run.settings;
  const mapper = buildStageMapper(catalog.statuses, { statusOverrides: s.statusOverrides });
  const normCtx: NormalizeContext = {
    fields: toFieldMap(catalog.fieldMap),
    agentAccountIds: new Set(s.agentAccountIds),
    tokenize: tok.tokenize,
    extraLexicon: s.extraLexicon,
    projectKey: run.project,
  };
  const detectCtx: DetectContext = {
    stageOf: mapper.resolve,
    excludedResolutions: new Set(s.excludedResolutions.map((r) => r.toLowerCase())),
    windowMs: s.windowHours * HOUR_MS,
    now: run.watermarkAt,
    bulkToken: tok.bulkToken,
    lookbackStart: run.watermarkAt - s.lookbackDays * DAY_MS,
    masksAt: featureMasksAt,
  };
  const world = app.world;
  const types = new Set(s.issueTypes);
  const eligible = world
    .issuesIn(app.project)
    .filter((i) => types.has(i.issueType) && i.updated >= run.watermarkAt - s.lookbackDays * DAY_MS)
    .sort((a, b) => Number(a.id) - Number(b.id));
  const all: Instance[] = [];
  const bulkMaps: Map<string, number>[] = [];
  const o = { as: 'app', timeoutMs: 20_000 } as const;
  for (let i = 0; i < eligible.length; i += 50) {
    const ids = eligible.slice(i, i + 50).map((x) => x.id);
    const fields = [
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
      ...(catalog.fieldMap.acFieldId === undefined ? [] : [catalog.fieldMap.acFieldId]),
      ...catalog.fieldMap.estimateFieldIds,
      ...(catalog.fieldMap.epicLinkFieldId === undefined ? [] : [catalog.fieldMap.epicLinkFieldId]),
    ];
    const found = await app.deps.jira.searchIssues({ ids, fields }, o);
    const logs = await app.deps.jira.fetchChangelogs(ids, o);
    if (!found.success || !logs.success) throw new Error('direct fetch failed');
    const chunkInst: Instance[] = [];
    for (const raw of found.data.data.issues) {
      const norm = normalizeIssue(raw, logs.data.data.get(raw.id) ?? [], undefined, normCtx);
      chunkInst.push(...computeInstances(norm, detectCtx));
    }
    bulkMaps.push(countBulkTokens(chunkInst));
    all.push(...chunkInst);
  }
  const marked = applyBulkTokens(all, mergeBulkCounts(bulkMaps), CONSTANTS.BULK_MOVE_N);
  const merged = mergeInstances([], marked, new Set(eligible.map((x) => x.id)), {
    now: run.watermarkAt,
    windowMs: s.windowHours * HOUR_MS,
    lookbackDays: s.lookbackDays,
  });
  const { agg } = computeAggregates(merged, {
    now: run.watermarkAt,
    windowMs: s.windowHours * HOUR_MS,
    lossThreshold: s.lossThreshold,
    lookbackDays: s.lookbackDays,
    installAt: null,
  });
  return { agg, instances: merged };
}

/** All published instances (decoded from the blocks the manifest references). */
export async function publishedInstances(app: TestApp): Promise<Instance[]> {
  const mf = await app.manifest();
  if (!mf.success || mf.data === undefined) return [];
  const out: Instance[] = [];
  for (const [shard, ver] of Object.entries(mf.data.shardVer)) {
    const enc = app.storage.dump()[Keys.block(app.project, Number(shard), ver)];
    if (typeof enc !== 'string') throw new Error(`missing block ${shard}`);
    const d = decodeBlock(enc, { compressor: realCompressor });
    if (!d.success) throw new Error(`corrupt block ${shard}`);
    out.push(...d.data);
  }
  return out.sort((a, b) => Number(a.issueId) - Number(b.issueId) || a.at - b.at);
}

/** Every stored value, with gz+b64 blobs/blocks/chunks decoded to plain JSON text (for privacy scans). */
export function decodedDump(app: TestApp): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(app.storage.dump())) {
    let text = JSON.stringify(v);
    if (typeof v === 'string') {
      const b = decodeBlob(v, { compressor: realCompressor });
      if (b.success) text += JSON.stringify(b.data);
      const blk = decodeBlock(v, { compressor: realCompressor });
      if (blk.success) text += JSON.stringify(blk.data);
    }
    out[k] = text;
  }
  return out;
}

/**
 * The published snapshot content, independent of run ids / wall-clock bookkeeping: manifest (minus runId, computedAt,
 * lastFullAt) + the raw bytes of every key the manifest references.
 */
export async function snapshotContent(app: TestApp): Promise<Record<string, unknown>> {
  const mf = await app.manifest();
  if (!mf.success || mf.data === undefined) throw new Error('no manifest');
  const { runId: _r, computedAt: _c, lastFullAt: _l, ...stable } = mf.data;
  const dump = app.storage.dump();
  const out: Record<string, unknown> = { manifest: stable };
  for (const k of [mf.data.keys.agg, mf.data.keys.gd, mf.data.keys.rp]) out[k] = dump[k];
  for (const [s, v] of Object.entries(mf.data.shardVer)) {
    const k = Keys.block(app.project, Number(s), v);
    out[k] = dump[k];
  }
  return out;
}

export function runRecord(app: TestApp, runId: string): Run {
  return RunSchema.parse(app.storage.dump()[Keys.run(app.project, runId)]);
}
