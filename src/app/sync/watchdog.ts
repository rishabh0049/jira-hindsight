/**
 * Hourly watchdog (plan/05 §3.5): recovers stuck runs and paused runs whose resume event was lost.
 *  - paused_rate_limit & resumeAt reached → resume
 *  - discovering/processing/finalizing with no progress for 30 min → re-push missing chunks (≤ 2 attempts); then the
 *    chunks that STILL never reported are closed as dead (`CHUNK_STUCK`) so the run completes `completed_with_errors`
 *    (previous instances of their issues are kept) — or, if NO chunk ever completed, the run is failed(STUCK) with the
 *    chunk numbers recorded on the run. Either way a stuck chunk is bounded and observable, never a hang.
 *  - terminal run still holding the lease → release
 * Idempotent and safe to run concurrently with live handlers (each action re-checks state).
 */
import { ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import { loadEnabledProjects } from '../settings/service';
import { SYNC } from './env';
import { failRun } from './fail';
import { currentLease, releaseLeaseForRun } from './lease';
import { isTerminal, loadProgress, loadRun, loadRunsRing, saveRun } from './run';
import { buildDeadRecord, persistDeadChunk } from './deadChunk';
import { concurrencyFor, pushEvents } from './events';
import { missingChunkEvents, repushAndContinue, resumeRun } from './resume';
import { MAX_DEAD_CHUNKS_LISTED } from '../records';
import type { Run } from '../records';
import { Keys } from '../keys';

export interface WatchdogReport {
  projects: number;
  resumed: number;
  repushed: number;
  failed: number;
  /** Chunks closed as dead after the re-push budget was spent (the run then completes with errors). */
  deadMarked: number;
  leasesFreed: number;
}

export async function runWatchdog(deps: AppDeps): Promise<Result<WatchdogReport>> {
  const enabled = await loadEnabledProjects(deps);
  if (!enabled.success) return enabled;
  const report: WatchdogReport = {
    projects: enabled.data.length,
    resumed: 0,
    repushed: 0,
    failed: 0,
    deadMarked: 0,
    leasesFreed: 0,
  };
  for (const pk of enabled.data) {
    try {
      await inspectProject(deps, pk, report);
    } catch (e) {
      deps.logger.error('[watchdog] project inspection failed', {
        project: pk,
        name: e instanceof Error ? e.name : 'unknown',
      });
    }
  }
  deps.logger.info('[watchdog] done', { ...report });
  return ok(report);
}

async function inspectProject(deps: AppDeps, pk: string, report: WatchdogReport): Promise<void> {
  const ring = await loadRunsRing(deps, pk);
  if (!ring.success) return;
  const head = ring.data[0];
  const lease = await currentLease(deps, pk);

  if (head === undefined) return;
  const runR = await loadRun(deps, pk, head.runId);
  if (!runR.success || runR.data === undefined) return;
  const run = runR.data;
  const now = deps.clock.now();

  const terminal =
    run.status === 'completed' || run.status === 'completed_with_errors' || run.status === 'failed';
  if (terminal) {
    if (lease.success && lease.data?.runId === run.runId) {
      const freed = await releaseLeaseForRun(deps, pk, run.runId);
      if (freed.success && freed.data) report.leasesFreed += 1;
    }
    return;
  }

  if (run.status === 'paused_rate_limit') {
    if (run.resumeAt !== undefined && now >= run.resumeAt) {
      const r = await resumeRun(deps, { runId: run.runId, projectKey: pk });
      if (r.success) report.resumed += 1;
    }
    return;
  }

  // discovering | processing | finalizing | queued — stuck?
  const progress = await loadProgress(deps, run.runId);
  const lastActivity = Math.max(run.updatedAt, progress.success ? (progress.data?.at ?? 0) : 0);
  if (now - lastActivity <= SYNC.STALE_RUN_MS) return;

  if (run.status === 'discovering' || run.status === 'queued') {
    await failRun(deps, run, 'STUCK');
    report.failed += 1;
    return;
  }
  if (run.attempts.watchdog >= SYNC.WATCHDOG_MAX_REPUSH) {
    await settleExhaustedRun(deps, run, report);
    return;
  }
  // Re-read right before writing: a run that finished (or made progress) since we looked must never be overwritten
  // with this stale copy (that would resurrect a completed run).
  const fresh = await loadRun(deps, pk, run.runId);
  if (!fresh.success || fresh.data === undefined) return;
  if (isTerminal(fresh.data) || fresh.data.updatedAt !== run.updatedAt) return;
  const bumped = await saveRun(deps, {
    ...fresh.data,
    attempts: { ...fresh.data.attempts, watchdog: fresh.data.attempts.watchdog + 1 },
  });
  if (!bumped.success) return;
  const r = await repushAndContinue(deps, bumped.data);
  if (r.success) report.repushed += 1;
}

/**
 * The re-push budget is spent and the run is still not complete. Bound the outcome:
 *  - no chunk finished at all (or the plan is gone) ⇒ `failed(STUCK)`, chunk numbers recorded, snapshot untouched;
 *  - some chunks finished ⇒ the missing ones become dead chunks (`CHUNK_STUCK`) and a finalize is pushed, so one
 *    poison chunk costs coverage instead of the whole sync.
 */
async function settleExhaustedRun(deps: AppDeps, run: Run, report: WatchdogReport): Promise<void> {
  const missing = await missingChunkEvents(deps, run);
  if (!missing.success) {
    if (missing.error.code === 'NOT_FOUND') {
      // The chunk plan expired: the missing work cannot be reconstructed.
      await failRun(deps, run, 'STUCK');
      report.failed += 1;
      return;
    }
    deps.logger.warn('[watchdog] could not inspect missing chunks (next sweep retries)', {
      runId: run.runId,
      code: missing.error.code,
    });
    return;
  }
  const pending = missing.data.flatMap((e) => (e.body.type === 'chunk' ? [e.body] : []));
  const chunkNumbers = [...new Set(pending.map((b) => b.n))].sort((a, b) => a - b);
  const firstPartsMissing = pending.filter((b) => b.part === 0).length;
  const anyChunkCompleted = run.chunkTotal - firstPartsMissing > 0;
  if (pending.length === 0 || !anyChunkCompleted) {
    await failRun(deps, run, 'STUCK', {
      deadChunks: chunkNumbers.slice(0, MAX_DEAD_CHUNKS_LISTED),
    });
    report.failed += 1;
    return;
  }

  for (const b of pending) {
    // a late real result wins: only close chunks that still have no marker
    const marker = await deps.storage.get(Keys.chunkDone(run.runId, b.n, b.part));
    if (!marker.success) {
      deps.logger.warn('[watchdog] marker probe failed (next sweep retries)', {
        runId: run.runId,
        code: marker.error.code,
      });
      return;
    }
    if (marker.data !== undefined) continue;
    const written = await persistDeadChunk(
      deps,
      buildDeadRecord({ runId: run.runId, n: b.n, part: b.part, ids: b.ids, code: 'STUCK' }),
    );
    if (!written.success) {
      deps.logger.warn('[watchdog] could not close a stuck chunk (next sweep retries)', {
        runId: run.runId,
        n: b.n,
        code: written.error.code,
      });
      return;
    }
    report.deadMarked += 1;
  }
  deps.logger.error('[watchdog] stuck chunks closed as dead', {
    runId: run.runId,
    chunks: chunkNumbers.slice(0, 20),
    count: chunkNumbers.length,
  });
  const pushed = await pushEvents(deps, [
    {
      body: {
        type: 'finalize',
        runId: run.runId,
        projectKey: run.project,
        attempt: 0,
        chain: deps.crypto.randomHex(4),
      },
      concurrency: concurrencyFor(run.project),
    },
  ]);
  if (!pushed.success) {
    deps.logger.warn('[watchdog] finalize push failed (next sweep retries)', {
      runId: run.runId,
      code: pushed.error.code,
    });
  }
}
