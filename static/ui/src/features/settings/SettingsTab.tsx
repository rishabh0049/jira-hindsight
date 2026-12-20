import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SettingsDTO } from '@shared/defs';
import { useProjectContext } from '@ui/app/ProjectContext';
import { Banner } from '@ui/components/Banner';
import { Button } from '@ui/components/Button';
import { Card } from '@ui/components/Card';
import { LockIcon } from '@ui/components/Icons';
import { LiveRegion, useLiveMessage } from '@ui/components/LiveRegion';
import { NumberField } from '@ui/components/NumberField';
import { Switch } from '@ui/components/Switch';
import { call } from '@ui/lib/bridge';
import { errorCopy, t, tc } from '@ui/lib/i18n/messages';
import { useOverviewData } from '../overview/OverviewData';
import { DangerZone } from './DangerZone';
import { OperationsPanel } from './OperationsPanel';
import { StageMapping } from './StageMapping';
import { TagListField } from './TagListField';
import {
  FIELD_KEYS,
  FIELD_LABEL,
  MAX_FOR,
  draftFromSettings,
  entryValidator,
  isDirty,
  serverFieldErrors,
  validateDraft,
} from './draft';
import { clearStoredDraft, getStoredDraft, storeDraft } from './draftStore';
import type { Draft, FieldErrors, FieldKey } from './draft';
import styles from './Settings.module.css';

const validateIssueType = entryValidator('issueTypes');
const validateAgent = entryValidator('agentAccountIds');
const validateLexicon = entryValidator('extraLexicon');

/** Settings tab. Remounts the form whenever the saved version changes, so it can never show stale values. */
export default function SettingsTab() {
  const { bootstrap } = useProjectContext();
  // The notice and the live region outlive the remount that follows a successful save.
  const [notice, setNotice] = useState<string | null>(null);
  const [message, announce] = useLiveMessage(8000);
  return (
    <>
      <SettingsForm
        key={bootstrap.settings.version}
        settings={bootstrap.settings}
        notice={notice}
        setNotice={setNotice}
        announce={announce}
      />
      <LiveRegion message={message} />
    </>
  );
}

interface FormProps {
  settings: SettingsDTO;
  notice: string | null;
  setNotice: (notice: string | null) => void;
  announce: (text: string) => void;
}

