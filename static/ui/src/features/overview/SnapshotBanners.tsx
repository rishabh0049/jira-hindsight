import type { OverviewDTO } from '@shared/defs';
import { useProjectContext } from '@ui/app/ProjectContext';
import { Banner } from '@ui/components/Banner';
import { Button } from '@ui/components/Button';
import { LiveRegion } from '@ui/components/LiveRegion';
import { useFormatters } from '@ui/lib/format';
import { t, tc } from '@ui/lib/i18n/messages';
import { useOverviewData } from './OverviewData';
import { SyncButton, useSyncAction } from './SyncControls';
import styles from './Overview.module.css';

type DegradedKey = `overview.degraded.${'capped' | 'clarify' | 'comments' | 'rate_limited'}`;

const KNOWN_DEGRADED: Readonly<Record<string, DegradedKey>> = {
  capped: 'overview.degraded.capped',
  clarify: 'overview.degraded.clarify',
  comments: 'overview.degraded.comments',
  rate_limited: 'overview.degraded.rate_limited',
};

export function degradedText(tag: string): string {
  const key = Object.hasOwn(KNOWN_DEGRADED, tag) ? KNOWN_DEGRADED[tag] : undefined;
  return t(key ?? 'overview.degraded.other');
}

/**
 * Snapshot-quality banners shared by Overview and Handoffs (live data only): stale (> 24 h) with a Sync CTA,
 * settings changed, partial coverage (links to Operations), degraded inputs, unmapped statuses.
 */
export function SnapshotBanners({ data }: { data: OverviewDTO }) {
  const { mode } = useProjectContext();
  const { navigate } = useOverviewData();
  const f = useFormatters();
  const action = useSyncAction();
  if (mode !== 'live') return null;

  const syncCta = <SyncButton action={action} />;
  const degraded = [...new Set(data.degraded.map(degradedText))];
  return (
    <div className={styles.banners}>
      {data.stale ? (
        <Banner tone="warning" title={t('state.stale.title')} actions={syncCta}>
          {t('state.stale.body', { ago: f.relative(data.computedAt) })}
        </Banner>
      ) : null}
      {data.settingsChanged ? (
        <Banner tone="warning" title={t('overview.banner.settingsChanged.title')} actions={syncCta}>
          {t('overview.banner.settingsChanged.body')}
        </Banner>
      ) : null}
      {data.coverage.pct < 100 ? (
        <Banner
          tone="info"
          title={t('overview.banner.coverage.title', { pct: f.percent(data.coverage.pct / 100) })}
          actions={
            <Button
              variant="secondary"
              onClick={() => {
                navigate('settings');
              }}
            >
              {t('overview.banner.coverage.action')}
            </Button>
          }
        >
          {t('overview.banner.coverage.body', {
            analyzed: f.number(data.coverage.analyzed),
            eligible: f.number(data.coverage.eligible),
          })}
        </Banner>
      ) : null}
      {degraded.length > 0 ? (
        <Banner tone="warning" title={t('state.partial.title')}>
          <ul className={styles.plainList}>
            {degraded.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </Banner>
      ) : null}
      {data.unmappedStatuses.length > 0 ? (
        <Banner
          tone="info"
          title={tc('overview.unmapped.title', data.unmappedStatuses.length)}
          actions={
            <Button
              variant="secondary"
              onClick={() => {
                navigate('settings');
              }}
            >
              {t('overview.unmapped.action')}
            </Button>
          }
        >
          <p>{t('overview.unmapped.body')}</p>
          <ul className={styles.plainList}>
            {data.unmappedStatuses.map((s) => (
              <li key={s.id} className={styles.truncate} title={s.name}>
                {s.count === undefined
                  ? t('overview.unmapped.item', { name: s.name })
                  : t('overview.unmapped.itemCount', { name: s.name, count: f.number(s.count) })}
              </li>
            ))}
          </ul>
        </Banner>
      ) : null}
      <LiveRegion message={action.message} />
    </div>
  );
}
