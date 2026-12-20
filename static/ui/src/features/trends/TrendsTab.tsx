import { useState } from 'react';
import type { Mode } from '@shared/defs';
import { call } from '@ui/lib/bridge';
import { t } from '@ui/lib/i18n/messages';
import { useAsync } from '@ui/lib/useAsync';
import { useProjectContext } from '../../app/ProjectContext';
import { ErrorState } from '../../components/ErrorState';
import { EmptyState } from '../../components/EmptyState';
import { Select } from '../../components/Select';
import { Skeleton } from '../../components/Skeleton';
import { CONSTANTS } from '@shared/vocab';
import { ExportButtons } from '../export/ExportButtons';
import { ProofCard } from './ProofCard';
import { TrendChart } from './TrendChart';
import { topEdges } from './trendsModel';
import styles from './Trends.module.css';

const WEEK_CHOICES = [4, 8, 12, 16, CONSTANTS.MAX_TREND_WEEKS] as const;
const DEFAULT_WEEKS = 12;

/** Trends & proof (FR-09) with export (FR-20). Props contract is imported lazily by ProjectApp. */
export default function TrendsTab(props: { projectKey: string; mode: Mode; canExport: boolean }) {
  const { projectKey, mode, canExport } = props;
  const { bootstrap } = useProjectContext();
  const [weeks, setWeeks] = useState<number>(DEFAULT_WEEKS);
  const seq = bootstrap.manifest?.seq ?? 0;

  const state = useAsync(
    () => call('getTrends', { projectKey, mode, weeks }),
    [projectKey, mode, weeks, seq],
    { keepPreviousData: true },
  );

  const controls = (
    <div className={styles.controls}>
      <Select
        label={t('trends.weeks.label')}
        value={String(weeks)}
        options={WEEK_CHOICES.map((w) => ({
          value: String(w),
          label: t('trends.weeks.option', { count: w }),
        }))}
        onChange={(v) => {
          setWeeks(Number(v));
        }}
      />
      {canExport && state.data ? (
        <ExportButtons projectKey={projectKey} data={state.data} settings={bootstrap.settings} />
      ) : null}
    </div>
  );

  if (state.status === 'error' && state.error && !state.data) {
    return (
      <div className={styles.root}>
        {controls}
        <ErrorState
          title={t('trends.error.title')}
          error={state.error}
          onRetry={() => {
            void state.reload();
          }}
        />
      </div>
    );
  }
  const data = state.data;
  if (data === undefined) {
    return (
      <div className={styles.root} aria-busy="true">
        {controls}
        <Skeleton block height="9rem" announce label={t('trends.loading')} />
      </div>
    );
  }

  const edges = topEdges(data.byEdge, 6);
  const nothing =
    data.overall.every((p) => p.n === 0) && edges.every((e) => e.points.every((p) => p.n === 0));

  return (
    <div className={styles.root}>
      <h2 className={styles.heading}>{t('trends.heading')}</h2>
      {controls}
      {nothing ? (
        <EmptyState title={t('trends.empty.title')} description={t('trends.empty.body')} />
      ) : (
        <>
          <ul className={styles.legend} aria-label={t('trends.legend.label')}>
            <li>
              <span className={`${styles.swatch} ${styles.swLine}`} aria-hidden="true" />
              {t('trends.legend.line')}
            </li>
            <li>
              <span className={`${styles.swatch} ${styles.swBand}`} aria-hidden="true" />
              {t('trends.legend.band')}
            </li>
            <li>
              <span className={`${styles.swatch} ${styles.swHatch}`} aria-hidden="true" />
              {t('trends.legend.partial')}
            </li>
            <li>{t('trends.legend.lowN', { min: CONSTANTS.MIN_SUPPORT })}</li>
          </ul>
          <div className={styles.grid}>
            <TrendChart label={t('trends.chart.overall')} points={data.overall} />
            {edges.map((e) => (
              <TrendChart key={e.edgeId} label={e.label} points={e.points} />
            ))}
          </div>
        </>
      )}
      <ProofCard proof={data.proof} />
    </div>
  );
}
