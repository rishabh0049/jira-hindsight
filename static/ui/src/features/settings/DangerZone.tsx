import { useRef, useState } from 'react';
import { useProjectContext } from '@ui/app/ProjectContext';
import { Banner } from '@ui/components/Banner';
import { Button } from '@ui/components/Button';
import { Card } from '@ui/components/Card';
import { Dialog } from '@ui/components/Dialog';
import { Field } from '@ui/components/Field';
import { LiveRegion, useLiveMessage } from '@ui/components/LiveRegion';
import { call } from '@ui/lib/bridge';
import { useFormatters } from '@ui/lib/format';
import { errorCopy, t } from '@ui/lib/i18n/messages';
import { clearAsyncCache } from '@ui/lib/useAsync';
import controlStyles from '@ui/components/Control.module.css';
import styles from './Settings.module.css';

export const CONFIRM_WORD = 'DELETE';

/** Purge: a confirm dialog that requires typing DELETE; the result is announced and shown as a banner. */
export function DangerZone({ onPurged }: { onPurged: () => Promise<void> }) {
  const { projectKey, refreshBootstrap } = useProjectContext();
  const f = useFormatters();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [message, announce] = useLiveMessage(8000);
  const input = useRef<HTMLInputElement>(null);

  const close = (): void => {
    if (busy) return;
    setOpen(false);
    setTyped('');
    setError(null);
  };

  const purge = async (): Promise<void> => {
    if (typed !== CONFIRM_WORD) return;
    setBusy(true);
    setError(null);
    const r = await call('purgeData', { projectKey, confirm: CONFIRM_WORD });
    setBusy(false);
    if (!r.success) {
      const text = `${t('settings.danger.failed')} ${errorCopy(r.error.code).message}`;
      setError(text);
      announce(text);
      return;
    }
    const text = t('settings.danger.done', { count: f.number(r.data.deleted) });
    clearAsyncCache();
    setOpen(false);
    setTyped('');
    setResult(text);
    announce(text);
    await onPurged();
    await refreshBootstrap();
  };

  return (
    <Card heading={t('settings.danger.title')} headingLevel={3} className={styles.danger}>
      <p>{t('settings.danger.body')}</p>
      <div className={styles.row}>
        <Button
          variant="danger"
          onClick={() => {
            setOpen(true);
          }}
        >
          {t('settings.danger.action')}
        </Button>
      </div>
      {result ? (
        <Banner
          tone="success"
          onDismiss={() => {
            setResult(null);
          }}
        >
          {result}
        </Banner>
      ) : null}
      <LiveRegion message={message} />
      <Dialog
        open={open}
        onClose={close}
        role="alertdialog"
        size="sm"
        title={t('settings.danger.dialogTitle', { project: projectKey })}
        description={t('settings.danger.dialogBody')}
        initialFocusRef={input}
        footer={
          <>
            <Button variant="secondary" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="danger"
              loading={busy}
              disabled={typed !== CONFIRM_WORD}
              onClick={() => {
                void purge();
              }}
            >
              {t('settings.danger.confirm')}
            </Button>
          </>
        }
      >
        <Field label={t('settings.danger.confirmLabel')} hint={t('settings.danger.confirmHint')}>
          {(control) => (
            <input
              {...control}
              ref={input}
              type="text"
              autoComplete="off"
              spellCheck={false}
              className={controlStyles.control}
              value={typed}
              onChange={(event) => {
                setTyped(event.target.value);
              }}
            />
          )}
        </Field>
        {error ? <Banner tone="error">{error}</Banner> : null}
      </Dialog>
    </Card>
  );
}
