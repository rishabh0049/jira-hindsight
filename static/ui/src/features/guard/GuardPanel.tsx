import { useEffect, useMemo, useRef, useState } from 'react';
import type { BriefDTO } from '@shared/defs';
import { fail, ok } from '@shared/result';
import type { Result } from '@shared/result';
import { call } from '@ui/lib/bridge';
import { t } from '@ui/lib/i18n/messages';
import { useIssueChanged } from '@ui/lib/issueEvents';
import { log } from '@ui/lib/log';
import { useAsync } from '@ui/lib/useAsync';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { Skeleton } from '../../components/Skeleton';
import { BriefView } from './BriefView';
import { OpenHindsightLink } from './OpenHindsightLink';
import { sampleBriefFromEdge } from './guardModel';
import styles from './GuardPanel.module.css';

/** Edge used for the "Preview with sample" rendering (always part of the generated sample data). */
const SAMPLE_EDGE = 'build>review';

const seenThisSession = new Set<string>();

/** Tests only: forget which issues were already reported as seen. */
export function resetGuardSeen(): void {
  seenThisSession.clear();
}

/** Fire-and-forget, once per issue per session. Failures are swallowed (analytics must never break the panel). */
function markSeenOnce(issueKey: string, edgeId: string): void {
  const key = `${issueKey}|${edgeId}`;
  if (seenThisSession.has(key)) return;
  seenThisSession.add(key);
  void call('markGuardSeen', { issueKey, edgeId }).then(
    (result) => {
      if (!result.success)
        log.warn('[guard.markGuardSeen] not recorded', { code: result.error.code });
    },
    () => undefined,
  );
}

type Loaded = { kind: 'notEnabled'; admin: boolean } | { kind: 'brief'; brief: BriefDTO };

function Loading() {
  return (
    <div className={styles.skeleton} aria-busy="true">
      <Skeleton width="40%" height="1.5rem" announce label={t('guard.loading')} />
      <Skeleton lines={2} />
      <Skeleton lines={3} />
    </div>
  );
}

/**
 * Guard issue panel (`jira:issuePanel`, viewportSize medium). Single column, 320 px safe (EC-84).
 * Props contract is imported lazily by `Root`: do not change it.
 */
export default function GuardPanel(props: { issueKey: string; projectKey: string }) {
  const { issueKey, projectKey } = props;
  const [preview, setPreview] = useState(false);

  const main = useAsync<Loaded>(
    async (): Promise<Result<Loaded>> => {
      const [boot, brief] = await Promise.all([
        call('getBootstrap', { projectKey }),
        call('getGuardBrief', { issueKey }),
      ]);
      if (boot.success && !boot.data.settings.enabled) {
        return ok({ kind: 'notEnabled', admin: boot.data.perms.admin });
      }
      return brief.success ? ok({ kind: 'brief', brief: brief.data }) : fail(brief.error);
    },
    [issueKey, projectKey],
    { enabled: !preview },
  );

  // The user just edited the issue (e.g. added the missing field): re-read the brief while the old one stays on
  // screen. A read of the CURRENT issue that began after the change is already fresh (e.g. Root re-read the context
  // and switched issue), so it is not repeated.
  const loadStartedAt = useRef(0);
  useEffect(() => {
    loadStartedAt.current = Date.now();
  }, [issueKey, projectKey]);
  const reloadMain = main.reload;
  useIssueChanged((changedAt) => {
    if (loadStartedAt.current >= changedAt) return;
    void reloadMain();
  }, !preview);

  const sample = useAsync(
    () => call('getEdgeDetail', { projectKey, edgeId: SAMPLE_EDGE, mode: 'sample' }),
    [projectKey],
    { enabled: preview },
  );

  const liveBrief = main.data?.kind === 'brief' ? main.data.brief : null;
  const seenEdge = liveBrief?.edgeId ?? null;
  useEffect(() => {
    if (!preview && seenEdge !== null) markSeenOnce(issueKey, seenEdge);
  }, [preview, issueKey, seenEdge]);

  const sampleBrief = useMemo(
    () => (sample.data ? sampleBriefFromEdge(sample.data) : null),
    [sample.data],
  );

  const exitPreview = (
    <Button
      size="sm"
      onClick={() => {
        setPreview(false);
      }}
    >
      {t('guard.sample.exit')}
    </Button>
  );

  if (preview) {
    if (sample.status === 'error' && sample.error) {
      return (
        <ErrorState
          compact
          title={t('guard.error.title')}
          error={sample.error}
          onRetry={() => {
            void sample.reload();
          }}
        />
      );
    }
    if (sampleBrief === null) return <Loading />;
    return (
      <div>
        <Banner tone="info" title={t('guard.sample.title')} actions={exitPreview}>
          {t('guard.sample.body')}
        </Banner>
        <BriefView brief={sampleBrief} projectKey={projectKey} sample />
      </div>
    );
  }

  if (main.status === 'error' && main.error) {
    return (
      <ErrorState
        compact
        title={t('guard.error.title')}
        error={main.error}
        onRetry={() => {
          void main.reload();
        }}
      />
    );
  }
  const data = main.data;
  if (data === undefined) return <Loading />;

  if (data.kind === 'notEnabled') {
    return (
      <EmptyState
        headingLevel={2}
        title={t('state.notEnabled.title', { project: projectKey })}
        description={
          data.admin ? t('state.notEnabled.bodyAdmin') : t('state.notEnabled.bodyMember')
        }
        action={
          <div className={styles.actions}>
            <Button
              variant="primary"
              onClick={() => {
                setPreview(true);
              }}
            >
              {t('guard.sample.start')}
            </Button>
            {data.admin ? (
              <OpenHindsightLink projectKey={projectKey}>
                {t('guard.openSettings')}
              </OpenHindsightLink>
            ) : null}
          </div>
        }
      />
    );
  }

  const brief = data.brief;
  if (brief.tier === 'None' || brief.next === null) {
    return (
      <EmptyState
        headingLevel={2}
        title={t('guard.done.title')}
        description={t('guard.done.body')}
      />
    );
  }
  return (
    <div>
      <BriefView brief={brief} projectKey={projectKey} />
      {brief.agentEdge ? (
        <div className={styles.agent}>
          <Card heading={t('guard.agent.heading')} headingLevel={3}>
            <BriefView
              brief={brief.agentEdge}
              projectKey={projectKey}
              compact
              copyLabel={t('guard.copyAgent')}
            />
          </Card>
        </div>
      ) : null}
    </div>
  );
}
