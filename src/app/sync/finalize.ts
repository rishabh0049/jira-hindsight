/**
 * Finalizer (plan/05 §3.3): merges all chunk results into a new immutable snapshot and publishes it atomically.
 *
 *   completeness scan (tiny `cd:` markers) → read chunk records → bulk marking → exposure flags → merge with previous
 *   blocks → shard & diff → aggregates → WRITE-AHEAD inventory → write immutable keys → claim + atomic manifest flip
 *   (run record, runs ring and lease release commit in the same transaction) → GC of superseded generations.
 *
 * Idempotent: a duplicate/late finalize for a terminal run is a no-op; a crash at ANY point before the flip leaves the
 * previous snapshot fully intact (readers never see partial state) and only inventory-tracked orphans for GC (FT-04).
 */
import { computeAggregates, mergeInstances } from '../../core/aggregate';
import type { AggregateSnapshot, GuardDigest, ReplayDigest } from '../../core/aggregate';
import { decodeBlock, decodeBlob, encodeBlob, encodeBlock, shardOf } from '../../core/codec';
import { applyBulkTokens, mergeBulkCounts } from '../../core/handoff';
import { buildStageMapper } from '../../core/stages';
import type { Instance } from '../../core/types';
import { CONSTANTS, HOUR_MS } from '../../shared/vocab';
import type { AppError } from '../../shared/result';
import type { AppDeps } from '../context';
import { collectGarbage, recordIntent } from '../publish/gc';
import { claimSeq, publishSnapshot, readManifest } from '../publish/manifest';
import { Keys, TTL } from '../keys';
import type { SyncOutcome } from '../ports/queue';
import type { TransactOp } from '../ports/storage';
import {
  ChunkMarkerSchema,
  ChunkRecordSchema,
  ExposureSchema,
  MAX_DEAD_CHUNKS_LISTED,
  SCHEMA_VERSION,
} from '../records';
import type { ChunkRecord, Run, SnapshotManifest } from '../records';
import { mapLimit, chunk } from '../util/mapLimit';
import { loadCatalog } from './catalog';
import { fromStoredInstance } from './convert';
import { SYNC } from './env';
import { concurrencyFor, pushEvents } from './events';
import { failRun } from './fail';
import { currentLease } from './lease';
import { loadPlan, chunkIds, planIds } from './plan';
import { loadRun, mergeErrors, runWriteOps, loadRunsRing, saveRun } from './run';

export interface FinalizeEventBody {
  runId: string;
  projectKey: string;
  /** −1 = one-shot hint (never re-queues itself); ≥ 0 = polling chain position. */
  attempt: number;
  /** Poll-chain id: hops are claimed so a duplicate delivery cannot fork the chain. */
  chain?: string | undefined;
}

const OK: SyncOutcome = { status: 'ok' };
const BLOCK_PARALLELISM = 6;

export async function finalizeRun(
  deps: AppDeps,
  ev: FinalizeEventBody,
  retryCount: number,
): Promise<SyncOutcome> {
  try {
    return await finalizeInner(deps, ev, retryCount);
  } catch (e) {
    deps.logger.error('[sync.finalize] unexpected error', {
      runId: ev.runId,
      retryCount,
      name: e instanceof Error ? e.name : 'unknown',
    });
    return retryOrFail(deps, ev, retryCount, 'UNEXPECTED');
  }
}

