/**
 * Run-record persistence. The Run record is written ONLY at status transitions by the orchestrator, finalizer,
 * watchdog and resume handler (one logical writer per transition). Chunk handlers never touch it — they write the
 * separate `prog:{runId}` key — so a stale chunk handler can never resurrect a finished run.
 */
import { CONSTANTS } from '../../shared/vocab';
import { fail, failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import { Keys, TTL } from '../keys';
import { ProgressSchema, RunSchema, RunsRingSchema, TERMINAL_RUN_STATUSES } from '../records';
import type { Progress, Run, RunsRing } from '../records';
import { readValidated } from '../store';
import type { TransactOp } from '../ports/storage';

type RunDeps = Pick<AppDeps, 'storage' | 'clock'>;

export async function loadRun(
  deps: Pick<AppDeps, 'storage'>,
  projectKey: string,
  runId: string,
): Promise<Result<Run | undefined>> {
  return readValidated(deps.storage, Keys.run(projectKey, runId), RunSchema);
}

export async function loadRunsRing(
  deps: Pick<AppDeps, 'storage'>,
  projectKey: string,
): Promise<Result<RunsRing>> {
  const r = await readValidated(deps.storage, Keys.runs(projectKey), RunsRingSchema);
  if (!r.success) return r;
  return ok(r.data ?? []);
}

export function isTerminal(run: Pick<Run, 'status'>): boolean {
  return TERMINAL_RUN_STATUSES.has(run.status);
}

export function ringEntry(run: Run): RunsRing[number] {
  const terminal = isTerminal(run);
  return {
    runId: run.runId,
    status: run.status,
    type: run.type,
    at: run.startedAt,
    durationMs: terminal ? Math.max(0, run.updatedAt - run.startedAt) : null,
    coveragePct: terminal ? coveragePct(run) : null,
    pointsUsed: run.pointsUsed,
    errorCount: run.errors.reduce((n, e) => n + e.count, 0),
    ...(run.failureCode === undefined ? {} : { failureCode: run.failureCode }),
  };
}

function coveragePct(run: Run): number {
  if (run.issueTotal <= 0) return 100;
  const lost = Math.min(
    run.issueTotal,
    run.errors.reduce((n, e) => n + e.count, 0),
  );
  return Math.round(((run.issueTotal - lost) / run.issueTotal) * 1000) / 10;
}

/** Ring with `run` upserted at the head, capped at 10. */
export function upsertRing(ring: RunsRing, run: Run): RunsRing {
  const entry = ringEntry(run);
  return [entry, ...ring.filter((e) => e.runId !== run.runId)].slice(0, 10);
}

/** Ops that persist a run + the ring (use inside a larger `transact`, ≤ 25 ops total). */
export function runWriteOps(run: Run, ring: RunsRing): TransactOp[] {
  return [
    { type: 'set', key: Keys.run(run.project, run.runId), value: run, ttlSeconds: TTL.run },
    { type: 'set', key: Keys.runs(run.project), value: upsertRing(ring, run) },
  ];
}

/** Standalone persist of a run + ring (single atomic transact). */
export async function saveRun(deps: RunDeps, run: Run): Promise<Result<Run>> {
  const ring = await loadRunsRing(deps, run.project);
  if (!ring.success) return ring;
  const next: Run = { ...run, updatedAt: deps.clock.now() };
  const written = await deps.storage.transact(runWriteOps(next, ring.data));
  if (!written.success) return written;
  return ok(next);
}

export function mergeErrors(
  a: readonly { code: string; count: number; sample?: string | undefined }[],
  b: readonly { code: string; count: number; sample?: string | undefined }[],
): Run['errors'] {
  const byCode = new Map<string, { code: string; count: number; sample?: string }>();
  for (const e of [...a, ...b]) {
    const cur = byCode.get(e.code);
    if (cur) cur.count += e.count;
    else
      byCode.set(
        e.code,
        e.sample === undefined
          ? { code: e.code, count: e.count }
          : { code: e.code, count: e.count, sample: e.sample },
      );
  }
  return [...byCode.values()]
    .sort((x, y) => y.count - x.count || x.code.localeCompare(y.code))
    .slice(0, CONSTANTS.MAX_RUN_ERRORS);
}

export async function loadProgress(
  deps: Pick<AppDeps, 'storage'>,
  runId: string,
): Promise<Result<Progress | undefined>> {
  return readValidated(deps.storage, Keys.progress(runId), ProgressSchema);
}

/** Best-effort, last-writer-wins progress (display only; the finalizer computes exact numbers). */
export async function writeProgress(
  deps: Pick<AppDeps, 'storage' | 'clock'>,
  runId: string,
  chunksDone: number,
  pointsUsed: number,
): Promise<Result<void>> {
  const p: Progress = { chunksDone, pointsUsed, at: deps.clock.now() };
  return deps.storage.set(Keys.progress(runId), p, { ttlSeconds: TTL.progress });
}

export function missingRun(): Result<never> {
  return failWith('NOT_FOUND', 'Sync run not found.');
}

export function failResult(code: Parameters<typeof failWith>[0], message: string): Result<never> {
  return fail({ code, message, retryable: false });
}