function SettingsForm({ settings, notice, setNotice, announce }: FormProps) {
  const { projectKey, perms, refreshBootstrap } = useProjectContext();
  const overview = useOverviewData();
  const readOnly = !perms.admin;
  const baseline = useMemo(() => draftFromSettings(settings), [settings]);

  const restored = getStoredDraft(projectKey);
  const staleDraft = restored !== undefined && restored.baseVersion !== settings.version;
  const [draft, setDraft] = useState<Draft>(() =>
    restored !== undefined && !staleDraft ? restored.draft : baseline,
  );
  const [conflict, setConflict] = useState(staleDraft);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [serverErrors, setServerErrors] = useState<FieldKey[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [enabling, setEnabling] = useState(false);
  const [enableError, setEnableError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const dirty = isDirty(draft, baseline);
  const validation = useMemo(() => validateDraft(draft), [draft]);
  const clientErrors: FieldErrors = validation.ok ? {} : validation.errors;
  const errors: FieldErrors = { ...clientErrors };
  for (const k of serverErrors) errors[k] ??= t('settings.err.server');
  const visible = (k: FieldKey): string | undefined =>
    showErrors || serverErrors.includes(k) ? errors[k] : undefined;

  // Keep edits when the user switches tabs; drop the stored draft once it equals the saved values.
  useEffect(() => {
    if (dirty) storeDraft(projectKey, { baseVersion: settings.version, draft });
    else clearStoredDraft(projectKey);
  }, [dirty, draft, projectKey, settings.version]);

  // A real `beforeunload` is ignored in sandboxed iframes, but costs nothing where it is honoured.
  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => {
      window.removeEventListener('beforeunload', handler);
    };
  }, [dirty]);

  const update = useCallback(
    <K extends FieldKey>(key: K, value: Draft[K]): void => {
      setDraft((d) => ({ ...d, [key]: value }));
      setServerErrors((list) => list.filter((k) => k !== key));
      setNotice(null);
    },
    [setNotice],
  );

  const focusField = (key: FieldKey): void => {
    const wrapper = formRef.current?.querySelector<HTMLElement>(`[data-field="${key}"]`);
    const target = wrapper?.querySelector<HTMLElement>('input, select, textarea, button');
    target?.focus();
  };

  const reload = async (): Promise<void> => {
    clearStoredDraft(projectKey);
    setDraft(baseline);
    setConflict(false);
    setShowErrors(false);
    setServerErrors([]);
    setSaveError(null);
    setNotice(null);
    await refreshBootstrap();
    announce(t('settings.dirty.discarded'));
  };

  const discard = (): void => {
    clearStoredDraft(projectKey);
    setDraft(baseline);
    setShowErrors(false);
    setServerErrors([]);
    setSaveError(null);
    announce(t('settings.dirty.discarded'));
  };

  const save = async (): Promise<void> => {
    // Guards: permission → client validation (same schema as the server) → request.
    if (!perms.admin || saving || conflict) return;
    setSaveError(null);
    setNotice(null);
    if (!validation.ok) {
      setShowErrors(true);
      const failed = FIELD_KEYS.filter((k) => validation.errors[k] !== undefined);
      announce(tc('settings.err.summary.announce', failed.length, { count: failed.length }));
      const first = failed[0];
      if (first !== undefined) focusField(first);
      return;
    }
    setSaving(true);
    try {
      const r = await call('saveSettings', {
        projectKey,
        expectedVersion: settings.version,
        settings: validation.input,
      });
      if (r.success) {
        clearStoredDraft(projectKey);
        setShowErrors(false);
        setNotice(t('settings.saved'));
        announce(t('settings.saved'));
        await refreshBootstrap();
        void overview.state.reload();
        return;
      }
      if (r.error.code === 'CONFLICT') {
        setConflict(true);
        announce(t('state.conflict.title'));
      } else if (r.error.code === 'VALIDATION') {
        const fields = serverFieldErrors(r.error.details);
        setServerErrors(fields);
        setShowErrors(true);
        setSaveError(t('settings.saveFailed'));
        announce(
          fields.length > 0
            ? tc('settings.err.summary.announce', fields.length, { count: fields.length })
            : t('settings.saveFailed'),
        );
        const first = fields[0];
        if (first !== undefined) focusField(first);
      } else {
        const text = `${t('settings.saveFailed')} ${errorCopy(r.error.code).message}`;
        setSaveError(text);
        announce(text);
      }
    } finally {
      setSaving(false);
    }
  };

  const enable = async (): Promise<void> => {
    if (!perms.admin) return;
    setEnabling(true);
    setEnableError(null);
    const r = await call('enableProject', { projectKey });
    if (r.success) {
      announce(t('settings.enable.done'));
      await refreshBootstrap();
    } else {
      const text = `${t('settings.enable.failed')} ${errorCopy(r.error.code).message}`;
      setEnableError(text);
      announce(text);
    }
    setEnabling(false);
  };

  const failedFields = FIELD_KEYS.filter((k) => visible(k) !== undefined);

  return (
    <div className={styles.page}>
      <h2>{t('settings.title')}</h2>
      {readOnly ? (
        <p className={styles.readOnly}>
          <LockIcon />
          {t('settings.readOnly')}
        </p>
      ) : null}

      <Card heading={t('settings.status.title')} headingLevel={3}>
        <div className={styles.row}>
          <p>
            {settings.enabled
              ? t('settings.status.on')
              : readOnly
                ? `${t('settings.status.off')} ${t('settings.status.offMember')}`
                : t('settings.status.off')}
          </p>
          {!settings.enabled && perms.admin ? (
            <Button
              variant="primary"
              loading={enabling}
              onClick={() => {
                void enable();
              }}
            >
              {t('overview.enable.action')}
            </Button>
          ) : null}
        </div>
        {enableError ? <Banner tone="error">{enableError}</Banner> : null}
      </Card>

      {conflict ? (
        <Banner
          tone="warning"
          title={t('state.conflict.title')}
          actions={
            <Button
              variant="primary"
              onClick={() => {
                void reload();
              }}
            >
              {t('state.conflict.action')}
            </Button>
          }
        >
          {t('state.conflict.body')}
        </Banner>
      ) : null}

      {showErrors && failedFields.length > 0 ? (
        <Banner tone="error" title={t('settings.err.summary.title')}>
          <p>{t('settings.err.summary.body')}</p>
          <ul className={styles.plainList}>
            {failedFields.map((k) => (
              <li key={k}>
                <button
                  type="button"
                  className={styles.linkButton}
                  onClick={() => {
                    focusField(k);
                  }}
                >
                  {t(FIELD_LABEL[k])}
                </button>
                {': '}
                {visible(k)}
              </li>
            ))}
          </ul>
        </Banner>
      ) : null}
      {saveError && failedFields.length === 0 ? <Banner tone="error">{saveError}</Banner> : null}
      {notice ? (
        <Banner
          tone="success"
          onDismiss={() => {
            setNotice(null);
          }}
        >
          {notice}
        </Banner>
      ) : null}

      <form
        ref={formRef}
        className={styles.form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Card heading={t('settings.analysis.title')} headingLevel={3}>
          <div className={styles.grid}>
            <div data-field="windowHours">
              <NumberField
                label={t('settings.window.label')}
                unit={t('settings.window.unit')}
                hint={t('settings.window.hint')}
                value={draft.windowHours}
                min={1}
                max={336}
                disabled={readOnly}
                error={visible('windowHours')}
                onChange={(v) => {
                  update('windowHours', v);
                }}
              />
            </div>
            <div data-field="lossThreshold">
              <NumberField
                label={t('settings.threshold.label')}
                unit={t('settings.threshold.unit')}
                hint={t('settings.threshold.hint')}
                value={draft.lossThreshold}
                min={5}
                max={60}
                disabled={readOnly}
                error={visible('lossThreshold')}
                onChange={(v) => {
                  update('lossThreshold', v);
                }}
              />
            </div>
            <div data-field="lookbackDays">
              <NumberField
                label={t('settings.lookback.label')}
                unit={t('settings.lookback.unit')}
                hint={t('settings.lookback.hint')}
                value={draft.lookbackDays}
                min={14}
                max={365}
                disabled={readOnly}
                error={visible('lookbackDays')}
                onChange={(v) => {
                  update('lookbackDays', v);
                }}
              />
            </div>
          </div>
          <div data-field="sampleMode" className={styles.switchRow}>
            <Switch
              label={t('settings.sampleMode.label')}
              hint={t('settings.sampleMode.hint')}
              checked={draft.sampleMode}
              disabled={readOnly}
              onChange={(v) => {
                update('sampleMode', v);
              }}
            />
          </div>
        </Card>

        <div data-field="statusOverrides">
          <StageMapping
            statuses={settings.statuses}
            savedOverrides={settings.statusOverrides}
            overrides={draft.statusOverrides}
            disabled={readOnly}
            error={visible('statusOverrides')}
            onChange={(next) => {
              update('statusOverrides', next);
              if (Object.keys(next).length === 0) announce(t('settings.mapping.resetDone'));
            }}
          />
        </div>

        <Card heading={t('settings.issueTypes.label')} headingLevel={3}>
          <div data-field="issueTypes">
            <TagListField
              label={t('settings.issueTypes.label')}
              hint={t('settings.issueTypes.hint')}
              addLabel={t('settings.issueTypes.add')}
              values={draft.issueTypes}
              max={MAX_FOR.issueTypes}
              validate={validateIssueType}
              disabled={readOnly}
              error={visible('issueTypes')}
              onChange={(v) => {
                update('issueTypes', v);
              }}
            />
          </div>
        </Card>

        {perms.admin ? (
          <Card heading={t('settings.agents.label')} headingLevel={3}>
            <div data-field="agentAccountIds">
              <TagListField
                label={t('settings.agents.label')}
                hint={t('settings.agents.hint')}
                addLabel={t('settings.agents.add')}
                values={draft.agentAccountIds}
                max={MAX_FOR.agentAccountIds}
                validate={validateAgent}
                disabled={readOnly}
                error={visible('agentAccountIds')}
                mono
                onChange={(v) => {
                  update('agentAccountIds', v);
                }}
              />
            </div>
          </Card>
        ) : null}

        <Card heading={t('settings.lexicon.label')} headingLevel={3}>
          <div data-field="extraLexicon">
            <TagListField
              label={t('settings.lexicon.label')}
              hint={t('settings.lexicon.hint')}
              addLabel={t('settings.lexicon.add')}
              values={draft.extraLexicon}
              max={MAX_FOR.extraLexicon}
              validate={validateLexicon}
              disabled={readOnly}
              error={visible('extraLexicon')}
              onChange={(v) => {
                update('extraLexicon', v);
              }}
            />
          </div>
        </Card>

        {readOnly ? null : (
          <div className={styles.saveBar} role="group" aria-label={t('settings.title')}>
            {dirty ? (
              <p className={styles.dirty}>
                <strong>{t('settings.dirty.title')}</strong> {t('settings.dirty.body')}
              </p>
            ) : null}
            <div className={styles.row}>
              <Button
                type="submit"
                variant="primary"
                loading={saving}
                disabled={!dirty || conflict}
              >
                {saving ? t('settings.saving') : t('settings.save')}
              </Button>
              <Button variant="secondary" disabled={!dirty} onClick={discard}>
                {t('settings.dirty.discard')}
              </Button>
            </div>
          </div>
        )}
      </form>

      <OperationsPanel />

      {perms.admin ? (
        <DangerZone
          onPurged={async () => {
            clearStoredDraft(projectKey);
            await overview.state.reload();
          }}
        />
      ) : null}
    </div>
  );
}
