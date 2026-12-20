import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunDTO } from '@shared/defs';
import { ERROR_CODES } from '@shared/vocab';
import type { ErrorCode } from '@shared/vocab';
import { useProjectContext } from '@ui/app/ProjectContext';
import { Banner } from '@ui/components/Banner';
import { Button } from '@ui/components/Button';
import { RefreshIcon } from '@ui/components/Icons';
import { LiveRegion, useLiveMessage } from '@ui/components/LiveRegion';
import { call } from '@ui/lib/bridge';
import { useFormatters } from '@ui/lib/format';
import { errorCopy, t } from '@ui/lib/i18n/messages';
import { useAsync } from '@ui/lib/useAsync';
import { isRunActive, runStatusKey } from './runStatus';
import styles from './Overview.module.css';

const POLL_START_MS = 3000;
const POLL_STEP_MS = 1500;
const POLL_MAX_MS = 10_000;

/** Poll delay that starts at 3 s and backs off to 10 s while nothing changes; resets on any progress. */
export function pollDelayMs(unchangedPolls: number): number {
  return Math.min(POLL_MAX_MS, POLL_START_MS + Math.max(0, unchangedPolls) * POLL_STEP_MS);
}

export interface SyncAction {
  start: () => Promise<void>;
  /** True from the click until the bootstrap reflects the new run. */
  busy: boolean;
  /** Localised failure text, or null. */
  error: string | null;
  clearError: () => void;
  /** Polite announcement text for a `<LiveRegion>`. */
  message: string;
}

/** `startSync` + announcements + bootstrap refresh. Shared by the header button and the empty/stale CTAs. */
export function useSyncAction(): SyncAction {
  const { projectKey, refreshBootstrap } = useProjectContext();
  const [message, announce] = useLiveMessage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const result = await call('startSync', { projectKey });
    if (result.success) {
      announce(t('header.syncStarted'));
    } else if (result.error.code === 'ALREADY_RUNNING') {
      announce(t('header.syncAlreadyRunning'));
    } else {
      const text = errorCopy(result.error.code).message;
      setError(text);
      announce(`${t('header.syncFailed')} ${text}`);
    }
    await refreshBootstrap();
    setBusy(false);
  }, [projectKey, refreshBootstrap, announce]);

  return {
    start,
    busy,
    error,
    clearError: () => {
      setError(null);
    },
    message,
  };
}

/** "Sync now" (admins only; renders nothing for everyone else). */
export function SyncButton({
  action,
  variant = 'secondary',
}: {
  action: SyncAction;
  variant?: 'secondary' | 'primary';
}) {
  const { perms, bootstrap } = useProjectContext();
  if (!perms.admin) return null;
  const running =
    action.busy || (isRunActive(bootstrap.run) && bootstrap.run?.status !== 'paused_rate_limit');
  return (
    <Button
      variant={variant}
      iconBefore={<RefreshIcon />}
      loading={running}
      onClick={() => {
        void action.start();
      }}
    >
      {running ? t('header.syncing') : t('common.syncNow')}
    </Button>
  );
}

function errorLine(code: string, count: number): string {
  const known = (ERROR_CODES as readonly string[]).includes(code);
  const message = known ? errorCopy(code as ErrorCode).message : t('overview.sync.errorUnknown');
  return t('overview.sync.errorLine', { count, message });
}

/**
 * Header area under the controls: run progress (polled), the paused-by-rate-limit banner with the resume time
 * and a summary of the last run's errors. Only for LIVE data: sample mode never shows live run state.
 */
export function SyncStatus({ action }: { action: SyncAction }) {
  const { projectKey, mode, bootstrap, refreshBootstrap } = useProjectContext();
  const f = useFormatters();
  const [message, announce] = useLiveMessage(6000);
  const boot = bootstrap.run;
  const active = mode === 'live' && isRunActive(boot);
  const progress = useRef({ sig: '', unchanged: 0 });

  const polled = useAsync<RunDTO | null>(
    () => call('getSyncStatus', { projectKey }),
    [projectKey, active],
    {
      enabled: active,
      refreshIntervalMs: (data) => {
        if (data !== undefined && data !== null && !isRunActive(data)) return null;
        const sig = data ? `${data.status}:${data.chunkDone}:${data.chunkDead}` : '';
        const p = progress.current;
        if (sig === p.sig) p.unchanged += 1;
        else progress.current = { sig, unchanged: 0 };
        return pollDelayMs(progress.current.unchanged);
      },
    },
  );

  const latest = polled.data === undefined ? boot : polled.data;
  const run = mode === 'live' ? latest : null;
  const status = run?.status;

  // Announce status changes (not every poll) and refresh the header once the run reaches a terminal state.
  const lastStatus = useRef<string | undefined>(undefined);
  useEffect(() => {
    const prev = lastStatus.current;
    lastStatus.current = status;
    if (status === undefined || prev === status) return;
    if (isRunActive(run)) {
      announce(t('overview.sync.running', { status: t(runStatusKey(status)) }));
    } else if (prev !== undefined) {
      announce(
        status === 'failed'
          ? t('overview.sync.failedAnnounce')
          : status === 'completed_with_errors'
            ? t('overview.sync.finishedWithErrors')
            : t('overview.sync.finished'),
      );
      void refreshBootstrap();
    }
  }, [status, run, announce, refreshBootstrap]);

  const running = run !== null && isRunActive(run) && run.status !== 'paused_rate_limit';

  return (
    <div className={styles.syncRegion}>
      {mode === 'live' && running ? (
        <div className={styles.progress} role="group" aria-label={t('overview.sync.region')}>
          <p>{t('overview.sync.running', { status: t(runStatusKey(run.status)) })}</p>
          <progress
            className={styles.progressBar}
            aria-label={t('overview.sync.progressLabel')}
            {...(run.chunkTotal > 0 ? { value: run.chunkDone, max: run.chunkTotal } : {})}
          />
          <p className={styles.progressMeta}>
            {run.chunkTotal > 0
              ? `${t('overview.sync.batches', { done: f.number(run.chunkDone), total: f.number(run.chunkTotal) })} · `
              : ''}
            {t('overview.sync.points', {
              used: f.number(run.pointsUsed),
              budget: f.number(run.pointBudget),
            })}
          </p>
        </div>
      ) : null}
      {mode === 'live' && run?.status === 'paused_rate_limit' ? (
        <Banner tone="warning" title={t('state.rateLimited.title')}>
          {run.resumeAt === undefined
            ? t('state.rateLimited.bodyNoTime')
            : t('state.rateLimited.body', { when: f.dateTime(run.resumeAt) })}
        </Banner>
      ) : null}
      {mode === 'live' &&
      run &&
      (run.status === 'failed' ||
        (run.status === 'completed_with_errors' && run.errors.length > 0)) ? (
        <Banner
          tone={run.status === 'failed' ? 'error' : 'warning'}
          title={t(`overview.sync.errorsTitle.${run.status}`)}
        >
          {run.errors.length > 0 ? (
            <ul className={styles.plainList}>
              {run.errors.map((e) => (
                <li key={e.code}>{errorLine(e.code, e.count)}</li>
              ))}
            </ul>
          ) : null}
        </Banner>
      ) : null}
      {mode === 'live' && polled.error && active ? (
        <p className={styles.progressMeta}>{t('overview.sync.pollFailed')}</p>
      ) : null}
      {action.error ? (
        <Banner tone="error" onDismiss={action.clearError}>
          {action.error}
        </Banner>
      ) : null}
      <LiveRegion message={message} />
      <LiveRegion message={action.message} />
    </div>
  );
}
