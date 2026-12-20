/**
 * Chunk processor (plan/05 §3.2). One invocation processes ≤ CHUNK_SIZE issues of a run.
 *
 * Properties (each has a fault-injection test):
 *  - IDEMPOTENT: a completed (n, part) has a `cd:` marker; re-delivery acks (FT-01/02/03). Output is deterministic
 *    (sorted ids, `now` = run.watermarkAt, canonical ordering) so duplicate deliveries write identical bytes.
 *  - DEADLINE-AWARE: stops at 80% of the function timeout and chains a continuation part (FT-12). No shared mutable counters.
 *  - RATE-LIMIT-AWARE: quota exhaustion pauses the whole run (FT-07); burst/transient errors use bounded backoff, then
 *    hand the wait to the platform queue (`retry` outcome). A poison chunk (3 failed deliveries) is recorded as dead
 *    and the run continues (`completed_with_errors`).
 *  - PRIVACY: free text is processed in memory by `core` and never leaves this function; only numeric instances,
 *    pseudonymous bulk tokens and counters are persisted (7-day TTL).
 */
import { featureMasksAt, normalizeIssue } from '../../core/changelog';
import { decodeBlob, encodeBlob } from '../../core/codec';
import { computeInstances, countBulkTokens } from '../../core/handoff';
import type { RawComment, RawHistory, RawIssue } from '../../core/raw';
import { buildStageMapper } from '../../core/stages';
import type { DetectContext, Instance, NormalizeContext } from '../../core/types';
import { DAY_MS, HOUR_MS } from '../../shared/vocab';
import type { AppDeps } from '../context';
import { Keys, TTL } from '../keys';
import type { JiraFailure } from '../ports/jira';
import type { SyncOutcome } from '../ports/queue';
import { ChunkMarkerSchema, ChunkRecordSchema } from '../records';
import type { ChunkRecord, Run } from '../records';
import { readValidated } from '../store';
import { PointMeter, estimateChunkPoints } from './budget';
import { toFieldMap, toStoredInstance } from './convert';
import { loadCatalog } from './catalog';
import { Deadline } from './deadline';
import { CHUNK_MAX_BYTES, buildDeadRecord, persistDeadChunk } from './deadChunk';
import { failRun } from './fail';
import { SYNC } from './env';
import { extendLeaseForRun } from './lease';
import { loadProgress, loadRun, writeProgress } from './run';
import { pauseRun } from './pause';
import { CircuitBreaker, backoffDelayMs, callJira } from './retry';
import type { RetryContext } from './retry';
import { loadSalt, makeTokenizers, rngFromCrypto } from './salt';
import { concurrencyFor, pushEvents } from './events';

export interface ChunkEventBody {
  runId: string;
  n: number;
  part: number;
  projectKey: string;
  ids: string[];
}

/** Fields requested from search (free text fields are measured in memory and discarded by core). */
const BASE_FIELDS = [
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
] as const;

const OK: SyncOutcome = { status: 'ok' };

export async function processChunk(
  deps: AppDeps,
  ev: ChunkEventBody,
  retryCount: number,
): Promise<SyncOutcome> {
  try {
    return await processChunkInner(deps, ev, retryCount);
  } catch (e) {
    // Outer guard: unexpected exception. Never leak the message (may contain ticket text).
    deps.logger.error('[sync.chunk] unexpected error', {
      runId: ev.runId,
      n: ev.n,
      part: ev.part,
      retryCount,
      name: e instanceof Error ? e.name : 'unknown',
    });
    return failureOutcome(deps, ev, retryCount, 'UNEXPECTED');
  }
}

