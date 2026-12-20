/** Hourly watchdog (`watchdog`): resumes paused runs, frees stuck leases; never throws. */
import type { AppDeps } from '../app/context';
import { runWatchdog } from '../app/sync/watchdog';
import { getDeps } from './deps';

export function createWatchdog(deps: AppDeps): () => Promise<void> {
  return async () => {
    try {
      const r = await runWatchdog(deps);
      if (!r.success) deps.logger.error('[handlers.watchdog] failed', { code: r.error.code });
    } catch (e) {
      deps.logger.error('[handlers.watchdog] unexpected error', {
        name: e instanceof Error ? e.name : 'unknown',
      });
    }
  };
}

/** Forge-bound entry (`forge-entry.watchdog`). */
export async function watchdog(): Promise<void> {
  await createWatchdog(await getDeps())();
}
