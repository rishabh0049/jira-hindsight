import type { Ms } from '../../core/types';

/** Wall-clock access. `sleep` is on the port so retry/backoff logic is testable with a fake clock. */
export interface ClockPort {
  now(): Ms;
  sleep(ms: number): Promise<void>;
}