async function processChunkInner(
  deps: AppDeps,
  ev: ChunkEventBody,
  retryCount: number,
): Promise<SyncOutcome> {
  const startedAt = deps.clock.now();
  const deadline = Deadline.from(startedAt, SYNC.CONSUMER_TIMEOUT_SECONDS);

  // ── guard 1: the run must exist and be processing ──
  const runR = await loadRun(deps, ev.projectKey, ev.runId);
  if (!runR.success) return transient(deps, ev, retryCount, runR.error.code);
  const run = runR.data;
  if (run === undefined) {
    deps.logger.warn('[sync.chunk] event for unknown run (expired?)', { runId: ev.runId });
    return OK;
  }
  if (run.status !== 'processing') {
    deps.logger.info('[sync.chunk] ignoring event for non-processing run', {
      runId: ev.runId,
      status: run.status,
    });
    return OK;
  }

  // ── guard 2: idempotency ──
  const marker = await readValidated(
    deps.storage,
    Keys.chunkDone(run.runId, ev.n, ev.part),
    ChunkMarkerSchema,
  );
  if (!marker.success) return transient(deps, ev, retryCount, marker.error.code);
  if (marker.data !== undefined) {
    return marker.data.c ? ensureContinuation(deps, run, ev) : OK;
  }

  // ── catalogue + pinned settings ──
  const catalogR = await loadCatalog(deps, run.runId);
  if (!catalogR.success) return transient(deps, ev, retryCount, catalogR.error.code);
  const catalog = catalogR.data;
  if (catalog === undefined) return failureOutcome(deps, ev, retryCount, 'CATALOG_MISSING', run);
  const saltR = await loadSalt(deps);
  if (!saltR.success) return transient(deps, ev, retryCount, saltR.error.code);
  const tok = makeTokenizers(deps, saltR.data);

  const settings = run.settings;
  const mapper = buildStageMapper(catalog.statuses, { statusOverrides: settings.statusOverrides });
  const normCtx: NormalizeContext = {
    fields: toFieldMap(catalog.fieldMap),
    agentAccountIds: new Set(settings.agentAccountIds),
    tokenize: tok.tokenize,
    extraLexicon: settings.extraLexicon,
    projectKey: run.project,
  };
  const detectCtx: DetectContext = {
    stageOf: mapper.resolve,
    excludedResolutions: new Set(settings.excludedResolutions.map((r) => r.toLowerCase())),
    windowMs: settings.windowHours * HOUR_MS,
    now: run.watermarkAt,
    bulkToken: tok.bulkToken,
    lookbackStart: run.watermarkAt - settings.lookbackDays * DAY_MS,
    masksAt: featureMasksAt,
  };

  // ── budget ──
  const progress = await loadProgress(deps, run.runId);
  const usedSoFar = progress.success ? (progress.data?.pointsUsed ?? 0) : 0;
  const meter = new PointMeter(run.pointBudget, usedSoFar);
  const ids = [...ev.ids].sort((a, b) => Number(a) - Number(b));
  if (!meter.canAfford(estimateChunkPoints(ids.length))) {
    await pauseRun(deps, run, 'budget');
    return OK;
  }
  const retry: RetryContext = {
    clock: deps.clock,
    rng: rngFromCrypto(deps),
    breaker: new CircuitBreaker(deps.clock),
    meter,
  };
  const call = { as: 'app', timeoutMs: SYNC.JIRA_TIMEOUT_MS } as const;

  // ── fetch ──
  const fields = [
    ...BASE_FIELDS,
    ...(catalog.fieldMap.acFieldId === undefined ? [] : [catalog.fieldMap.acFieldId]),
    ...catalog.fieldMap.estimateFieldIds,
    ...(catalog.fieldMap.epicLinkFieldId === undefined ? [] : [catalog.fieldMap.epicLinkFieldId]),
  ];
  const searched = await callJira(() => deps.jira.searchIssues({ ids, fields }, call), retry);
  if (!searched.success) return onJiraFailure(deps, run, ev, retryCount, searched.error);
  const changelogs = await callJira(() => deps.jira.fetchChangelogs(ids, call), retry);
  if (!changelogs.success) return onJiraFailure(deps, run, ev, retryCount, changelogs.error);

  const issueById = new Map<string, RawIssue>(searched.data.data.issues.map((i) => [i.id, i]));
  const historyById = changelogs.data.data;

  // ── analyse (pure) ──
  const instances: Instance[] = [];
  const processedIds: string[] = [];
  const unavailableIds: string[] = [];
  const degraded = new Set<string>();
  let remaining: string[] = [];

  for (const [i, id] of ids.entries()) {
    if (deadline.expired(deps.clock.now())) {
      remaining = ids.slice(i);
      break;
    }
    const raw = issueById.get(id);
    if (raw === undefined) {
      unavailableIds.push(id);
      processedIds.push(id);
      continue;
    }
    const histories: readonly RawHistory[] = historyById.get(id) ?? [];
    let norm = normalizeIssue(raw, histories, undefined, normCtx);
    let found = computeInstances(norm, detectCtx);
    if (found.length > 0 && commentsTruncated(raw)) {
      const full = await callJira(() => deps.jira.fetchComments(id, call), retry);
      if (full.success) {
        const comments: readonly RawComment[] = full.data.data;
        norm = normalizeIssue(raw, histories, comments, normCtx);
        found = computeInstances(norm, detectCtx);
      } else if (full.error.kind === 'RATE_LIMIT_QUOTA') {
        return onJiraFailure(deps, run, ev, retryCount, full.error);
      } else {
        degraded.add('clarify');
      }
    }
    instances.push(...found);
    processedIds.push(id);
  }

  // The continuation chain is bounded (the finalizer's completeness scan follows at most MAX_CHUNK_PARTS parts):
  // work still left on the last allowed part is given up as a dead chunk instead of chaining a part nobody scans.
  if (remaining.length > 0 && ev.part + 1 >= SYNC.MAX_CHUNK_PARTS) {
    return failureOutcome(deps, ev, retryCount, 'DEADLINE_NO_PROGRESS', run, true);
  }

  const errors: ChunkRecord['errors'] = [];
  if (unavailableIds.length > 0)
    errors.push({ code: 'ISSUE_UNAVAILABLE', count: unavailableIds.length });
  const record: ChunkRecord = {
    v: 1,
    runId: run.runId,
    n: ev.n,
    part: ev.part,
    processedIds,
    unavailableIds,
    remaining,
    instances: instances.map(toStoredInstance),
    bulkTokens: [...countBulkTokens(instances).entries()].sort(([a], [b]) => a.localeCompare(b)),
    errors,
    degraded: [...degraded].sort(),
    pointsEst: Math.max(0, meter.used - usedSoFar),
  };
  return commitChunk(deps, run, ev, record);
}

