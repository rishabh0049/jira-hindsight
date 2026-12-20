import { edgeLabel, isEdgeId } from '@shared/vocab';
import type { EdgeId } from '@shared/vocab';
import { useProjectContext } from '@ui/app/ProjectContext';
import { Badge } from '@ui/components/Badge';
import { Card } from '@ui/components/Card';
import { CopyButton } from '@ui/components/CopyButton';
import { Drawer } from '@ui/components/Dialog';
import { ErrorState } from '@ui/components/ErrorState';
import { Skeleton } from '@ui/components/Skeleton';
import { call } from '@ui/lib/bridge';
import { useFormatters } from '@ui/lib/format';
import { t } from '@ui/lib/i18n/messages';
import { useAsync } from '@ui/lib/useAsync';
import { Examples } from './Examples';
import { LearnedChecklist } from './LearnedChecklist';
import { SignalsBar } from './SignalsBar';
import styles from './EdgeDrawer.module.css';

export interface EdgeDrawerProps {
  edgeId: EdgeId;
  onClose: () => void;
}

/** Focus-trapped drawer with the detail of one handoff edge (`getEdgeDetail`). Esc closes; focus returns. */
export function EdgeDrawer({ edgeId, onClose }: EdgeDrawerProps) {
  const { projectKey, mode, bootstrap } = useProjectContext();
  const f = useFormatters();
  const seq = bootstrap.manifest?.seq ?? null;
  const detail = useAsync(
    () => call('getEdgeDetail', { projectKey, edgeId, mode }),
    [projectKey, edgeId, mode, seq],
    { retry: { attempts: 1 } },
  );
  const d = detail.data;
  const title = d?.label ?? (isEdgeId(edgeId) ? edgeLabel(edgeId) : edgeId);

  return (
    <Drawer
      open
      onClose={onClose}
      size="lg"
      title={<span title={title}>{title}</span>}
      description={
        d ? (
          <>
            <strong>{t('edge.summary', { value: f.rateWithCi(d.rate, d.ci, d.n) })}</strong>
            <br />
            {t('edge.summary.counts', {
              k: f.number(d.k),
              n: f.number(d.n),
              score: f.number(Math.round(d.meanScore * 10) / 10),
            })}
          </>
        ) : undefined
      }
    >
      <div className={styles.body}>
        {d === undefined ? (
          detail.status === 'error' && detail.error ? (
            <ErrorState
              compact
              error={detail.error}
              onRetry={() => {
                void detail.reload();
              }}
            />
          ) : (
            <Skeleton
              block
              height="14rem"
              announce
              label={t('state.loading.label', { what: t('edge.loading.what') })}
            />
          )
        ) : (
          <>
            {d.source === 'sample' ? (
              <Badge tone="info">{t('header.snapshot.sample')}</Badge>
            ) : null}
            {detail.error ? <ErrorState compact error={detail.error} /> : null}
            <Card heading={t('edge.signals.title')} headingLevel={3}>
              <p className={styles.muted}>{t('edge.signals.intro')}</p>
              <SignalsBar detail={d} />
            </Card>
            <Card heading={t('edge.learned.title')} headingLevel={3}>
              <LearnedChecklist detail={d} />
            </Card>
            {d.trend ? (
              <Card heading={t('edge.trend.title')} headingLevel={3}>
                <TrendLine trend={d.trend} />
              </Card>
            ) : null}
            <Card heading={t('edge.examples.title')} headingLevel={3}>
              <Examples keys={d.exampleKeys} />
            </Card>
            {bootstrap.rovo.available ? (
              <Card heading={t('edge.rovo.title')} headingLevel={3}>
                <p className={styles.muted}>{t('edge.rovo.body')}</p>
                <CopyButton text={t('edge.rovo.prompt', { edge: d.label, project: projectKey })}>
                  {t('edge.rovo.copy')}
                </CopyButton>
              </Card>
            ) : null}
          </>
        )}
      </div>
    </Drawer>
  );
}

function TrendLine({
  trend,
}: {
  trend: { recent: { rate: number; n: number }; prior: { rate: number; n: number } };
}) {
  const f = useFormatters();
  const pts = Math.round((trend.recent.rate - trend.prior.rate) * 100);
  return (
    <p>
      {t('edge.trend.line', {
        recent: f.rate(trend.recent.rate, trend.recent.n),
        prior: f.rate(trend.prior.rate, trend.prior.n),
      })}{' '}
      {pts === 0
        ? t('edge.trend.flat')
        : pts < 0
          ? t('edge.trend.down', { pts: f.number(Math.abs(pts)) })
          : t('edge.trend.up', { pts: f.number(pts) })}
    </p>
  );
}
