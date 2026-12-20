import { failWith } from '../../shared/result';
import type { Result } from '../../shared/result';

/** The single failure shape for any unreadable stored value. `reason` is a fixed token (never data). */
export const corrupt = (reason: string): Result<never> =>
  failWith('CORRUPT_BLOCK', 'Stored block is corrupt or unreadable', { details: { reason } });
