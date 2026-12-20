import type { OverviewDTO } from '@shared/defs';
import { useFormatters } from '@ui/lib/format';
import { t } from '@ui/lib/i18n/messages';
import styles from './Overview.module.css';

/** KPI strip: every rate is printed with its `n` (never a bare percentage). */
export function Kpis({ data }: { data: OverviewDTO }) {
  const f = useFormatters();
  const { kpis, coverage } = data;
  const overall = kpis.overallRate;
  const leakiest = kpis.leakiest;
  const leakiestEdge = leakiest ? data.edges.find((e) => e.id === leakiest.edgeId) : undefined;
  const range = f.ciRange(overall.ci);

  return (
    <section aria-label={t('overview.kpi.region')}>
      <dl className={styles.kpis}>
        <div className={styles.kpi}>
          <dt>{t('overview.kpi.overall')}</dt>
          <dd className={styles.kpiValue}>{f.rateWithCi(overall.rate, overall.ci, overall.n)}</dd>
          <dd className={styles.kpiHint}>
            {overall.n === 0
              ? t('overview.kpi.overallNone')
              : range === ''
                ? ''
                : t('overview.kpi.overallHint', { range })}
          </dd>
        </div>
        <div className={styles.kpi}>
          <dt>{t('overview.kpi.leakiest')}</dt>
          {leakiest ? (
            <>
              <dd className={styles.kpiValue}>
                <span className={styles.truncate} title={leakiest.label}>
                  {leakiest.label}
                </span>
              </dd>
              <dd className={styles.kpiHint}>
                {leakiestEdge ? `${f.rate(leakiest.rate, leakiestEdge.n)} · ` : ''}
                {t('overview.kpi.leakiestHint')}
              </dd>
            </>
          ) : (
            <dd className={styles.kpiHint}>{t('overview.kpi.leakiestNone')}</dd>
          )}
        </div>
        <div className={styles.kpi}>
          <dt>{t('overview.kpi.handoffs')}</dt>
          <dd className={styles.kpiValue}>{f.number(kpis.handoffs)}</dd>
          <dd className={styles.kpiHint}>{t('overview.kpi.handoffsHint')}</dd>
        </div>
        <div className={styles.kpi}>
          <dt>{t('overview.kpi.coverage')}</dt>
          <dd className={styles.kpiValue}>{f.percent(coverage.pct / 100)}</dd>
          <dd className={styles.kpiHint}>
            {t('overview.kpi.coverageHint', {
              analyzed: f.number(coverage.analyzed),
              eligible: f.number(coverage.eligible),
            })}
          </dd>
        </div>
        <div className={styles.kpi}>
          <dt>{t('overview.kpi.pending')}</dt>
          <dd className={styles.kpiValue}>{f.number(kpis.pending)}</dd>
          <dd className={styles.kpiHint}>{t('overview.kpi.pendingHint')}</dd>
        </div>
      </dl>
    </section>
  );
}
