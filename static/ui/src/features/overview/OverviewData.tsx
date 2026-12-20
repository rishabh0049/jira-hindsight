import { createContext, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { appError, fail, ok } from '@shared/result';
import type { Result } from '@shared/result';
import type { OverviewDTO } from '@shared/defs';
import { useProjectContext } from '@ui/app/ProjectContext';
import { call } from '@ui/lib/bridge';
import { useAsync } from '@ui/lib/useAsync';
import type { AsyncState } from '@ui/lib/useAsync';
import type { TabId } from './runStatus';

export type OverviewGate = 'ready' | 'notEnabled' | 'notSynced';

export interface OverviewDataValue {
  /** Live mode only: whether there is anything to fetch. Sample mode is always `ready`. */
  gate: OverviewGate;
  state: AsyncState<OverviewDTO>;
  navigate: (tab: TabId) => void;
}

const OverviewDataContext = createContext<OverviewDataValue | null>(null);

/**
 * Fetches `getOverview` ONCE for the header chip, the Overview tab and the Handoffs tab. Refetches when the
 * project, the mode or the published snapshot (`manifest.seq`) changes; `ifSeq` makes revalidation cheap.
 */
export function OverviewDataProvider({
  navigate,
  children,
}: {
  navigate: (tab: TabId) => void;
  children: ReactNode;
}) {
  const { projectKey, mode, bootstrap } = useProjectContext();
  const seq = bootstrap.manifest?.seq ?? null;
  const gate: OverviewGate =
    mode === 'sample'
      ? 'ready'
      : !bootstrap.settings.enabled
        ? 'notEnabled'
        : bootstrap.manifest === null
          ? 'notSynced'
          : 'ready';

  const state = useAsync<OverviewDTO>(
    async ({ cached, reason }): Promise<Result<OverviewDTO>> => {
      // An explicit reload (after saving settings, a purge, a retry) always asks for the full document.
      const conditional = cached !== undefined && reason !== 'reload';
      const r = await call('getOverview', {
        projectKey,
        mode,
        ...(conditional ? { ifSeq: cached.seq } : {}),
      });
      if (!r.success) return r;
      if ('notModified' in r.data) {
        return cached === undefined
          ? fail(appError('INTERNAL', 'Unexpected notModified without a cached snapshot.'))
          : ok(cached);
      }
      return ok(r.data);
    },
    [projectKey, mode, seq, gate === 'ready'],
    {
      enabled: gate === 'ready',
      cacheKey: `overview:${projectKey}:${mode}`,
      retry: { attempts: 1 },
    },
  );

  const value = useMemo<OverviewDataValue>(
    () => ({
      gate:
        gate === 'ready' && state.error?.code === 'NOT_SYNCED' && mode === 'live'
          ? 'notSynced'
          : gate,
      state,
      navigate,
    }),
    [gate, state, navigate, mode],
  );
  return <OverviewDataContext.Provider value={value}>{children}</OverviewDataContext.Provider>;
}

export function useOverviewData(): OverviewDataValue {
  const value = useContext(OverviewDataContext);
  if (value === null) throw new Error('useOverviewData must be used inside <OverviewDataProvider>');
  return value;
}