async function finalizeInner(
  deps: AppDeps,
  ev: FinalizeEventBody,
  retryCount: number,
): Promise<SyncOutcome> {
  const runR = await loadRun(deps, ev.projectKey, ev.runId);
  if (!runR.success) return retryOrFail(deps, ev, retryCount, runR.error.code);
  const run = runR.data;
  if (run === undefined) return OK;
  if (run.status !== 'processing' && run.status !== 'finalizing') return OK;

  // ── 1. completeness ──
  const scan = await scanChunks(deps, run);
  if (!scan.success) return retryOrFail(deps, ev, retryCount, scan.error.code, run);
  if (!scan.data.complete) return reschedule(deps, run, ev);

  if (run.status === 'processing') {
    const moved = await saveRun(deps, { ...run, status: 'finalizing' });
    if (!moved.success) return retryOrFail(deps, ev, retryCount, moved.error.code, run);
  }

  // ── 2. chunk records ──
  const loaded = await loadChunkRecords(deps, run, scan.data.parts);
  if (!loaded.success) return retryOrFail(deps, ev, retryCount, loaded.error.code, run);
  const agg = loaded.data;

  // ── 3. previous snapshot ──
  const prevR = await readManifest(deps, run.project);
  // An unreadable manifest can only be replaced by a FULL run (it cannot be merged into); the seq then restarts from
  // the clock so it is larger than any seq a client may have cached.
  const repair = !prevR.success && prevR.error.code === 'NOT_SYNCED' && run.type === 'full';
  if (!prevR.success && !repair) {
    if (prevR.error.code === 'NOT_SYNCED') {
      await failRun(deps, run, 'MANIFEST_CORRUPT');
      return OK;
    }
    return retryOrFail(deps, ev, retryCount, prevR.error.code, run);
  }
  const prev = prevR.success ? prevR.data : undefined;
  const needPrevInstances = prev !== undefined && (run.type === 'incremental' || agg.dead.size > 0);
  const prevBlocks = new Map<number, string>();
  let prevInstances: Instance[] = [];
  if (prev !== undefined && needPrevInstances) {
    const shards = Object.entries(prev.shardVer).map(([s, v]) => ({
      shard: Number(s),
      key: Keys.block(run.project, Number(s), v),
    }));
    const got = await deps.storage.getMany<string>(shards.map((x) => x.key));
    if (!got.success) return retryOrFail(deps, ev, retryCount, got.error.code, run);
    for (const { shard, key } of shards) {
      const encoded = got.data.get(key);
      if (typeof encoded !== 'string') {
        await failRun(deps, run, 'CORRUPT_BLOCK');
        return OK;
      }
      const decoded = decodeBlock(encoded, { compressor: deps.compressor });
      if (!decoded.success) {
        // Incremental merge is impossible: fail loudly; the next sync is forced to be FULL (see orchestrator).
        await failRun(deps, run, 'CORRUPT_BLOCK');
        return OK;
      }
      prevBlocks.set(shard, encoded);
      prevInstances.push(...decoded.data);
    }
  }

  // ── 4. bulk marking + exposure ──
  const totals = mergeBulkCounts(agg.bulkMaps);
  const marked = applyBulkTokens(agg.instances, totals, CONSTANTS.BULK_MOVE_N);
  const exposed = await markExposure(deps, marked);

  // ── 5. merge ──
  const windowMs = run.settings.windowHours * HOUR_MS;
  const prevKept =
    run.type === 'full' ? prevInstances.filter((i) => agg.dead.has(i.issueId)) : prevInstances;
  prevInstances = [];
  const merged = mergeInstances(prevKept, exposed, agg.processed, {
    now: run.watermarkAt,
    windowMs,
    lookbackDays: run.settings.lookbackDays,
  });

  // ── 6. shard & diff ──
  const nextSeq = repair ? Math.max(1, Math.floor(deps.clock.now() / 1000)) : (prev?.seq ?? 0) + 1;
  const byShard = new Map<number, Instance[]>();
  for (const inst of merged) {
    const s = shardOf(inst.issueId, CONSTANTS.SHARDS);
    const list = byShard.get(s);
    if (list) list.push(inst);
    else byShard.set(s, [inst]);
  }
  const shardVer: Record<string, number> = {};
  const writes: { key: string; value: string }[] = [];
  let storageBytes = 0;
  for (const shard of [...byShard.keys()].sort((a, b) => a - b)) {
    const list = byShard.get(shard) ?? [];
    const enc = encodeBlock(list, { compressor: deps.compressor });
    if (!enc.success) {
      await failRun(deps, run, enc.error.code);
      return OK;
    }
    storageBytes += jsonBytes(enc.data);
    const prevVer = prev?.shardVer[String(shard)];
    if (prevVer !== undefined && prevBlocks.get(shard) === enc.data) {
      shardVer[String(shard)] = prevVer; // unchanged: reuse the published block
    } else {
      shardVer[String(shard)] = nextSeq;
      writes.push({ key: Keys.block(run.project, shard, nextSeq), value: enc.data });
    }
  }

  // ── 7. aggregates ──
  const giR = await deps.storage.get<number>(Keys.guardInstall(run.project));
  const installAt = giR.success && typeof giR.data === 'number' ? giR.data : null;
  const computed = computeAggregates(merged, {
    now: run.watermarkAt,
    windowMs,
    lossThreshold: run.settings.lossThreshold,
    lookbackDays: run.settings.lookbackDays,
    installAt,
  });
  const keys = {
    agg: Keys.agg(run.project, nextSeq),
    gd: Keys.guardDigest(run.project, nextSeq),
    rp: Keys.replayDigest(run.project, nextSeq),
  };
  for (const [key, value] of [
    [keys.agg, computed.agg],
    [keys.gd, computed.guard],
    [keys.rp, computed.replay],
  ] as const) {
    const enc = encodeBlob(value satisfies AggregateSnapshot | GuardDigest | ReplayDigest, {
      compressor: deps.compressor,
    });
    if (!enc.success) {
      await failRun(deps, run, enc.error.code);
      return OK;
    }
    storageBytes += jsonBytes(enc.data);
    writes.push({ key, value: enc.data });
  }

  // ── 8. claim the seq, re-validate the run, write-ahead inventory, then immutable keys ──
  // The claim comes FIRST: `blk|agg|gd|rp:{seq}` keys are immutable only if no other run writes the same seq. And a
  // run that was failed (superseded / watchdog / purge) or deleted while we were merging must not write at all.
  const claimed = await claimSeq(deps, run.project, nextSeq, run.runId);
  if (!claimed.success) return retryOrFail(deps, ev, retryCount, claimed.error.code, run);
  const live = await stillActive(deps, run);
  if (!live.success) return retryOrFail(deps, ev, retryCount, live.error.code, run);
  if (!live.data) return OK;
  const intent = await recordIntent(
    deps,
    run.project,
    writes.map((w) => w.key),
  );
  if (!intent.success) {
    if (intent.error.code === 'STORAGE_LIMIT') {
      await failRun(deps, run, 'STORAGE_LIMIT');
      return OK;
    }
    return retryOrFail(deps, ev, retryCount, intent.error.code, run);
  }
  const results = await mapLimit(writes, BLOCK_PARALLELISM, (w) =>
    deps.storage.set(w.key, w.value),
  );
  const failedWrite = results.find((r) => !r.success);
  if (failedWrite !== undefined) {
    if (failedWrite.error.code === 'STORAGE_LIMIT') {
      await failRun(deps, run, 'STORAGE_LIMIT');
      return OK;
    }
    return retryOrFail(deps, ev, retryCount, failedWrite.error.code, run);
  }

  // ── 9. manifest + final run record, committed atomically with the pointer flip ──
  const now = deps.clock.now();
  const catalog = await loadCatalog(deps, run.runId);
  const unmapped =
    catalog.success && catalog.data !== undefined
      ? buildStageMapper(catalog.data.statuses, {
          statusOverrides: run.settings.statusOverrides,
        })
          .unmapped.filter((s) => catalog.data?.projectStatusIds.includes(s.id) ?? false)
          .slice(0, 100)
          .map((s) => ({ id: s.id, name: s.name }))
      : (prev?.unmappedStatuses ?? []);

  const coverage = coverageOf(run, prev, agg);
  // Degradation flags describe the SNAPSHOT, which an incremental run only partially rebuilds: carry the previous
  // ones forward (they clear with the next full sync) so e.g. `capped` can never silently disappear.
  const carried = run.type === 'incremental' && prev !== undefined ? prev.degraded : [];
  const degraded = [...new Set([...carried, ...run.degraded, ...agg.degraded])].sort();
  const next: SnapshotManifest = {
    schemaV: SCHEMA_VERSION,
    seq: nextSeq,
    computedAt: now,
    watermarkAt: run.watermarkAt,
    storageBytes,
    lastFullAt: run.type === 'full' ? now : (prev?.lastFullAt ?? now),
    source: 'live',
    settingsHash: run.settingsHash,
    windowHours: run.settings.windowHours,
    lossThreshold: run.settings.lossThreshold,
    lookbackDays: run.settings.lookbackDays,
    coverage,
    degraded,
    shardVer,
    keys,
    runId: run.runId,
    unmappedStatuses: unmapped,
    capped: degraded.includes('capped'),
  };

  const finalRun: Run = {
    ...run,
    status: agg.dead.size > 0 || agg.corruptChunks > 0 ? 'completed_with_errors' : 'completed',
    updatedAt: now,
    chunkDone: scan.data.parts.length - agg.deadChunks - agg.corruptChunks,
    chunkDead: agg.deadChunks + agg.corruptChunks,
    ...(agg.deadChunkNs.length === 0
      ? {}
      : {
          deadChunks: [...new Set(agg.deadChunkNs)]
            .sort((a, b) => a - b)
            .slice(0, MAX_DEAD_CHUNKS_LISTED),
        }),
    pointsUsed: run.pointsUsed + agg.points,
    errors: mergeErrors(run.errors, agg.errors),
    degraded,
    finalSeq: nextSeq,
  };
  const ringR = await loadRunsRing(deps, run.project);
  if (!ringR.success) return retryOrFail(deps, ev, retryCount, ringR.error.code, run);
  const lease = await currentLease(deps, run.project);
  const extraOps: TransactOp[] = [...runWriteOps(finalRun, ringR.data)];
  if (lease.success && lease.data?.runId === run.runId) {
    extraOps.push({ type: 'delete', key: Keys.lease(run.project) });
  }
  const stillLive = await stillActive(deps, run);
  if (!stillLive.success) return retryOrFail(deps, ev, retryCount, stillLive.error.code, run);
  if (!stillLive.data) return OK;
  const published = await publishSnapshot(deps, {
    projectKey: run.project,
    runId: run.runId,
    prev,
    next,
    extraOps,
    ...(repair ? { repair: true } : {}),
  });
  if (!published.success) {
    if (published.error.code === 'CONCURRENT_PUBLISH') {
      return retryOrFail(deps, ev, retryCount, 'CONCURRENT_PUBLISH', run);
    }
    return retryOrFail(deps, ev, retryCount, published.error.code, run);
  }

  deps.logger.info('[sync.finalize] published', {
    runId: run.runId,
    project: run.project,
    seq: nextSeq,
    type: run.type,
    instances: merged.length,
    chunks: scan.data.parts.length,
    dead: agg.deadChunks,
    deadChunkNs: agg.deadChunkNs.slice(0, 20),
    analyzed: coverage.analyzed,
    eligible: coverage.eligible,
    pointsUsed: agg.points,
    shardsWritten: writes.length,
  });

  // ── 10. GC (non-blocking) ──
  const gc = await collectGarbage(deps, run.project, intent.data, next, prev);
  if (!gc.success) {
    deps.logger.warn('[sync.finalize] gc failed (orphans stay inventoried)', {
      runId: run.runId,
      code: gc.error.code,
    });
  }
  return OK;
}

