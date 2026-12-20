/** Run record → DTOs, merging the best-effort `prog:` progress counters into active runs. */
import type { RunDTO, RunSummaryDTO } from '../../shared/defs';
import { ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { Run, RunsRing } from '../records';
import { isTerminal, loadProgress, loadRun, loadRunsRing } from '../sync/run';
import type { QueryDeps } from './common';

export function runDto(
  run: Run,
  progressChunks: number | null,
  progressPoints: number | null,
): RunDTO {
  return {
    runId: run.runId,
    type: run.type,
    status: run.status,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    issueTotal: run.issueTotal,
    chunkTotal: run.chunkTotal,
    chunkDone: Math.max(run.chunkDone, progressChunks ?? 0),
    chunkDead: run.chunkDead,
    pointsUsed: Math.max(run.pointsUsed, progressPoints ?? 0),
    pointBudget: run.pointBudget,
    ...(run.resumeAt === undefined ? {} : { resumeAt: run.resumeAt }),
    degraded: [...run.degraded],
    errors: run.errors.map((e) => ({ code: e.code, count: e.count })),
    ...(run.finalSeq === undefined ? {} : { finalSeq: run.finalSeq }),
  };
}

/** Latest run (head of the ring) or null. `chunkDone` is best-effort: progress read failures are ignored. */
export async function loadLatestRunDto(
  deps: QueryDeps,
  projectKey: string,
): Promise<Result<RunDTO | null>> {
  const ring = await loadRunsRing(deps, projectKey);
  if (!ring.success) return ring;
  const head = ring.data[0];
  if (head === undefined) return ok(null);
  const run = await loadRun(deps, projectKey, head.runId);
  if (!run.success) return run;
  if (run.data === undefined) return ok(null);
  let chunks: number | null = null;
  let points: number | null = null;
  if (!isTerminal(run.data)) {
    const prog = await loadProgress(deps, run.data.runId);
    if (prog.success && prog.data !== undefined) {
      chunks = prog.data.chunksDone;
      points = prog.data.pointsUsed;
    } else if (!prog.success) {
      deps.logger.warn('[queries.runs] progress unavailable', { code: prog.error.code });
    }
  }
  return ok(runDto(run.data, chunks, points));
}

export function summaryDto(e: RunsRing[number]): RunSummaryDTO {
  return {
    runId: e.runId,
    status: e.status,
    type: e.type,
    at: e.at,
    durationMs: e.durationMs,
    coveragePct: e.coveragePct,
    pointsUsed: e.pointsUsed,
    errorCount: e.errorCount,
  };
}
