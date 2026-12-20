/**
 * Daily scheduled trigger body (plan/05 §3.4). It only ENQUEUES `start` events (staggered) so the scheduled
 * invocation stays short; the consumer performs `startSync`. Safe under duplicate scheduler deliveries (the lease
 * answers ALREADY_RUNNING) and skips projects synced recently.
 */
import { HOUR_MS } from '../../shared/vocab';
import { ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import { readManifest } from '../publish/manifest';
import type { QueueEvent } from '../ports/queue';
import { loadEnabledProjects } from '../settings/service';
import { pushEvents } from './events';
import { currentLease, reclaimLeakedLease } from './lease';

const SKIP_IF_SYNCED_WITHIN_MS = 20 * HOUR_MS;

export async function scheduleDailySync(
  deps: AppDeps,
): Promise<Result<{ queued: number; skipped: number }>> {
  const enabled = await loadEnabledProjects(deps);
  if (!enabled.success) return enabled;
  const now = deps.clock.now();
  const events: QueueEvent[] = [];
  let skipped = 0;
  for (const pk of enabled.data) {
    const mf = await readManifest(deps, pk);
    if (
      mf.success &&
      mf.data !== undefined &&
      now - mf.data.computedAt < SKIP_IF_SYNCED_WITHIN_MS
    ) {
      skipped += 1;
      continue;
    }
    const lease = await currentLease(deps, pk);
    if (lease.success && lease.data !== undefined) {
      const leaked = await reclaimLeakedLease(deps, pk, lease.data.runId);
      if (!leaked.success || !leaked.data) {
        skipped += 1;
        continue;
      }
    }
    events.push({
      body: { type: 'start', projectKey: pk, trigger: 'scheduled' },
      delayInSeconds: Math.min(900, events.length * 18),
    });
  }
  const pushed = await pushEvents(deps, events);
  if (!pushed.success) return pushed;
  deps.logger.info('[scheduler.daily] enqueued syncs', { queued: events.length, skipped });
  return ok({ queued: events.length, skipped });
}