// ───────────────────────── helpers ─────────────────────────

interface ScanResult {
  complete: boolean;
  /** Every (n, part) marker that exists, in deterministic order. */
  parts: { n: number; part: number }[];
}

/** Cheap completeness probe over tiny `cd:` markers, following continuation chains round by round. */
async function scanChunks(
  deps: AppDeps,
  run: Run,
): Promise<{ success: true; data: ScanResult } | { success: false; error: AppError }> {
  const parts: { n: number; part: number }[] = [];
  let missing = false;
  let pending: { n: number; part: number }[] = Array.from({ length: run.chunkTotal }, (_, n) => ({
    n,
    part: 0,
  }));
  for (let round = 0; round < SYNC.MAX_CHUNK_PARTS + 1 && pending.length > 0; round++) {
    const keys = pending.map((p) => Keys.chunkDone(run.runId, p.n, p.part));
    const got = await deps.storage.getMany<unknown>(keys);
    if (!got.success) return got;
    const next: { n: number; part: number }[] = [];
    for (const p of pending) {
      const raw = got.data.get(Keys.chunkDone(run.runId, p.n, p.part));
      const parsed = ChunkMarkerSchema.safeParse(raw);
      if (!parsed.success) {
        missing = true;
        continue;
      }
      parts.push(p);
      if (parsed.data.c) next.push({ n: p.n, part: p.part + 1 });
    }
    pending = next;
  }
  if (pending.length > 0) missing = true;
  parts.sort((a, b) => a.n - b.n || a.part - b.part);
  return { success: true, data: { complete: !missing, parts } };
}

