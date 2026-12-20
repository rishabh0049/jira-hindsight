/**
 * Sync orchestration (plan/05 §3.1): start a run, discover issue ids, persist the chunk plan, fan out chunk events.
 *
 * Guard order (house rule): caller auth/permission → validation → business rules (enabled, not already running).
 * Every failure after the lease is taken releases the lease and records a `failed` run — a failed run NEVER publishes
 * anything, and the previous snapshot keeps being served.
 */
import { CONSTANTS, PROJECT_KEY_RE } from '../../shared/vocab';
import { appError, fail, failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import { readManifest } from '../publish/manifest';
import type { JiraFailure } from '../ports/jira';
import type { QueueEvent } from '../ports/queue';
import type { Run } from '../records';
import { loadSettings, settingsHash, toSettingsRecord } from '../settings/service';
import { PointMeter } from './budget';
import { buildCatalog, saveCatalog } from './catalog';
import { ageHoursSince, buildDiscoverJql, discoverIssueIds } from './discover';
import { SYNC } from './env';
import { concurrencyFor, fanOut } from './events';
import { failRun } from './fail';
import { acquireLease, reclaimLeakedLease } from './lease';
import { encodePlan, partitionIds, savePlan } from './plan';
import { ACTIVE_RUN_STATUSES } from '../records';
import { loadRun, loadRunsRing, saveRun } from './run';
import { CircuitBreaker } from './retry';
import type { RetryContext } from './retry';
import { rngFromCrypto } from './salt';

export type SyncTrigger = 'manual' | 'scheduled' | 'resume';

export interface StartSyncRequest {
  projectKey: string;
  trigger: SyncTrigger;
  /** Force a full resync regardless of snapshot state. */
  forceFull?: boolean;
}

export function retryContextFor(deps: AppDeps, meter: PointMeter): RetryContext {
  return {
    clock: deps.clock,
    rng: rngFromCrypto(deps),
    breaker: new CircuitBreaker(deps.clock),
    meter,
  };
}

export async function startSync(
  deps: AppDeps,
  req: StartSyncRequest,
): Promise<Result<{ runId: string }>> {
  // ── validation ──
  if (!PROJECT_KEY_RE.test(req.projectKey)) {
    return failWith('VALIDATION', 'Invalid project key.', { details: { field: 'projectKey' } });
  }
  const pk = req.projectKey;

  // ── business rules: enabled ──
  const settingsR = await loadSettings(deps, pk);
  if (!settingsR.success) return settingsR;
  const settings = settingsR.data;
  if (!settings.enabled) {
    return failWith('VALIDATION', 'Hindsight is not enabled for this project.');
  }

  // ── decide full vs incremental ──
  const now = deps.clock.now();
  const hash = settingsHash(settings, deps);
  const manifestR = await readManifest(deps, pk);
  const manifest = manifestR.success ? manifestR.data : undefined; // unreadable ⇒ full resync repairs it
  const ring = await loadRunsRing(deps, pk);
  const lastRun = ring.success ? ring.data[0] : undefined;
  const type: Run['type'] =
    req.forceFull === true ||
    manifest === undefined ||
    !manifestR.success ||
    manifest.settingsHash !== hash ||
    manifest.lookbackDays < settings.lookbackDays ||
    now - manifest.lastFullAt > SYNC.FULL_RESYNC_MS ||
    (lastRun?.status === 'failed' && lastRun.failureCode === 'CORRUPT_BLOCK')
      ? 'full'
      : 'incremental';

  // ── lease (one run per project) ──
  const runId = `${now.toString(36)}${deps.crypto.randomHex(4)}`;
  let lease = await acquireLease(deps, pk, runId);
  if (lease.success && !lease.data.acquired && lease.data.holderRunId !== 'unknown') {
    // A lease whose holder already finished is leaked (racing extend after release): reclaim it once.
    const reclaimed = await reclaimLeakedLease(deps, pk, lease.data.holderRunId);
    if (reclaimed.success && reclaimed.data) lease = await acquireLease(deps, pk, runId);
  }
  if (!lease.success) return lease;
  if (!lease.data.acquired) {
    return fail(
      appError('ALREADY_RUNNING', 'A sync is already running for this project.', {
        retryable: false,
        details: { runId: lease.data.holderRunId },
      }),
    );
  }

  // A previous run that is still marked active but lost its lease (crash / expiry) is superseded, not left to race.
  if (lastRun !== undefined && ACTIVE_RUN_STATUSES.has(lastRun.status) && lastRun.runId !== runId) {
    const stale = await loadRun(deps, pk, lastRun.runId);
    if (stale.success && stale.data !== undefined) await failRun(deps, stale.data, 'SUPERSEDED');
  }

  const base: Run = {
    runId,
    project: pk,
    type,
    status: 'queued',
    startedAt: now,
    updatedAt: now,
    settingsHash: hash,
    settings: toSettingsRecord(settings),
    lookbackDays: settings.lookbackDays,
    watermarkAt: now,
    issueTotal: 0,
    chunkTotal: 0,
    chunkDone: 0,
    chunkDead: 0,
    errors: [],
    pointsUsed: 0,
    pointBudget: CONSTANTS.SYNC_POINT_BUDGET,
    degraded: [],
    attempts: { watchdog: 0, finalize: 0 },
  };
  const started = await saveRun(deps, base);
  if (!started.success) {
    await failRun(deps, base, started.error.code);
    return started;
  }

  try {
    // The incremental window starts at the previous run's DISCOVERY watermark (not its publish time): a run that took
    // hours to publish must not leave a gap of never-reprocessed changes. Older snapshots fall back to `computedAt`.
    return await runDiscovery(deps, base, manifest?.watermarkAt ?? manifest?.computedAt);
  } catch (e) {
    deps.logger.error('[sync.start] unexpected error during discovery', {
      runId,
      name: e instanceof Error ? e.name : 'unknown',
    });
    await failRun(deps, base, 'UNEXPECTED');
    return failWith('INTERNAL', 'Could not start the sync.');
  }
}

async function runDiscovery(
  deps: AppDeps,
  base: Run,
  lastWatermarkAt: number | undefined,
): Promise<Result<{ runId: string }>> {
  const settings = base.settings;
  const meter = new PointMeter(base.pointBudget, 0);
  const retry = retryContextFor(deps, meter);

  const discovering: Run = { ...base, status: 'discovering', updatedAt: deps.clock.now() };
  const marked = await saveRun(deps, discovering);
  if (!marked.success) {
    await failRun(deps, discovering, marked.error.code);
    return marked;
  }

  // catalogue (statuses + field map) — once per run
  const catalog = await buildCatalog(deps, retry, discovering.project);
  if (!catalog.success) return abortOnJira(deps, discovering, catalog.error);
  const savedCatalog = await saveCatalog(deps, discovering.runId, catalog.data);
  if (!savedCatalog.success) {
    await failRun(deps, discovering, savedCatalog.error.code);
    return savedCatalog;
  }

  // discovery
  const jql = buildDiscoverJql({
    projectKey: base.project,
    issueTypes: settings.issueTypes,
    type: base.type,
    lookbackDays: settings.lookbackDays,
    ...(base.type === 'incremental' && lastWatermarkAt !== undefined
      ? { ageHours: ageHoursSince(base.watermarkAt, lastWatermarkAt) }
      : {}),
  });
  const discovered = await discoverIssueIds(deps, retry, jql);
  if (!discovered.success) return abortOnJira(deps, base, discovered.error);
  const ids = discovered.data.ids;
  const degraded = discovered.data.capped ? ['capped'] : [];

  // plan + fan-out
  const chunks = partitionIds(ids, CONSTANTS.CHUNK_SIZE);
  if (chunks.length > 0) {
    const planSaved = await savePlan(deps, base.runId, encodePlan(ids, CONSTANTS.CHUNK_SIZE));
    if (!planSaved.success) {
      await failRun(deps, base, planSaved.error.code);
      return planSaved;
    }
  }
  const processing: Run = {
    ...discovering,
    status: 'processing',
    issueTotal: ids.length,
    chunkTotal: chunks.length,
    pointsUsed: meter.used,
    degraded,
  };
  const saved = await saveRun(deps, processing);
  if (!saved.success) {
    await failRun(deps, base, saved.error.code);
    return saved;
  }

  const events: QueueEvent[] = chunks.map((chunkIds, n) => ({
    body: {
      type: 'chunk',
      runId: base.runId,
      n,
      part: 0,
      projectKey: base.project,
      ids: chunkIds,
    },
    concurrency: concurrencyFor(base.project),
  }));
  // The finalize poll chain starts shortly after the first wave is released; zero issues ⇒ finalize immediately.
  const finalize: QueueEvent = {
    body: {
      type: 'finalize',
      runId: base.runId,
      projectKey: base.project,
      attempt: 0,
      chain: deps.crypto.randomHex(4),
    },
    delayInSeconds: chunks.length === 0 ? 0 : SYNC.FINALIZE_POLL_SECONDS,
    concurrency: concurrencyFor(base.project),
  };
  const pushed = await fanOut(deps, base, events, [finalize]);
  if (!pushed.success) {
    // Some chunks may already be queued; the watchdog re-pushes missing ones from the plan, so keep the run alive
    // unless NOTHING could be pushed reliably — a push failure here is retryable by the caller.
    deps.logger.error('[sync.start] queue push failed', {
      runId: base.runId,
      events: events.length,
      code: pushed.error.code,
    });
    await failRun(deps, processing, 'QUEUE_PUSH_FAILED');
    return pushed;
  }
  deps.logger.info('[sync.start] run started', {
    runId: base.runId,
    project: base.project,
    type: base.type,
    issues: ids.length,
    chunks: chunks.length,
    capped: discovered.data.capped,
  });
  return ok({ runId: base.runId });
}

async function abortOnJira(
  deps: AppDeps,
  run: Run,
  f: JiraFailure,
): Promise<Result<{ runId: string }>> {
  switch (f.kind) {
    case 'PROJECT_INACCESSIBLE':
    case 'PERMANENT_ITEM':
      await failRun(deps, run, 'PROJECT_INACCESSIBLE');
      return fail(
        appError(
          'PROJECT_INACCESSIBLE',
          'Hindsight cannot read this project. Add the Hindsight app user to a project role with Browse permission, then sync again.',
          { retryable: false },
        ),
      );
    case 'RATE_LIMIT_QUOTA':
    case 'RATE_LIMIT_BURST':
      await failRun(deps, run, 'RATE_LIMITED');
      return fail(
        appError(
          'RATE_LIMITED',
          'Jira is rate limiting requests. The sync will retry on its next run.',
          {
            retryable: true,
          },
        ),
      );
    case 'TRANSIENT':
      await failRun(deps, run, 'UPSTREAM');
      return fail(appError('UPSTREAM', 'Jira is temporarily unavailable.', { retryable: true }));
    case 'CONTRACT':
      await failRun(deps, run, 'CONTRACT');
      return fail(appError('UPSTREAM', 'Unexpected response from Jira.', { retryable: false }));
  }
}
