/** Daily scheduled trigger (`scheduled-sync`): enqueues staggered `start` events; never throws. */
import type { AppDeps } from '../app/context';
import { scheduleDailySync } from '../app/sync/scheduler';
import { getDeps } from './deps';

export function createScheduledSync(deps: AppDeps): () => Promise<void> {
  return async () => {
    try {
      const r = await scheduleDailySync(deps);
      if (!r.success) deps.logger.error('[handlers.scheduledSync] failed', { code: r.error.code });
    } catch (e) {
      deps.logger.error('[handlers.scheduledSync] unexpected error', {
        name: e instanceof Error ? e.name : 'unknown',
      });
    }
  };
}

/** Forge-bound entry (`forge-entry.scheduledSync`). */
export async function scheduledSync(): Promise<void> {
  await createScheduledSync(await getDeps())();
}
