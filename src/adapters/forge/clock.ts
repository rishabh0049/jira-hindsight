import type { ClockPort } from '../../app/ports';

/** Longest single sleep we honour (Forge invocations cap at 900 s; anything longer is a programming error). */
export const MAX_SLEEP_MS = 900_000;

/** Real wall clock. The only place (with the logger) where time is read directly. */
export function createSystemClock(): ClockPort {
  return {
    now: () => Date.now(),
    sleep: (ms: number) => {
      if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve();
      const bounded = Math.min(Math.ceil(ms), MAX_SLEEP_MS);
      return new Promise<void>((resolve) => {
        setTimeout(resolve, bounded);
      });
    },
  };
}