interface Aggregated {
  instances: Instance[];
  bulkMaps: Map<string, number>[];
  processed: Set<string>;
  dead: Set<string>;
  unavailable: number;
  deadChunks: number;
  corruptChunks: number;
  /** Chunk numbers whose record is dead or unreadable (observability only). */
  deadChunkNs: number[];
  errors: ChunkRecord['errors'];
  degraded: string[];
  points: number;
}

async function loadChunkRecords(
  deps: AppDeps,
  run: Run,
  parts: readonly { n: number; part: number }[],
): Promise<{ success: true; data: Aggregated } | { success: false; error: AppError }> {
  const reads = await mapLimit(parts, 10, async (p) => ({
    p,
    r: await deps.storage.get<string>(Keys.chunk(run.runId, p.n, p.part)),
  }));
  const out: Aggregated = {
    instances: [],
    bulkMaps: [],
    processed: new Set(),
    dead: new Set(),
    unavailable: 0,
    deadChunks: 0,
    corruptChunks: 0,
    deadChunkNs: [],
    errors: [],
    degraded: [],
    points: 0,
  };
  let plan: Awaited<ReturnType<typeof loadPlan>> | undefined;
  let decodedPlan: string[] | undefined;
  for (const { p, r } of reads) {
    if (!r.success) return r;
    const record = typeof r.data === 'string' ? decodeChunk(deps, r.data) : undefined;
    if (record === undefined) {
      // Corrupt / expired chunk: treat its issues as dead (they keep their previous instances).
      out.corruptChunks += 1;
      out.deadChunkNs.push(p.n);
      out.errors.push({ code: 'CHUNK_CORRUPT', count: 1 });
      if (p.part === 0) {
        plan ??= await loadPlan(deps, run.runId);
        if (plan.success) {
          decodedPlan ??= planIds(plan.data);
          for (const id of chunkIds(plan.data, p.n, decodedPlan)) out.dead.add(id);
        }
      }
      continue;
    }
    if (record.dead !== undefined) {
      out.deadChunks += 1;
      out.deadChunkNs.push(p.n);
      for (const id of record.dead.ids) out.dead.add(id);
      out.errors.push(...record.errors);
      continue;
    }
    for (const id of record.processedIds) out.processed.add(id);
    out.unavailable += record.unavailableIds.length;
    out.instances.push(...record.instances.map(fromStoredInstance));
    out.bulkMaps.push(new Map(record.bulkTokens));
    out.errors.push(...record.errors);
    out.degraded.push(...record.degraded);
    out.points += record.pointsEst;
  }
  return { success: true, data: out };
}

