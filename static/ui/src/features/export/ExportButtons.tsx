import { useState } from 'react';
import type { TrendsDTO } from '@shared/defs';
import { downloadCsv, downloadJson } from '@ui/lib/download';
import { t } from '@ui/lib/i18n/messages';
import { DownloadIcon } from '../../components/Icons';
import { Button } from '../../components/Button';
import { LiveRegion, useLiveMessage } from '../../components/LiveRegion';
import { exportMeta, trendsCsvRows, trendsJson } from './exportModel';
import type { ExportSettings } from './exportModel';
import styles from './ExportButtons.module.css';

export interface ExportButtonsProps {
  projectKey: string;
  data: TrendsDTO;
  settings: ExportSettings | null;
}

/** Client-side CSV / JSON download of the trend points (FR-20). Rendered only when the user may export. */
export function ExportButtons({ projectKey, data, settings }: ExportButtonsProps) {
  const [message, announce] = useLiveMessage();
  const [busy, setBusy] = useState(false);
  const base = `hindsight-${projectKey}-trends-seq${data.seq}${data.source === 'sample' ? '-sample' : ''}`;

  const run = (kind: 'csv' | 'json'): void => {
    setBusy(true);
    try {
      const meta = exportMeta(projectKey, data, settings);
      if (kind === 'csv') downloadCsv(`${base}.csv`, trendsCsvRows(data, meta));
      else downloadJson(`${base}.json`, trendsJson(data, meta));
      announce(t('trends.export.done'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.root} role="group" aria-label={t('trends.export.group')}>
      <Button
        size="sm"
        iconBefore={<DownloadIcon />}
        disabled={busy}
        onClick={() => {
          run('csv');
        }}
      >
        {t('trends.export.csv')}
      </Button>
      <Button
        size="sm"
        iconBefore={<DownloadIcon />}
        disabled={busy}
        onClick={() => {
          run('json');
        }}
      >
        {t('trends.export.json')}
      </Button>
      <LiveRegion message={message} />
    </div>
  );
}
