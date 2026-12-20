import type { EdgeSummaryDTO } from '@shared/defs';
import { edgeLabel } from '@shared/vocab';
import type { EdgeId } from '@shared/vocab';
import { Badge, lossTone } from '@ui/components/Badge';
import { Card } from '@ui/components/Card';
import { useFormatters } from '@ui/lib/format';
import { t } from '@ui/lib/i18n/messages';
import { lossStep } from '@ui/lib/lossRamp';
import styles from './Overview.module.css';

/** Edges ranked by `rank` (n × mean score). Pure; exported for tests. */
export function rankedEdges(edges: readonly EdgeSummaryDTO[]): EdgeSummaryDTO[] {
  return edges.filter((e) => e.rank > 0).sort((a, b) => a.rank - b.rank);
}

export function Hotspots({
  edges,
  onOpenEdge,
}: {
  edges: readonly EdgeSummaryDTO[];
  onOpenEdge: (edgeId: EdgeId) => void;
}) {
  const f = useFormatters();
  const ranked = rankedEdges(edges);
  return (
    <Card heading={t('overview.hotspots.title')} headingLevel={2}>
      <p className={styles.intro}>{t('overview.hotspots.intro')}</p>
      {ranked.length === 0 ? (
        <p>{t('overview.hotspots.empty')}</p>
      ) : (
        <ol className={styles.hotspots}>
          {ranked.map((e) => (
            <li key={e.id} className={styles.hotspot}>
              <span className={styles.rank}>{t('overview.hotspots.rank', { rank: e.rank })}</span>
              <button
                type="button"
                className={styles.linkButton}
                aria-haspopup="dialog"
                aria-label={t('overview.hotspots.open', { edge: edgeLabel(e.id) })}
                onClick={() => {
                  onOpenEdge(e.id);
                }}
              >
                <span className={styles.truncate} title={edgeLabel(e.id)}>
                  {edgeLabel(e.id)}
                </span>
              </button>
              <Badge tone={lossTone(lossStep(e.rate))}>{f.rateWithCi(e.rate, e.ci, e.n)}</Badge>
              <span className={styles.meta}>
                {t('overview.hotspots.score', {
                  score: f.number(Math.round(e.meanScore * 10) / 10),
                })}{' '}
                ·{' '}
                {t('overview.hotspots.volume', {
                  volume: f.number(Math.round(e.volumePerWeek * 10) / 10),
                })}
              </span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
