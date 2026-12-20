/**
 * Resume / recovery (pause end, watchdog, lost pushes): re-pushes EXACTLY the missing chunk work of a run from the
 * persisted plan — never re-processes a finished chunk (markers say which exist), never re-discovers (the partition
 * must stay stable or idempotency would break).
 */
import { decodeBlob } from '../../core/codec';
import { ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import { Keys } from '../keys';
import type { QueueEvent } from '../ports/queue';
import { ChunkMarkerSchema, ChunkRecordSchema, FeedSchema } from '../records';
import { readValidated } from '../store';
import type { Run } from '../records';
import { SYNC } from './env';
import { concurrencyFor, fanOut } from './events';
import { chunkCount, chunkIds, loadPlan, planIds } from './plan';
import { loadProgress, loadRun, saveRun, writeProgress } from './run';
import { scheduleResume } from './pause';

/** Chunk events that still need to run: no part-0 marker, or a marker that "continues" without its next part. */
export async function missingChunkEvents(deps: AppDeps, run: Run): Promise<Result<QueueEvent[]>> {
  if (run.chunkTotal === 0) return ok([]);
  const plan = await loadPlan(deps, run.runId);
  if (!plan.success) return plan;
  const total = Math.min(run.chunkTotal, chunkCount(plan.data));
  const events: QueueEvent[] = [];
  // Decode the plan ONCE: slicing per chunk from a fresh decode is O(chunks × issues) (500 × 25,000 at the cap).
  const decoded = planIds(plan.data);

  let pending = Array.from({ length: total }, (_, n) => ({ n, part: 0 }));
  for (let round = 0; round < SYNC.MAX_CHUNK_PARTS + 1 && pending.length > 0; round++) {
    const got = await deps.storage.getMany(
      pending.map((p) => Keys.chunkDone(run.runId, p.n, p.part)),
    );
    if (!got.success) return got;
    const next: { n: number; part: number }[] = [];
    for (const p of pending) {
      const marker = ChunkMarkerSchema.safeParse(
        got.data.get(Keys.chunkDone(run.runId, p.n, p.part)),
      );
      if (!marker.success) {
        if (p.part === 0) {
          events.push(chunkEvent(run, p.n, 0, chunkIds(plan.data, p.n, decoded)));
        } else {
          // continuation was lost: recover the remaining ids from the previous part's record
          const remaining = await remainingOf(deps, run, p.n, p.part - 1);
          if (remaining.length > 0) events.push(chunkEvent(run, p.n, p.part, remaining));
        }
      } else if (marker.data.c) {
        next.push({ n: p.n, part: p.part + 1 });
      }
    }
    pending = next;
  }
  return ok(events.sort(byChunk));
}

function chunkNo(e: QueueEvent): number {
  return e.body.type === 'chunk' ? e.body.n : -1;
}
function byChunk(a: QueueEvent, b: QueueEvent): number {
  return chunkNo(a) - chunkNo(b);
}

async function remainingOf(deps: AppDeps, run: Run, n: number, part: number): Promise<string[]> {
  const rec = await deps.storage.get<string>(Keys.chunk(run.runId, n, part));
  if (!rec.success || typeof rec.data !== 'string') return [];
  const blob = decodeBlob(rec.data, { compressor: deps.compressor });
  if (!blob.success) return [];
  const parsed = ChunkRecordSchema.safeParse(blob.data);
  return parsed.success ? parsed.data.remaining : [];
}

function chunkEvent(run: Run, n: number, part: number, ids: string[]): QueueEvent {
  return {
    body: { type: 'chunk', runId: run.runId, n, part, projectKey: run.project, ids },
    concurrency: concurrencyFor(run.project),
  };
}

/** Handles a `resume` event: end a rate-limit pause once the quota has reset. Idempotent. */
export async function resumeRun(
  deps: AppDeps,
  ev: { runId: string; projectKey: string },
): Promise<Result<void>> {
  const runR = await loadRun(deps, ev.projectKey, ev.runId);
  if (!runR.success) return runR;
  const run = runR.data;
  if (run?.status === 'processing') return feedNextWave(deps, run);
  if (run?.status !== 'paused_rate_limit') return ok(undefined);

  const now = deps.clock.now();
  if (run.resumeAt !== undefined && now < run.resumeAt) {
    await scheduleResume(deps, run.project, run.runId, run.resumeAt);
    return ok(undefined);
  }
  // The Jira quota is hourly: a run paused on its point budget / quota starts the next window with a fresh meter
  // (otherwise the cumulative `prog.pointsUsed` would keep the budget exhausted and the run could never finish).
  const progress = await loadProgress(deps, run.runId);
  const reset = await writeProgress(
    deps,
    run.runId,
    progress.success ? (progress.data?.chunksDone ?? 0) : 0,
    0,
  );
  if (!reset.success) {
    deps.logger.warn('[sync.resume] could not reset the point meter', {
      runId: run.runId,
      code: reset.error.code,
    });
  }
  return repushAndContinue(deps, run);
}

/** Moves the run back to `processing`, re-pushes missing chunks and (re)starts the finalize poll chain. */
export async function repushAndContinue(deps: AppDeps, run: Run): Promise<Result<void>> {
  const missing = await missingChunkEvents(deps, run);
  if (!missing.success) return missing;
  const processing = await saveRun(deps, {
    ...run,
    status: 'processing',
    ...(run.resumeAt === undefined ? {} : {}),
  });
  if (!processing.success) return processing;
  const finalize: QueueEvent = {
    body: {
      type: 'finalize',
      runId: run.runId,
      projectKey: run.project,
      attempt: 0,
      chain: deps.crypto.randomHex(4),
    },
    delayInSeconds: SYNC.FINALIZE_POLL_SECONDS,
    concurrency: concurrencyFor(run.project),
  };
  const pushed = await fanOut(deps, run, missing.data, [finalize]);
  if (!pushed.success) return pushed;
  deps.logger.info('[sync.resume] run resumed', {
    runId: run.runId,
    repushed: missing.data.length,
  });
  return ok(undefined);
}

/** Pushes the next wave of a fanned-out run (see `fanOut`). Idempotent: chunks that already completed are skipped. */
export async function feedNextWave(deps: AppDeps, run: Run): Promise<Result<void>> {
  const feed = await readValidated(deps.storage, Keys.feed(run.runId), FeedSchema);
  if (!feed.success) return feed;
  if (feed.data === undefined) return ok(undefined);
  const cursor = feed.data.next;
  const missing = await missingChunkEvents(deps, run);
  if (!missing.success) return missing;
  const pending = missing.data.filter((e) => chunkNo(e) >= cursor);
  if (pending.length === 0) return ok(undefined);
  return fanOut(deps, run, pending);
}
