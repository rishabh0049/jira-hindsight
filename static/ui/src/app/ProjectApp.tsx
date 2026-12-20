import { Suspense, lazy, useCallback, useMemo, useState } from 'react';
import type { BootstrapDTO, Mode } from '@shared/defs';
import { Banner } from '../components/Banner';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { LockIcon } from '../components/Icons';
import { Skeleton } from '../components/Skeleton';
import { Switch } from '../components/Switch';
import { Tabs } from '../components/Tabs';
import type { TabItem } from '../components/Tabs';
import { call } from '../lib/bridge';
import { t } from '../lib/i18n/messages';
import { useAsync } from '../lib/useAsync';
import HandoffsTab from '../features/overview/HandoffsTab';
import OverviewTab from '../features/overview/OverviewTab';
import { OverviewDataProvider } from '../features/overview/OverviewData';
import { SnapshotChip } from '../features/overview/SnapshotChip';
import { SyncButton, SyncStatus, useSyncAction } from '../features/overview/SyncControls';
import { isRunActive } from '../features/overview/runStatus';
import { useSettingsDirty } from '../features/settings/draftStore';
import { ErrorBoundary } from './ErrorBoundary';
import { ProjectProvider, useProjectContext } from './ProjectContext';
import type { ProjectContextValue } from './ProjectContext';
import styles from './ProjectApp.module.css';

// Heavy / secondary tabs are code-split (plan/06 §4.3: bundle budget, code-split Replay).
const TrendsTab = lazy(() => import('../features/trends/TrendsTab'));
const ReplayTab = lazy(() => import('../features/replay/ReplayTab'));
// Settings pulls in the zod schema used for client-side validation: keep it out of the first paint.
const SettingsTab = lazy(() => import('../features/settings/SettingsTab'));

export type ProjectTabId = 'overview' | 'handoffs' | 'replay' | 'trends' | 'settings';

export { isRunActive };

function TabFallback() {
  return <Skeleton block height="12rem" announce />;
}

/** Entry point of the `jira:projectPage` surface: loads the bootstrap, then renders the shell. */
export default function ProjectApp({ projectKey }: { projectKey: string }) {
  const boot = useAsync(() => call('getBootstrap', { projectKey }), [projectKey], {
    retry: { attempts: 1 },
    // While a sync is running keep the header (progress, snapshot age) fresh.
    refreshIntervalMs: (data) => (isRunActive(data?.run) ? 4000 : null),
  });

  const reload = boot.reload;
  const refreshBootstrap = useCallback(() => reload(), [reload]);

  if (boot.status === 'error' && boot.error) {
    return (
      <ErrorState
        error={boot.error}
        onRetry={() => {
          void reload();
        }}
        onSignIn={() => {
          window.location.reload();
        }}
      />
    );
  }
  if (boot.data === undefined) {
    return (
      <div className={styles.page}>
        <Skeleton height="2.5rem" width="60%" announce />
        <Skeleton block height="12rem" />
      </div>
    );
  }
  if (!boot.data.perms.browse) {
    return (
      <EmptyState
        headingLevel={2}
        title={t('state.noAccess.title')}
        description={t('state.noAccess.body')}
      />
    );
  }
  return (
    <ProjectShell
      projectKey={projectKey}
      bootstrap={boot.data}
      refreshBootstrap={refreshBootstrap}
    />
  );
}

interface ShellProps {
  projectKey: string;
  bootstrap: BootstrapDTO;
  refreshBootstrap: () => Promise<void>;
}

function ProjectShell({ projectKey, bootstrap, refreshBootstrap }: ShellProps) {
  const defaultMode: Mode = bootstrap.settings.sampleMode ? 'sample' : 'live';
  const [modeOverride, setModeOverride] = useState<Mode | null>(null);
  const mode = modeOverride ?? defaultMode;
  const [tab, setTab] = useState<ProjectTabId>('overview');
  const settingsDirty = useSettingsDirty(projectKey);

  const value = useMemo<ProjectContextValue>(
    () => ({
      projectKey,
      mode,
      setMode: setModeOverride,
      perms: bootstrap.perms,
      bootstrap,
      refreshBootstrap,
    }),
    [projectKey, mode, bootstrap, refreshBootstrap],
  );

  const tabs: TabItem[] = [
    {
      id: 'overview',
      label: t('nav.overview'),
      content: (
        <ErrorBoundary area="overview">
          <OverviewTab />
        </ErrorBoundary>
      ),
    },
    {
      id: 'handoffs',
      label: t('nav.handoffs'),
      content: (
        <ErrorBoundary area="handoffs">
          <HandoffsTab />
        </ErrorBoundary>
      ),
    },
    {
      id: 'replay',
      label: t('nav.replay'),
      content: (
        <ErrorBoundary area="replay">
          <Suspense fallback={<TabFallback />}>
            <ReplayTab projectKey={projectKey} mode={mode} />
          </Suspense>
        </ErrorBoundary>
      ),
    },
    {
      id: 'trends',
      label: t('nav.trends'),
      content: (
        <ErrorBoundary area="trends">
          <Suspense fallback={<TabFallback />}>
            <TrendsTab projectKey={projectKey} mode={mode} canExport={bootstrap.perms.browse} />
          </Suspense>
        </ErrorBoundary>
      ),
    },
    {
      id: 'settings',
      label: settingsDirty ? (
        <>
          {t('nav.settings')}
          <span aria-hidden="true"> •</span>
          <span className={styles.srOnly}>{t('settings.tab.unsaved')}</span>
        </>
      ) : (
        t('nav.settings')
      ),
      content: (
        <ErrorBoundary area="settings">
          <Suspense fallback={<TabFallback />}>
            <SettingsTab />
          </Suspense>
        </ErrorBoundary>
      ),
    },
  ];

  return (
    <ProjectProvider value={value}>
      <OverviewDataProvider navigate={setTab}>
        <div className={styles.page}>
          <ProjectHeader />
          <Tabs
            label={t('nav.label')}
            tabs={tabs}
            value={tab}
            onChange={(id) => {
              setTab(id as ProjectTabId);
            }}
          />
        </div>
      </OverviewDataProvider>
    </ProjectProvider>
  );
}

/** Persistent header: project, snapshot chip, sample toggle, Sync now (admins), sync status + sample banner. */
function ProjectHeader() {
  const { projectKey, mode, setMode, perms } = useProjectContext();
  const action = useSyncAction();
  return (
    <header className={styles.header}>
      <div className={styles.titleRow}>
        <h1 className={styles.title}>{t('app.projectTitle', { project: projectKey })}</h1>
        <div className={styles.controls}>
          <SnapshotChip />
          <Switch
            label={t('header.sampleToggle')}
            checked={mode === 'sample'}
            showState={false}
            onChange={(on) => {
              setMode(on ? 'sample' : 'live');
            }}
          />
          {perms.admin ? (
            <SyncButton action={action} />
          ) : (
            <span className={styles.readOnly}>
              <LockIcon />
              {t('header.readOnly')}
            </span>
          )}
        </div>
      </div>
      {mode === 'sample' ? (
        <Banner tone="info" title={t('state.sample.title')}>
          {t('state.sample.body')}
        </Banner>
      ) : null}
      <SyncStatus action={action} />
    </header>
  );
}
