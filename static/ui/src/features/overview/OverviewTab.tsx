import type { OverviewDTO } from '@shared/defs';
import type { ReactNode } from 'react';
import { EdgeDrawer } from '../edge/EdgeDrawer';
import { FlowMap } from '../flowmap/FlowMap';
import { useProjectContext } from '@ui/app/ProjectContext';
import { Banner } from '@ui/components/Banner';
import { Button } from '@ui/components/Button';
import { EmptyState } from '@ui/components/EmptyState';
import { VisuallyHidden } from '@ui/components/VisuallyHidden';
import { t } from '@ui/lib/i18n/messages';
import type { AsyncState } from '@ui/lib/useAsync';
import { useEdgeSelection } from './useEdgeSelection';
import { LoadError, LoadingState, NotEnabledState, NotSyncedState } from './GateStates';
import { Hotspots } from './Hotspots';
import { Kpis } from './Kpis';
import { useOverviewData } from './OverviewData';
import { SnapshotBanners } from './SnapshotBanners';
import styles from './Overview.module.css';

/**
 * Shared by Overview and Handoffs: resolves every FR-18 state (not enabled, not synced, loading, error,
 * stale / partial banners) and renders `children(data)` only for a usable snapshot.
 */
export function OverviewGate({
  heading,
  children,
}: {
  /** Name of the tab: a visually hidden `<h2>` so every state keeps a valid heading order. */
  heading: string;
  children: (data: OverviewDTO) => ReactNode;
}) {
  const { gate, state } = useOverviewData();
  const title = <VisuallyHidden as="h2">{heading}</VisuallyHidden>;
  if (gate === 'notEnabled' || gate === 'notSynced') {
    return (
      <>
        {title}
        {gate === 'notEnabled' ? <NotEnabledState /> : <NotSyncedState />}
      </>
    );
  }
  if (state.data === undefined) {
    if (state.status === 'error' && state.error) {
      return (
        <>
          {title}
          <LoadError
            error={state.error}
            onRetry={() => {
              void state.reload();
            }}
          />
        </>
      );
    }
    return (
      <>
        {title}
        <LoadingState />
      </>
    );
  }
  return (
    <div className={styles.stack}>
      {title}
      <RefreshFailed state={state} />
      <SnapshotBanners data={state.data} />
      {children(state.data)}
    </div>
  );
}

function RefreshFailed({ state }: { state: AsyncState<OverviewDTO> }) {
  if (!state.error || state.data === undefined) return null;
  return (
    <Banner
      tone="warning"
      actions={
        <Button
          variant="secondary"
          onClick={() => {
            void state.reload();
          }}
        >
          {t('common.retry')}
        </Button>
      }
    >
      {t('overview.refreshFailed')}
    </Banner>
  );
}

export default function OverviewTab() {
  const { navigate } = useOverviewData();
  const { mode } = useProjectContext();
  const { edgeId, open, close } = useEdgeSelection();
  return (
    <>
      <OverviewGate heading={t('nav.overview')}>
        {(data) =>
          data.edges.length === 0 ? (
            <EmptyState
              headingLevel={2}
              title={t('overview.empty.title')}
              description={t('overview.empty.body')}
              action={
                <div className={styles.actions}>
                  <Button
                    variant="primary"
                    onClick={() => {
                      navigate('settings');
                    }}
                  >
                    {t('overview.empty.action')}
                  </Button>
                  {mode === 'live' ? <TrySample /> : null}
                </div>
              }
            />
          ) : (
            <>
              <Kpis data={data} />
              <FlowMap stages={data.stages} edges={data.edges} onOpenEdge={open} />
              <Hotspots edges={data.edges} onOpenEdge={open} />
            </>
          )
        }
      </OverviewGate>
      {edgeId === null ? null : <EdgeDrawer edgeId={edgeId} onClose={close} />}
    </>
  );
}

function TrySample() {
  const { setMode } = useProjectContext();
  return (
    <Button
      variant="secondary"
      onClick={() => {
        setMode('sample');
      }}
    >
      {t('state.notEnabled.trySample')}
    </Button>
  );
}