function decodeChunk(deps: AppDeps, encoded: string): ChunkRecord | undefined {
  const blob = decodeBlob(encoded, { compressor: deps.compressor });
  if (!blob.success) return undefined;
  const parsed = ChunkRecordSchema.safeParse(blob.data);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Sets `exposed` where the Guard had been shown for the issue BEFORE the handoff (`firstSeen ≤ at`). Non-blocking:
 * any failure only means fewer exposed flags (logged), never a failed sync.
 */
async function markExposure(deps: AppDeps, instances: readonly Instance[]): Promise<Instance[]> {
  const ids = [...new Set(instances.map((i) => i.issueId))];
  const firstSeen = new Map<string, number>();
  for (const batch of chunk(ids, 100)) {
    const got = await deps.storage.getMany<unknown>(batch.map((id) => Keys.exposure(id)));
    if (!got.success) {
      deps.logger.warn('[sync.finalize] exposure lookup failed', { code: got.error.code });
      return [...instances];
    }
    for (const id of batch) {
      const parsed = ExposureSchema.safeParse(got.data.get(Keys.exposure(id)));
      if (parsed.success) firstSeen.set(id, parsed.data.firstSeen);
    }
  }
  return instances.map((i) => {
    const seen = firstSeen.get(i.issueId);
    return seen !== undefined && seen <= i.at && !i.exposed ? { ...i, exposed: true } : i;
  });
}

/** Bytes of a stored string value as KVS counts them (JSON text: quotes + UTF-8; blobs are base64 ⇒ ASCII). */
function jsonBytes(value: string): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/**
 * Snapshot coverage. A FULL run (or the first snapshot) measures exactly what it analysed. An INCREMENTAL run only
 * re-reads the issues that changed, so its own counters ("12 of 12") say nothing about the snapshot: the totals of the
 * previous snapshot are carried forward, reduced by this run's failures (pessimistic: never over-claims) and raised if
 * this run saw more than the carried totals. The next full sync (≤ 7 days) re-measures exactly.
 */
function coverageOf(
  run: Run,
  prev: SnapshotManifest | undefined,
  agg: Aggregated,
): SnapshotManifest['coverage'] {
  const analyzedNow = agg.processed.size - agg.unavailable;
  const eligibleNow = Math.max(run.issueTotal, agg.processed.size + agg.dead.size);
  let analyzed = analyzedNow;
  let eligible = eligibleNow;
  if (run.type === 'incremental' && prev !== undefined) {
    const failed = agg.dead.size + agg.unavailable;
    eligible = Math.max(prev.coverage.eligible, eligibleNow);
    analyzed = Math.min(eligible, Math.max(prev.coverage.analyzed - failed, analyzedNow, 0));
  }
  return {
    analyzed,
    eligible,
    pct: eligible === 0 ? 100 : Math.round((analyzed / eligible) * 1000) / 10,
  };
}

/**
 * Re-reads the run right before a commit point. `false` ⇒ the run was failed (superseded, watchdog, purge) or deleted
 * since this finalizer loaded it, so it must stop without writing. Narrows (cannot close — KVS has no conditional
 * write) the window in which a zombie finalizer could publish over a newer state.
 */
async function stillActive(
  deps: AppDeps,
  run: Run,
): Promise<{ success: true; data: boolean } | { success: false; error: AppError }> {
  const fresh = await loadRun(deps, run.project, run.runId);
  if (!fresh.success) return fresh;
  const active =
    fresh.data !== undefined &&
    (fresh.data.status === 'processing' || fresh.data.status === 'finalizing');
  if (!active) {
    deps.logger.warn('[sync.finalize] run is no longer active; aborting without publishing', {
      runId: run.runId,
      status: fresh.data?.status ?? 'deleted',
    });
  }
  return { success: true, data: active };
}

async function reschedule(deps: AppDeps, run: Run, ev: FinalizeEventBody): Promise<SyncOutcome> {
  if (ev.attempt < 0) return OK; // one-shot hint
  if (ev.attempt >= SYNC.FINALIZE_MAX_ATTEMPTS) {
    deps.logger.warn('[sync.finalize] gave up polling; watchdog takes over', { runId: run.runId });
    return OK;
  }
  const nextAttempt = ev.attempt + 1;
  let hopKey: string | undefined;
  if (ev.chain !== undefined) {
    // At-least-once delivery: every duplicate of THIS hop would otherwise schedule its own next hop and the chain
    // would multiply (exponentially, one full marker scan per hop). Exactly one delivery wins the right to continue.
    hopKey = Keys.finalizeHop(run.runId, ev.chain, nextAttempt);
    const claim = await deps.storage.setIfAbsent(hopKey, 1, { ttlSeconds: TTL.finalizeHop });
    if (!claim.success) {
      return {
        status: 'retry',
        retryAfterSeconds: SYNC.FINALIZE_POLL_SECONDS,
        reason: 'transient',
      };
    }
    if (!claim.data) return OK; // a duplicate of this hop already continued the chain
  }
  const pushed = await pushEvents(deps, [
    {
      body: {
        type: 'finalize',
        runId: run.runId,
        projectKey: run.project,
        attempt: nextAttempt,
        ...(ev.chain === undefined ? {} : { chain: ev.chain }),
      },
      delayInSeconds: SYNC.FINALIZE_POLL_SECONDS,
      concurrency: concurrencyFor(run.project),
    },
  ]);
  if (!pushed.success) {
    // release the hop so the redelivered event can continue the chain
    if (hopKey !== undefined) await deps.storage.delete(hopKey);
    return { status: 'retry', retryAfterSeconds: SYNC.FINALIZE_POLL_SECONDS, reason: 'transient' };
  }
  return OK;
}

async function retryOrFail(
  deps: AppDeps,
  ev: FinalizeEventBody,
  retryCount: number,
  code: string,
  run?: Run,
): Promise<SyncOutcome> {
  if (retryCount < SYNC.POISON_RETRY_COUNT) {
    deps.logger.warn('[sync.finalize] transient failure, requesting platform retry', {
      runId: ev.runId,
      code,
      retryCount,
    });
    return { status: 'retry', retryAfterSeconds: 30, reason: 'transient' };
  }
  let target = run;
  if (target === undefined) {
    const loaded = await loadRun(deps, ev.projectKey, ev.runId);
    target = loaded.success ? loaded.data : undefined;
  }
  if (target !== undefined) await failRun(deps, target, code);
  return OK;
}
