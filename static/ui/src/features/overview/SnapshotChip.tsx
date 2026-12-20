import { useProjectContext } from '@ui/app/ProjectContext';
import { Badge } from '@ui/components/Badge';
import { WarningIcon } from '@ui/components/Icons';
import { useFormatters } from '@ui/lib/format';
import { t } from '@ui/lib/i18n/messages';
import { useOverviewData } from './OverviewData';

/** `Live · synced 3 h ago` / `Sample data` / stale / not synced / `Settings changed — resync`. */
export function SnapshotChip() {
  const { mode, bootstrap } = useProjectContext();
  const { state } = useOverviewData();
  const f = useFormatters();
  if (mode === 'sample') return <Badge tone="info">{t('header.snapshot.sample')}</Badge>;
  const manifest = bootstrap.manifest;
  if (manifest === null) return <Badge tone="neutral">{t('header.snapshot.none')}</Badge>;
  if (state.data?.settingsChanged === true) {
    return (
      <Badge tone="warning" icon={<WarningIcon size={12} />}>
        {t('overview.chip.settingsChanged')}
      </Badge>
    );
  }
  const ago = f.relative(manifest.computedAt);
  const stale = manifest.stale || state.data?.stale === true;
  return stale ? (
    <Badge tone="warning">{t('header.snapshot.stale', { ago })}</Badge>
  ) : (
    <Badge tone="success">{t('header.snapshot.live', { ago })}</Badge>
  );
}
