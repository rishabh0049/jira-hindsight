/**
 * Rate-limit pause/resume (FT-07). A quota 429 (or an exhausted run budget) stops ALL work for the run; the run is
 * marked `paused_rate_limit` with `resumeAt`, and a delayed `resume` event re-checks (chained ≤ 900 s hops) until the
 * hourly quota resets, then re-pushes exactly the missing chunks from the persisted plan.
 */
import type { AppDeps } from '../context';
import type { JiraFailure } from '../ports/jira';
import { QUEUE_MAX_DELAY_SECONDS } from '../ports/queue';
import type { Run } from '../records';
import { extendLeaseForRun } from './lease';
import { TTL } from '../keys';
import { loadRun, saveRun } from './run';
import { nextUtcHour, quotaResumeAt } from './retry';
import { pushEvents } from './events';

export async function pauseRun(
  deps: AppDeps,
  run: Run,
  reason: 'quota' | 'budget',
  failure?: JiraFailure,
): Promise<void> {
  const now = deps.clock.now();
  const resumeAt = reason === 'quota' && failure ? quotaResumeAt(now, failure) : nextUtcHour(now);

  // Re-read right before writing: only a still-processing run may be paused (never resurrect/overwrite a transition).
  const fresh = await loadRun(deps, run.project, run.runId);
  const current = fresh.success ? fresh.data : undefined;
  if (current?.status !== 'processing') return;

  const saved = await saveRun(deps, { ...current, status: 'paused_rate_limit', resumeAt });
  if (!saved.success) {
    deps.logger.warn('[sync.pause] could not persist pause', {
      runId: run.runId,
      code: saved.error.code,
    });
    return;
  }
  deps.logger.warn('[sync.pause] run paused', {
    runId: run.runId,
    reason,
    resumeInSec: Math.max(0, Math.round((resumeAt - now) / 1000)),
  });
  // The lease must outlive the pause (resumeAt + a normal lease), or another run could start and race this one.
  const leaseTtl = Math.ceil((resumeAt - now) / 1000) + TTL.lease;
  const extended = await extendLeaseForRun(deps, run.project, run.runId, leaseTtl);
  if (!extended.success) {
    deps.logger.warn('[sync.pause] could not extend lease', {
      runId: run.runId,
      code: extended.error.code,
    });
  }
  await scheduleResume(deps, run.project, run.runId, resumeAt);
}

export async function scheduleResume(
  deps: Pick<AppDeps, 'queue' | 'clock' | 'logger'>,
  projectKey: string,
  runId: string,
  resumeAt: number,
): Promise<void> {
  const delay = Math.min(
    QUEUE_MAX_DELAY_SECONDS,
    Math.max(1, Math.ceil((resumeAt - deps.clock.now()) / 1000)),
  );
  const pushed = await pushEvents(deps, [
    { body: { type: 'resume', runId, projectKey }, delayInSeconds: delay },
  ]);
  if (!pushed.success) {
    // The hourly watchdog also resumes paused runs, so this is recoverable.
    deps.logger.warn('[sync.pause] resume push failed (watchdog will recover)', {
      runId,
      code: pushed.error.code,
    });
  }
}
