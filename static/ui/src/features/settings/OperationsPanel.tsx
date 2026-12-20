import { useMemo } from 'react';
import type { RunSummaryDTO, RunStatus } from '@shared/defs';
import { useProjectContext } from '@ui/app/ProjectContext';
import { Badge } from '@ui/components/Badge';
import type { BadgeTone } from '@ui/components/Badge';
import { Card } from '@ui/components/Card';
import { DataTable } from '@ui/components/DataTable';
import type { Column } from '@ui/components/DataTable';
import { ErrorState } from '@ui/components/ErrorState';
import { Skeleton } from '@ui/components/Skeleton';
import { call } from '@ui/lib/bridge';
import { useFormatters } from '@ui/lib/format';
import { t } from '@ui/lib/i18n/messages';
import { useAsync } from '@ui/lib/useAsync';
import { runStatusKey } from '../overview/runStatus';
import styles from './Settings.module.css';

const TONE: Record<RunStatus, BadgeTone> = {
  queued: 'neutral',
  discovering: 'info',
  processing: 'info',
  paused_rate_limit: 'warning',
  finalizing: 'info',
  completed: 'success',
  completed_with_errors: 'warning',
  failed: 'danger',
};

export function formatDuration(ms: number, f: { number: (n: number) => string }): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return t('settings.duration.hours', { h: f.number(h), m: f.number(m) });
  if (m > 0) return t('settings.duration.minutes', { m: f.number(m), s: f.number(s) });
  return t('settings.duration.seconds', { s: f.number(s) });
}

/** FR-19: last 10 runs (status, start, duration, coverage, points, errors) + the storage estimate. */
export function OperationsPanel() {
  const { projectKey, bootstrap } = useProjectContext();
  const f = useFormatters();
  const seq = bootstrap.manifest?.seq ?? null;
  const runId = bootstrap.run?.runId ?? null;
  const runStatus = bootstrap.run?.status ?? null;
  const history = useAsync(
    () => call('getRunHistory', { projectKey }),
    [projectKey, seq, runId, runStatus],
  );
  const rows = useMemo(() => (history.data ?? []).slice(0, 10), [history.data]);

  const columns = useMemo<Column<RunSummaryDTO>[]>(
    () => [
      {
        id: 'status',
        header: t('settings.ops.col.status'),
        rowHeader: true,
        sortValue: (r) => r.status,
        cell: (r) => <Badge tone={TONE[r.status]}>{t(runStatusKey(r.status))}</Badge>,
      },
      {
        id: 'type',
        header: t('settings.ops.col.type'),
        sortValue: (r) => r.type,
        cell: (r) => t(`settings.ops.type.${r.type}`),
      },
      {
        id: 'started',
        header: t('settings.ops.col.started'),
        sortValue: (r) => r.at,
        cell: (r) => f.dateTime(r.at),
      },
      {
        id: 'duration',
        header: t('settings.ops.col.duration'),
        align: 'end',
        sortValue: (r) => r.durationMs,
        cell: (r) => (r.durationMs === null ? t('common.dash') : formatDuration(r.durationMs, f)),
      },
      {
        id: 'coverage',
        header: t('settings.ops.col.coverage'),
        align: 'end',
        sortValue: (r) => r.coveragePct,
        cell: (r) => (r.coveragePct === null ? t('common.dash') : f.percent(r.coveragePct / 100)),
      },
      {
        id: 'points',
        header: t('settings.ops.col.points'),
        align: 'end',
        sortValue: (r) => r.pointsUsed,
        cell: (r) => f.number(r.pointsUsed),
      },
      {
        id: 'errors',
        header: t('settings.ops.col.errors'),
        align: 'end',
        sortValue: (r) => r.errorCount,
        cell: (r) => f.number(r.errorCount),
      },
    ],
    [f],
  );

  const bytes = bootstrap.settings.estimatedStorageBytes;
  return (
    <Card heading={t('settings.ops.title')} headingLevel={3}>
      <p className={styles.hint}>{t('settings.ops.intro')}</p>
      <p>
        {bytes === null
          ? t('settings.ops.storageUnknown')
          : t('settings.ops.storage', { size: f.bytes(bytes) })}
      </p>
      {history.data === undefined ? (
        history.status === 'error' && history.error ? (
          history.error.code === 'FORBIDDEN' ? (
            <p className={styles.muted}>{t('settings.ops.forbidden')}</p>
          ) : (
            <ErrorState
              compact
              error={history.error}
              onRetry={() => {
                void history.reload();
              }}
            />
          )
        ) : (
          <Skeleton
            lines={3}
            announce
            label={t('state.loading.label', { what: t('settings.ops.loading') })}
          />
        )
      ) : (
        <DataTable
          caption={t('settings.ops.caption')}
          columns={columns}
          rows={rows}
          rowKey={(r) => r.runId}
          emptyMessage={t('settings.ops.empty')}
          dense
        />
      )}
    </Card>
  );
}
