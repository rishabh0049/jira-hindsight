import { useProjectContext } from '@ui/app/ProjectContext';
import { Banner } from '@ui/components/Banner';
import { Button } from '@ui/components/Button';
import { CopyButton } from '@ui/components/CopyButton';
import { Skeleton } from '@ui/components/Skeleton';
import { fetchIssueSummaries } from '@ui/lib/bridge';
import { t } from '@ui/lib/i18n/messages';
import { useAsync } from '@ui/lib/useAsync';
import { ISSUE_KEY_RE } from '@shared/vocab';
import styles from './EdgeDrawer.module.css';

/**
 * Example work items. `keys` are already permission-filtered by the backend; summaries are fetched client-side
 * as the viewing user, so anything they cannot browse is simply absent. Summary text is untrusted: it is only
 * ever rendered as a React text node. No links: sandboxed iframes cannot open popups / navigate the top frame,
 * so each key gets a copy button instead.
 */
export function Examples({ keys }: { keys: readonly string[] }) {
  const { mode } = useProjectContext();
  const valid = keys.filter((k) => ISSUE_KEY_RE.test(k));
  const joined = valid.join(',');
  const summaries = useAsync(() => fetchIssueSummaries(valid), [joined, mode], {
    enabled: mode === 'live' && valid.length > 0,
  });

  if (mode === 'sample') {
    return (
      <>
        <p className={styles.muted}>{t('edge.examples.sample')}</p>
        <ul className={styles.plainList}>
          {valid.map((key) => (
            <li key={key}>
              <code>{key}</code>
            </li>
          ))}
        </ul>
      </>
    );
  }
  if (valid.length === 0) return <p>{t('edge.examples.none')}</p>;
  if (summaries.data === undefined) {
    if (summaries.status === 'error') {
      return (
        <Banner
          tone="warning"
          actions={
            <Button
              variant="secondary"
              onClick={() => {
                void summaries.reload();
              }}
            >
              {t('common.retry')}
            </Button>
          }
        >
          {t('edge.examples.failed')}
        </Banner>
      );
    }
    return (
      <Skeleton
        lines={3}
        announce
        label={t('state.loading.label', { what: t('edge.examples.loading') })}
      />
    );
  }
  if (summaries.data.length === 0) return <p>{t('edge.examples.none')}</p>;
  return (
    <>
      <p className={styles.muted}>{t('edge.examples.intro')}</p>
      <ul className={styles.examples}>
        {summaries.data.map((issue) => (
          <li key={issue.key} className={styles.example}>
            <code className={styles.key}>{issue.key}</code>
            <span className={styles.exampleText}>
              <span className={styles.truncate} title={issue.summary}>
                {issue.summary}
              </span>
              {issue.status === '' ? null : (
                <span className={styles.muted}>
                  {t('edge.examples.status', { status: issue.status })}
                </span>
              )}
            </span>
            <CopyButton
              text={issue.key}
              size="sm"
              aria-label={t('edge.examples.copyLabel', { key: issue.key })}
            >
              {t('edge.examples.copy')}
            </CopyButton>
          </li>
        ))}
      </ul>
    </>
  );
}
