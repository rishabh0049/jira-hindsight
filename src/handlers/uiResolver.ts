/** Custom UI resolver (`ui-resolver`): one `Defs` function ⇒ one guarded use-case. Principal = `context.accountId` only. */
import { makeResolver } from '@forge/resolver';
import type { Handlers, Request } from '@forge/resolver';
import { USE_CASES } from '../app/queries';
import type { AppDeps } from '../app/context';
import type { DefData, DefName, Defs } from '../shared/defs';
import { failWith } from '../shared/result';
import type { Result } from '../shared/result';
import { getDeps } from './deps';
import { INTERACTIVE_RATE, TokenBucketLimiter } from './rateLimit';

export const UI_RATE = INTERACTIVE_RATE;

export function createUiResolverHandlers(
  deps: AppDeps,
  limiter: TokenBucketLimiter = new TokenBucketLimiter({ ...UI_RATE, now: () => deps.clock.now() }),
): Handlers<Defs> {
  const make =
    <K extends DefName>(name: K) =>
    async (req: Request<unknown>): Promise<Result<DefData<K>>> => {
      try {
        const id: unknown = req.context.accountId;
        const accountId = typeof id === 'string' && id !== '' ? id : undefined;
        const taken = limiter.take(accountId ?? '~anonymous');
        if (!taken.allowed) {
          deps.logger.warn('[ui.rateLimit] throttled', { fn: name });
          return failWith('RATE_LIMITED', 'Too many requests. Please slow down.', {
            details: { retryAfterSec: taken.retryAfterSec },
          });
        }
        return await USE_CASES[name](deps, { accountId }, req.payload);
      } catch (e) {
        deps.logger.error('[ui.resolver] unexpected error', {
          fn: name,
          name: e instanceof Error ? e.name : 'unknown',
        });
        return failWith('INTERNAL', 'Something went wrong. Please try again.', {
          retryable: false,
        });
      }
    };
  return {
    getBootstrap: make('getBootstrap'),
    getOverview: make('getOverview'),
    getEdgeDetail: make('getEdgeDetail'),
    getTrends: make('getTrends'),
    getReplay: make('getReplay'),
    getGuardBrief: make('getGuardBrief'),
    markGuardSeen: make('markGuardSeen'),
    startSync: make('startSync'),
    getSyncStatus: make('getSyncStatus'),
    getRunHistory: make('getRunHistory'),
    saveSettings: make('saveSettings'),
    enableProject: make('enableProject'),
    purgeData: make('purgeData'),
  };
}

type ResolverEntry = ReturnType<typeof makeResolver>;
let resolver: ResolverEntry | undefined;

/** Forge-bound entry (`forge-entry.uiResolver`). */
export const uiResolver: ResolverEntry = async (payload, backend) => {
  resolver ??= makeResolver<Defs>(createUiResolverHandlers(await getDeps()));
  return resolver(payload, backend);
};