/** Atomically persists the chunk record + completion marker, then schedules the continuation / finalize hints. */
async function commitChunk(
  deps: AppDeps,
  run: Run,
  ev: ChunkEventBody,
  record: ChunkRecord,
): Promise<SyncOutcome> {
  const encoded = encodeBlob(record, { compressor: deps.compressor, maxBytes: CHUNK_MAX_BYTES });
  if (!encoded.success) {
    deps.logger.error('[sync.chunk] chunk record could not be encoded', {
      runId: run.runId,
      n: ev.n,
      code: encoded.error.code,
    });
    return failureOutcome(deps, ev, SYNC.POISON_RETRY_COUNT, encoded.error.code, run, true);
  }
  const continues = record.remaining.length > 0;
  const written = await deps.storage.transact([
    {
      type: 'set',
      key: Keys.chunk(run.runId, ev.n, ev.part),
      value: encoded.data,
      ttlSeconds: TTL.chunk,
    },
    {
      type: 'set',
      key: Keys.chunkDone(run.runId, ev.n, ev.part),
      value: { c: continues },
      ttlSeconds: TTL.chunk,
    },
  ]);
  if (!written.success) {
    // Blocking failure (core data write): ask the platform to redeliver.
    deps.logger.warn('[sync.chunk] chunk write failed', {
      runId: run.runId,
      n: ev.n,
      code: written.error.code,
    });
    return { status: 'retry', retryAfterSeconds: 30, reason: 'transient' };
  }

  deps.logger.info('[sync.chunk] processed', {
    runId: run.runId,
    n: ev.n,
    part: ev.part,
    issues: record.processedIds.length,
    instances: record.instances.length,
    remaining: record.remaining.length,
    pointsEst: record.pointsEst,
  });

  // Non-blocking bookkeeping.
  const prog = await loadProgress(deps, run.runId);
  const done = (prog.success ? (prog.data?.chunksDone ?? 0) : 0) + (continues ? 0 : 1);
  const used = (prog.success ? (prog.data?.pointsUsed ?? 0) : 0) + record.pointsEst;
  const wp = await writeProgress(deps, run.runId, done, used);
  if (!wp.success)
    deps.logger.warn('[sync.chunk] progress write failed', {
      runId: run.runId,
      code: wp.error.code,
    });
  const lease = await extendLeaseForRun(deps, run.project, run.runId);
  if (!lease.success)
    deps.logger.warn('[sync.chunk] lease extend failed', {
      runId: run.runId,
      code: lease.error.code,
    });

  if (continues) return pushContinuation(deps, run, ev, record.remaining);
  if (ev.n === run.chunkTotal - 1) {
    // Early completion hint for the common in-order case; one-shot (attempt −1) so it never starts a second poll chain.
    const hint = await pushEvents(deps, [
      { body: { type: 'finalize', runId: run.runId, projectKey: run.project, attempt: -1 } },
    ]);
    if (!hint.success)
      deps.logger.warn('[sync.chunk] finalize hint failed', {
        runId: run.runId,
        code: hint.error.code,
      });
  }
  return OK;
}

async function pushContinuation(
  deps: AppDeps,
  run: Run,
  ev: ChunkEventBody,
  remaining: readonly string[],
): Promise<SyncOutcome> {
  const pushed = await pushEvents(deps, [
    {
      body: {
        type: 'chunk',
        runId: run.runId,
        n: ev.n,
        part: ev.part + 1,
        projectKey: run.project,
        ids: [...remaining],
      },
      concurrency: concurrencyFor(run.project),
    },
  ]);
  if (!pushed.success) {
    deps.logger.warn('[sync.chunk] continuation push failed', {
      runId: run.runId,
      n: ev.n,
      code: pushed.error.code,
    });
    return { status: 'retry', retryAfterSeconds: 30, reason: 'transient' };
  }
  return OK;
}

