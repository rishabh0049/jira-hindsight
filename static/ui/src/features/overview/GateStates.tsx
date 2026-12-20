import { useState } from 'react';
import { useProjectContext } from '@ui/app/ProjectContext';
import { Banner } from '@ui/components/Banner';
import { Button } from '@ui/components/Button';
import { EmptyState } from '@ui/components/EmptyState';
import { ErrorState } from '@ui/components/ErrorState';
import { LiveRegion, useLiveMessage } from '@ui/components/LiveRegion';
import { Skeleton } from '@ui/components/Skeleton';
import { call } from '@ui/lib/bridge';
import { errorCopy, t } from '@ui/lib/i18n/messages';
import type { AppError } from '@shared/result';
import { SyncButton, useSyncAction } from './SyncControls';
import styles from './Overview.module.css';

export function LoadingState() {
  return (
    <div className={styles.loading}>
      <Skeleton
        block
        height="5rem"
        announce
        label={t('state.loading.label', { what: t('overview.loading.what') })}
      />
      <Skeleton block height="14rem" />
      <Skeleton block height="8rem" />
    </div>
  );
}

/** Live mode, project not enabled: admins can enable it right here; everyone can try sample data. */
export function NotEnabledState() {
  const { projectKey, perms, setMode, refreshBootstrap } = useProjectContext();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, announce] = useLiveMessage();

  const enable = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const result = await call('enableProject', { projectKey });
    if (result.success) {
      announce(t('overview.enable.done'));
      await refreshBootstrap();
    } else {
      const text = `${t('overview.enable.failed')} ${errorCopy(result.error.code).message}`;
      setError(text);
      announce(text);
    }
    setBusy(false);
  };

  return (
    <>
      <EmptyState
        headingLevel={2}
        title={t('state.notEnabled.title', { project: projectKey })}
        description={
          perms.admin ? t('state.notEnabled.bodyAdmin') : t('state.notEnabled.bodyMember')
        }
        action={
          <div className={styles.actions}>
            {perms.admin ? (
              <Button
                variant="primary"
                loading={busy}
                onClick={() => {
                  void enable();
                }}
              >
                {t('overview.enable.action')}
              </Button>
            ) : null}
            <Button
              variant={perms.admin ? 'secondary' : 'primary'}
              onClick={() => {
                setMode('sample');
              }}
            >
              {t('state.notEnabled.trySample')}
            </Button>
          </div>
        }
      />
      {error ? (
        <Banner
          tone="error"
          onDismiss={() => {
            setError(null);
          }}
        >
          {error}
        </Banner>
      ) : null}
      <LiveRegion message={message} />
    </>
  );
}

/** Live mode, enabled but never synced. */
export function NotSyncedState() {
  const { perms, setMode } = useProjectContext();
  const action = useSyncAction();
  return (
    <>
      <EmptyState
        headingLevel={2}
        title={t('state.notSynced.title')}
        description={perms.admin ? t('state.notSynced.bodyAdmin') : t('state.notSynced.bodyMember')}
        action={
          <div className={styles.actions}>
            <SyncButton action={action} variant="primary" />
            <Button
              variant={perms.admin ? 'secondary' : 'primary'}
              onClick={() => {
                setMode('sample');
              }}
            >
              {t('state.notEnabled.trySample')}
            </Button>
          </div>
        }
      />
      {action.error ? <Banner tone="error">{action.error}</Banner> : null}
      <LiveRegion message={action.message} />
    </>
  );
}

/** Error with the one action its code allows: retry, sync (admins) or reload to sign in. */
export function LoadError({ error, onRetry }: { error: AppError; onRetry: () => void }) {
  const { perms } = useProjectContext();
  const action = useSyncAction();
  return (
    <>
      <ErrorState
        error={error}
        onRetry={onRetry}
        {...(perms.admin
          ? {
              onSync: () => {
                void action.start();
              },
            }
          : {})}
        onSignIn={() => {
          window.location.reload();
        }}
      />
      <LiveRegion message={action.message} />
    </>
  );
}
