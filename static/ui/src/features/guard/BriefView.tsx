import { Fragment } from 'react';
import type { ReactNode } from 'react';
import type { BriefItemDTO, EdgeDetailDTO } from '@shared/defs';
import { appError, fail } from '@shared/result';
import { call } from '@ui/lib/bridge';
import { useAsync } from '@ui/lib/useAsync';
import { useFormatters } from '@ui/lib/format';
import { t } from '@ui/lib/i18n/messages';
import { Badge, TierBadge } from '../../components/Badge';
import { Banner } from '../../components/Banner';
import { CopyButton } from '../../components/CopyButton';
import { CheckIcon, InfoIcon, WarningIcon } from '../../components/Icons';
import { VisuallyHidden } from '../../components/VisuallyHidden';
import { edgeTitle, orderItems, splitEmphasis } from './guardModel';
import { OpenHindsightLink } from './OpenHindsightLink';
import type { ViewBrief } from './guardModel';
import styles from './GuardPanel.module.css';

function Emphasis({ text, tokens }: { text: string; tokens: readonly string[] }) {
  return (
    <>
      {splitEmphasis(text, tokens).map((part, i) =>
        part.strong ? (
          <strong key={i}>{part.text}</strong>
        ) : (
          <Fragment key={i}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}

interface EstimateProps {
  brief: ViewBrief;
  detail: EdgeDetailDTO | undefined;
}

/** One-line estimate. Only backend numbers are used; every rate is shown with its n. */
function EstimateLine({ brief, detail: d }: EstimateProps) {
  const fmt = useFormatters();
  const e = brief.estimate;

  let complete: { rate: number; n: number } | null =
    e.completeRate !== null && e.nComplete !== null
      ? { rate: e.completeRate, n: e.nComplete }
      : null;
  complete ??= d?.rateCompliant ?? null;

  let text: string | null = null;
  let tokens: string[] = [];
  if (e.missingRate !== null && e.nMissing !== null) {
    const rate = fmt.percent(e.missingRate);
    if (complete) {
      const c = fmt.percent(complete.rate);
      text = t('guard.estimate.vsComplete', {
        rate,
        n: fmt.number(e.nMissing),
        complete: c,
        nComplete: fmt.number(complete.n),
      });
      tokens = [rate, c];
    } else {
      text = t('guard.estimate.missing', { rate, n: fmt.number(e.nMissing) });
      tokens = [rate];
    }
  } else if (complete) {
    const rate = fmt.percent(complete.rate);
    text = t('guard.estimate.complete', { rate, n: fmt.number(complete.n) });
    tokens = [rate];
  } else if (d && !brief.baseline && d.n > 0) {
    const rate = fmt.percent(d.rate);
    text = t('guard.estimate.edge', { rate, n: fmt.number(d.n) });
    tokens = [rate];
  }
  if (text === null) return null;
  return (
    <p className={styles.estimate}>
      <Emphasis text={text} tokens={tokens} />
    </p>
  );
}

function ItemRow({ item }: { item: BriefItemDTO }) {
  const state = item.present === false ? 'missing' : item.present === true ? 'present' : 'unknown';
  const icon =
    state === 'missing' ? (
      <WarningIcon size={16} />
    ) : state === 'present' ? (
      <CheckIcon size={16} />
    ) : (
      <InfoIcon size={16} />
    );
  return (
    <li className={`${styles.item} ${styles[state]}`}>
      <div className={styles.itemRow}>
        <span className={styles.statusIcon} aria-hidden="true">
          {icon}
        </span>
        <span className={`${styles.itemLabel} hs-truncate`} title={item.label}>
          {item.label}
        </span>
        <span className={styles.status}>{t(`guard.checklist.status.${state}`)}</span>
      </div>
      {item.evidence.trim() !== '' ? (
        <details className={styles.evidence}>
          <summary>
            {t('guard.checklist.evidence')}
            <VisuallyHidden>{`: ${item.label}`}</VisuallyHidden>
          </summary>
          <p>{item.evidence}</p>
        </details>
      ) : null}
    </li>
  );
}

export interface BriefViewProps {
  brief: ViewBrief;
  projectKey: string;
  sample?: boolean;
  /** Secondary "assign to an AI agent" card: no signals, no link. */
  compact?: boolean;
  copyLabel?: string;
  /** Extra controls rendered next to the copy button. */
  extraActions?: ReactNode;
}

export function BriefView({
  brief,
  projectKey,
  sample = false,
  compact = false,
  copyLabel,
  extraActions,
}: BriefViewProps) {
  const fmt = useFormatters();
  const title = edgeTitle(brief);
  const items = orderItems(brief.items);
  const edgeId = brief.edgeId;
  const lazy = !sample && edgeId !== null && !brief.baseline;
  // Lazy, non-blocking: failure simply omits the comparison / the signal rates' sample size.
  const detailState = useAsync(
    async () =>
      edgeId === null
        ? fail(appError('NOT_FOUND', 'No edge'))
        : call('getEdgeDetail', { projectKey, edgeId, mode: 'live' }),
    [projectKey, edgeId],
    { enabled: lazy, cacheKey: `guard:edge:${projectKey}:${edgeId ?? ''}` },
  );
  const detail = detailState.data;
  const edgeN = brief.edgeN ?? detail?.n ?? null;
  return (
    <div className={styles.root}>
      <div className={styles.head}>
        {sample ? (
          <Badge tone="info">{t('guard.sample.badge')}</Badge>
        ) : brief.baseline ? (
          <Badge tone="neutral">{t('guard.baseline.badge')}</Badge>
        ) : brief.tier !== null ? (
          <TierBadge tier={brief.tier} />
        ) : null}
        {title !== null && !compact ? (
          <h2 className={`${styles.title} hs-truncate`} title={title}>
            {t('guard.title', { edge: title })}
          </h2>
        ) : null}
      </div>
      {brief.baseline && !sample ? <p>{t('guard.baseline.note')}</p> : null}
      {brief.partial ? (
        <Banner tone="warning" title={t('guard.partial.title')}>
          {t('guard.partial.body')}
        </Banner>
      ) : null}
      <EstimateLine brief={brief} detail={detail} />
      <section className={styles.section}>
        <h3 className={styles.sectionHeading}>{t('guard.checklist.heading')}</h3>
        {items.length === 0 ? (
          <p>{t('guard.checklist.empty')}</p>
        ) : (
          <ul className={styles.list}>
            {items.map((item) => (
              <ItemRow key={item.feature} item={item} />
            ))}
          </ul>
        )}
      </section>
      {!compact && brief.commonSignals.length > 0 ? (
        <section className={styles.section}>
          <h3 className={styles.sectionHeading}>{t('guard.signals.heading')}</h3>
          <ul className={styles.signals}>
            {brief.commonSignals.slice(0, 3).map((s) => (
              <li key={s.signal}>
                {edgeN === null
                  ? t('guard.signals.itemNoN', { label: s.label })
                  : t('guard.signals.item', {
                      label: s.label,
                      rate: fmt.percent(s.rate),
                      n: fmt.number(edgeN),
                    })}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className={styles.actions}>
        {brief.note.trim() !== '' ? (
          <CopyButton text={brief.note}>{copyLabel ?? t('guard.copy')}</CopyButton>
        ) : null}
        {extraActions}
        {!compact && !sample ? (
          <OpenHindsightLink projectKey={projectKey}>{t('guard.open')}</OpenHindsightLink>
        ) : null}
      </div>
    </div>
  );
}