/** Re-delivered event whose marker says "continues": make sure the continuation was actually pushed. */
async function ensureContinuation(
  deps: AppDeps,
  run: Run,
  ev: ChunkEventBody,
): Promise<SyncOutcome> {
  const next = await readValidated(
    deps.storage,
    Keys.chunkDone(run.runId, ev.n, ev.part + 1),
    ChunkMarkerSchema,
  );
  if (!next.success) return { status: 'retry', retryAfterSeconds: 30, reason: 'transient' };
  if (next.data !== undefined) return OK;
  const rec = await deps.storage.get<string>(Keys.chunk(run.runId, ev.n, ev.part));
  if (!rec.success || typeof rec.data !== 'string')
    return { status: 'retry', retryAfterSeconds: 30, reason: 'transient' };
  const decoded = decodeRecord(deps, rec.data);
  if (decoded === undefined) return OK; // finalizer will report the corrupt chunk
  return pushContinuation(deps, run, ev, decoded.remaining);
}

function decodeRecord(deps: AppDeps, encoded: string): ChunkRecord | undefined {
  const blob = decodeBlob(encoded, { compressor: deps.compressor });
  if (!blob.success) return undefined;
  const parsed = ChunkRecordSchema.safeParse(blob.data);
  return parsed.success ? parsed.data : undefined;
}

function commentsTruncated(raw: RawIssue): boolean {
  const c = raw.fields.comment;
  if (c === null || c === undefined) return false;
  const loaded = c.comments?.length ?? 0;
  return typeof c.total === 'number' && c.total > loaded;
}

// ───────────────────────── failure handling ─────────────────────────

async function onJiraFailure(
  deps: AppDeps,
  run: Run,
  ev: ChunkEventBody,
  retryCount: number,
  f: JiraFailure,
): Promise<SyncOutcome> {
  switch (f.kind) {
    case 'RATE_LIMIT_QUOTA':
      await pauseRun(deps, run, 'quota', f);
      return OK;
    case 'PROJECT_INACCESSIBLE': {
      await failRun(deps, run, 'PROJECT_INACCESSIBLE');
      return OK;
    }
    case 'RATE_LIMIT_BURST':
    case 'TRANSIENT':
      return transient(deps, ev, retryCount, f.kind, run, f.retryAfterSec);
    case 'PERMANENT_ITEM':
    case 'CONTRACT':
      return failureOutcome(deps, ev, SYNC.POISON_RETRY_COUNT, f.kind, run, true);
  }
}

async function transient(
  deps: AppDeps,
  ev: ChunkEventBody,
  retryCount: number,
  code: string,
  run?: Run,
  retryAfterSec?: number,
): Promise<SyncOutcome> {
  if (retryCount >= SYNC.POISON_RETRY_COUNT) return failureOutcome(deps, ev, retryCount, code, run);
  const wait = Math.min(
    900,
    Math.max(5, Math.ceil(backoffDelayMs(retryCount, retryAfterSec, 0.5) / 1000)),
  );
  deps.logger.warn('[sync.chunk] transient failure, requesting platform retry', {
    runId: ev.runId,
    n: ev.n,
    code,
    retryCount,
    waitSec: wait,
  });
  return { status: 'retry', retryAfterSeconds: wait, reason: 'transient' };
}

/**
 * After repeated failures a chunk becomes DEAD: a record is written so the run can complete (as
 * `completed_with_errors`) and its issues keep their previous instances. `force` skips the retry budget check.
 */
async function failureOutcome(
  deps: AppDeps,
  ev: ChunkEventBody,
  retryCount: number,
  code: string,
  run?: Run,
  force = false,
): Promise<SyncOutcome> {
  if (!force && retryCount < SYNC.POISON_RETRY_COUNT) {
    return { status: 'retry', retryAfterSeconds: 30, reason: 'transient' };
  }
  const runId = run?.runId ?? ev.runId;
  const written = await persistDeadChunk(
    deps,
    buildDeadRecord({ runId, n: ev.n, part: ev.part, ids: ev.ids, code }),
  );
  if (!written.success) {
    // A record that can never be written (limit) is given up on; anything else is retried (never a silent loss).
    if (written.error.code === 'STORAGE_LIMIT') {
      deps.logger.error('[sync.chunk] dead chunk record could not be encoded', { runId, n: ev.n });
      return OK;
    }
    deps.logger.error('[sync.chunk] could not persist dead chunk', {
      runId,
      n: ev.n,
      code: written.error.code,
    });
    return { status: 'retry', retryAfterSeconds: 60, reason: 'transient' };
  }
  deps.logger.error('[sync.chunk] chunk marked dead', {
    runId,
    n: ev.n,
    part: ev.part,
    code,
    issues: ev.ids.length,
  });
  return OK;
}
