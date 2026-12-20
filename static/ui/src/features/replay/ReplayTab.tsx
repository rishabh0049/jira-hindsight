import { useState } from 'react';
import type { Mode } from '@shared/defs';
import { call } from '@ui/lib/bridge';
import { t } from '@ui/lib/i18n/messages';
import { useAsync } from '@ui/lib/useAsync';
import { useProjectContext } from '../../app/ProjectContext';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { Select } from '../../components/Select';
import { Skeleton } from '../../components/Skeleton';
import { ReplayPlayer } from './ReplayPlayer';
import { useReducedMotion } from './useReducedMotion';
import styles from './Replay.module.css';

const RANGES = [7, 30, 90] as const;

/** Replay (FR-10). Code-split by ProjectApp; keep the props contract. */
export default function ReplayTab(props: { projectKey: string; mode: Mode }) {
  const { projectKey, mode } = props;
  const { bootstrap } = useProjectContext();
  const [days, setDays] = useState<number>(30);
  const reduced = useReducedMotion();
  const seq = bootstrap.manifest?.seq ?? 0;

  const state = useAsync(
    () => call('getReplay', { projectKey, mode, days }),
    [projectKey, mode, days, seq],
  );

  const range = (
    <Select
      label={t('replay.range.label')}
      value={String(days)}
      options={RANGES.map((d) => ({
        value: String(d),
        label: t('replay.range.option', { days: d }),
      }))}
      onChange={(v) => {
        setDays(Number(v));
      }}
    />
  );

  let body;
  if (state.status === 'error' && state.error) {
    body = (
      <ErrorState
        title={t('replay.error.title')}
        error={state.error}
        onRetry={() => {
          void state.reload();
        }}
      />
    );
  } else if (state.data === undefined) {
    body = <Skeleton block height="12rem" announce label={t('replay.loading')} />;
  } else if (state.data.events.length === 0) {
    body = (
      <EmptyState title={t('replay.empty.title')} description={t('replay.empty.body', { days })} />
    );
  } else {
    body = (
      <ReplayPlayer
        key={`${state.data.seq}:${state.data.source}:${days}`}
        data={state.data}
        lossThreshold={bootstrap.settings.lossThreshold}
        reducedMotion={reduced}
      />
    );
  }

  return (
    <div className={styles.root}>
      <h2 className={styles.heading}>{t('replay.heading')}</h2>
      <div className={styles.controls}>{range}</div>
      {body}
    </div>
  );
}
