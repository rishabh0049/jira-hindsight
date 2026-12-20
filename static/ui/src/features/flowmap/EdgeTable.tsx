import { useMemo } from 'react';
import type { EdgeSummaryDTO } from '@shared/defs';
import { edgeLabel } from '@shared/vocab';
import { Badge } from '@ui/components/Badge';
import { DataTable } from '@ui/components/DataTable';
import type { Column } from '@ui/components/DataTable';
import { useFormatters } from '@ui/lib/format';
import { t } from '@ui/lib/i18n/messages';
import { compareEdges } from './layout';
import styles from './FlowMap.module.css';

export interface EdgeTableProps {
  edges: readonly EdgeSummaryDTO[];
  onOpen: (edgeId: EdgeSummaryDTO['id']) => void;
  caption?: string;
}

/** Sortable table of every edge. Used as the flow map's accessible alternative AND as the Handoffs tab. */
export function EdgeTable({ edges, onOpen, caption }: EdgeTableProps) {
  const f = useFormatters();
  const columns = useMemo<Column<EdgeSummaryDTO>[]>(
    () => [
      {
        id: 'edge',
        header: t('flowmap.col.edge'),
        rowHeader: true,
        sortValue: (e) =>
          edges
            .slice()
            .sort(compareEdges)
            .findIndex((x) => x.id === e.id),
        cell: (e) => (
          <button
            type="button"
            className={styles.linkButton}
            aria-haspopup="dialog"
            title={edgeLabel(e.id)}
            onClick={() => {
              onOpen(e.id);
            }}
          >
            <span className={styles.truncate}>{edgeLabel(e.id)}</span>
          </button>
        ),
      },
      {
        id: 'n',
        header: t('flowmap.col.n'),
        align: 'end',
        sortValue: (e) => e.n,
        cell: (e) => f.number(e.n),
      },
      {
        id: 'k',
        header: t('flowmap.col.k'),
        align: 'end',
        sortValue: (e) => e.k,
        cell: (e) => f.number(e.k),
      },
      {
        id: 'rate',
        header: t('flowmap.col.rate'),
        align: 'end',
        sortValue: (e) => e.rate,
        cell: (e) => f.rateWithCi(e.rate, e.ci, e.n),
      },
      {
        id: 'score',
        header: t('flowmap.col.score'),
        align: 'end',
        sortValue: (e) => e.meanScore,
        cell: (e) => f.number(Math.round(e.meanScore * 10) / 10),
      },
      {
        id: 'volume',
        header: t('flowmap.col.volume'),
        align: 'end',
        sortValue: (e) => e.volumePerWeek,
        cell: (e) => f.number(Math.round(e.volumePerWeek * 10) / 10),
      },
      {
        id: 'rank',
        header: t('flowmap.col.rank'),
        align: 'end',
        sortValue: (e) => (e.rank > 0 ? e.rank : null),
        cell: (e) => (e.rank > 0 ? f.number(e.rank) : t('common.dash')),
      },
      {
        id: 'notes',
        header: t('flowmap.col.notes'),
        cell: (e) => (e.lowVolume ? <Badge tone="neutral">{t('flowmap.lowVolume')}</Badge> : null),
      },
    ],
    [edges, f, onOpen],
  );
  return (
    <DataTable
      caption={caption ?? t('flowmap.table.caption')}
      columns={columns}
      rows={edges}
      rowKey={(e) => e.id}
      initialSort={{ columnId: 'rank', direction: 'ascending' }}
      emptyMessage={t('flowmap.table.empty')}
      dense
    />
  );
}
