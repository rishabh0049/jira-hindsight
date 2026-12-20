import type { AppDeps } from '../context';
import type { Run } from '../records';
import { releaseLeaseForRun } from './lease';
import { loadRun, saveRun } from './run';

/**
 * Terminal failure: persist `failed` + code, release the lease. The previous snapshot keeps being served.
 * `detail.deadChunks` lists the chunk NUMBERS that never produced a result (observability, no ticket data).
 */
export async function failRun(
  deps: Pick<AppDeps, 'storage' | 'clock' | 'logger'>,
  run: Run,
  code: string,
  detail: Pick<Run, 'deadChunks'> = {},
): Promise<void> {
  const fresh = await loadRun(deps, run.project, run.runId);
  const base = fresh.success && fresh.data !== undefined ? fresh.data : run;
  if (
    base.status === 'completed' ||
    base.status === 'completed_with_errors' ||
    base.status === 'failed'
  ) {
    return;
  }
  const saved = await saveRun(deps, {
    ...base,
    ...detail,
    status: 'failed',
    failureCode: code.slice(0, 64),
  });
  if (!saved.success) {
    deps.logger.error('[sync.fail] could not persist failure', {
      runId: run.runId,
      code: saved.error.code,
    });
  }
  const released = await releaseLeaseForRun(deps, run.project, run.runId);
  if (!released.success) {
    deps.logger.warn('[sync.fail] could not release lease', {
      runId: run.runId,
      code: released.error.code,
    });
  }
  deps.logger.error('[sync.fail] run failed', {
    runId: run.runId,
    project: run.project,
    code,
    ...(detail.deadChunks === undefined ? {} : { deadChunks: detail.deadChunks.slice(0, 20) }),
  });
}
