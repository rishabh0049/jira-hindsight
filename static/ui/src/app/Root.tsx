import { Suspense, lazy, useEffect } from 'react';
import { appError, fail, ok } from '@shared/result';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { Spinner } from '../components/Spinner';
import { getForgeContext, resetForgeContextCache } from '../lib/forgeContext';
import type { ForgeContextInfo } from '../lib/forgeContext';
import { t } from '../lib/i18n/messages';
import { useIssueChanged } from '../lib/issueEvents';
import { useAsync } from '../lib/useAsync';
import { ErrorBoundary } from './ErrorBoundary';
import styles from './Root.module.css';

/** Re-read the Forge context this soon after Jira says the issue view changed (the panel itself waits longer). */
const CONTEXT_REREAD_DEBOUNCE_MS = 100;

const ProjectApp = lazy(() => import('./ProjectApp'));
const GuardPanel = lazy(() => import('../features/guard/GuardPanel'));

export type SurfaceSelection =
  | { kind: 'project'; projectKey: string }
  | { kind: 'guard'; issueKey: string; projectKey: string }
  | { kind: 'unsupported' };

/**
 * Picks the surface from the Forge module type. `?surface=project|guard` overrides it (used by the test harness
 * and for local development). The keys ALWAYS come from the Forge context, never from the URL, and the backend
 * re-checks permissions on every call, so the override cannot widen access.
 */
export function resolveSurface(info: ForgeContextInfo, search: string): SurfaceSelection {
  const override = new URLSearchParams(search).get('surface');
  const surface = override === 'project' || override === 'guard' ? override : info.surface;
  if (surface === 'project' && info.projectKey !== null) {
    return { kind: 'project', projectKey: info.projectKey };
  }
  if (surface === 'guard' && info.issueKey !== null && info.projectKey !== null) {
    return { kind: 'guard', issueKey: info.issueKey, projectKey: info.projectKey };
  }
  return { kind: 'unsupported' };
}

function Loading() {
  return (
    <div className={styles.center}>
      <Spinner size="lg" />
    </div>
  );
}

export function Root() {
  const ctx = useAsync<ForgeContextInfo>(async () => {
    const info = await getForgeContext();
    return info === null
      ? fail(appError('UPSTREAM', 'Context unavailable', { retryable: true }))
      : ok(info);
  }, []);

  useEffect(() => {
    if (ctx.data) document.documentElement.lang = ctx.data.locale;
  }, [ctx.data]);

  // The issue view can show another work item without reloading this iframe: when Jira says the view changed,
  // ask the host for the context again (a different issue key re-renders the panel with the new key).
  const reloadContext = ctx.reload;
  const onGuard =
    ctx.data !== undefined && resolveSurface(ctx.data, window.location.search).kind === 'guard';
  // Short debounce: the context must be re-read (and the panel switched) before the panel's own refresh fires.
  useIssueChanged(
    () => {
      resetForgeContextCache();
      void reloadContext();
    },
    onGuard,
    CONTEXT_REREAD_DEBOUNCE_MS,
  );

  if (ctx.status === 'error' && ctx.error) {
    return (
      <ErrorState
        error={ctx.error}
        title={t('state.context.title')}
        onRetry={() => {
          void ctx.reload();
        }}
      />
    );
  }
  if (ctx.data === undefined) return <Loading />;

  const surface = resolveSurface(ctx.data, window.location.search);
  if (surface.kind === 'unsupported') {
    return (
      <EmptyState
        headingLevel={2}
        title={t('state.surface.title')}
        description={t('state.surface.body')}
      />
    );
  }

  return (
    <ErrorBoundary area={surface.kind}>
      <Suspense fallback={<Loading />}>
        {surface.kind === 'project' ? (
          <ProjectApp projectKey={surface.projectKey} />
        ) : (
          <GuardPanel issueKey={surface.issueKey} projectKey={surface.projectKey} />
        )}
      </Suspense>
    </ErrorBoundary>
  );
}
