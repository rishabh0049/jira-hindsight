import type { DefData, DefName } from '../../shared/defs';
import type { Result } from '../../shared/result';
import {
  enableProject,
  getBootstrap,
  getRunHistory,
  getSyncStatus,
  purgeData,
  saveSettings,
  startSyncCommand,
} from './commands';
import type { Caller, QueryDeps } from './common';
import { getEdgeDetail } from './edge';
import { getGuardBrief, markGuardSeen } from './guard';
import { getOverview } from './overview';
import { getReplay, getTrends } from './trends';

export type { Caller, QueryDeps } from './common';
export { STALE_MS } from './common';
export {
  enableProject,
  getBootstrap,
  getRunHistory,
  getSettingsDTO,
  getSyncStatus,
  purgeData,
  saveSettings,
  startSyncCommand,
} from './commands';
export { getEdgeDetail, getLeakyHandoffs } from './edge';
export type { LeakyDTO, LeakyEdgeDTO } from './edge';
export { getGuardBrief, markGuardSeen } from './guard';
export { getOverview } from './overview';
export { getReplay, getTrends } from './trends';

/** One use-case per `Defs` function: `(deps, caller, rawPayload) → Result`. The resolver table of the UI. */
export type UseCase<K extends DefName> = (
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
) => Promise<Result<DefData<K>>>;

export const USE_CASES: { readonly [K in DefName]: UseCase<K> } = {
  getBootstrap,
  getOverview,
  getEdgeDetail,
  getTrends,
  getReplay,
  getGuardBrief,
  markGuardSeen,
  startSync: startSyncCommand,
  getSyncStatus,
  getRunHistory,
  saveSettings,
  enableProject,
  purgeData,
};
