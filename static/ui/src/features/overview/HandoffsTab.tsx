import { Card } from '@ui/components/Card';
import { EmptyState } from '@ui/components/EmptyState';
import { t } from '@ui/lib/i18n/messages';
import { EdgeDrawer } from '../edge/EdgeDrawer';
import { EdgeTable } from '../flowmap/EdgeTable';
import { OverviewGate } from './OverviewTab';
import { useEdgeSelection } from './useEdgeSelection';
import styles from './Overview.module.css';

/** Sortable table of all handoffs; selecting one opens the same Edge drawer as the flow map. */
export default function HandoffsTab() {
  const { edgeId, open, close } = useEdgeSelection();
  return (
    <>
      <OverviewGate heading={t('nav.handoffs')}>
        {(data) =>
          data.edges.length === 0 ? (
            <EmptyState
              headingLevel={2}
              title={t('overview.empty.title')}
              description={t('overview.empty.body')}
            />
          ) : (
            <Card heading={t('overview.handoffs.title')} headingLevel={2}>
              <p className={styles.intro}>{t('overview.handoffs.intro')}</p>
              <EdgeTable
                edges={data.edges}
                onOpen={open}
                caption={t('overview.handoffs.caption')}
              />
            </Card>
          )
        }
      </OverviewGate>
      {edgeId === null ? null : <EdgeDrawer edgeId={edgeId} onClose={close} />}
    </>
  );
}
