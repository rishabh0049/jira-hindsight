import type { CSSProperties } from 'react';
import type { EdgeDetailDTO, LearnedItemDTO } from '@shared/defs';
import { Badge } from '@ui/components/Badge';
import { useFormatters } from '@ui/lib/format';
import { t } from '@ui/lib/i18n/messages';
import { lossStep, lossVar } from '@ui/lib/lossRamp';
import styles from './EdgeDrawer.module.css';

type Vars = CSSProperties & { '--w'?: string; '--c'?: string };

function PairBar({ label, rate, valueText }: { label: string; rate: number; valueText: string }) {
  const style: Vars = {
    '--w': `${Math.round(Math.min(1, Math.max(0, rate)) * 100)}%`,
    '--c': lossVar(lossStep(rate)),
  };
  return (
    <div className={styles.pairRow}>
      <span className={styles.pairLabel}>{label}</span>
      <span className={styles.track} aria-hidden="true">
        <span className={styles.fill} style={style} />
      </span>
      <span className={styles.pairValue}>{valueText}</span>
    </div>
  );
}

function Item({ item }: { item: LearnedItemDTO }) {
  const f = useFormatters();
  return (
    <li className={styles.learnedItem}>
      <h4 className={styles.itemTitle}>{item.label}</h4>
      {/* The backend's evidence sentence, verbatim (a React text node, never HTML). */}
      <p className={styles.evidence}>{item.evidence}</p>
      <PairBar
        label={t('edge.learned.missing')}
        rate={item.rateMissing}
        valueText={f.rate(item.rateMissing, item.nM)}
      />
      <PairBar
        label={t('edge.learned.present')}
        rate={item.ratePresent}
        valueText={f.rate(item.ratePresent, item.nP)}
      />
    </li>
  );
}

export function LearnedChecklist({ detail }: { detail: EdgeDetailDTO }) {
  const f = useFormatters();
  return (
    <div className={styles.stackY}>
      {detail.baseline ? (
        <>
          <Badge tone="neutral">{t('edge.baseline.label')}</Badge>
          <p>{t('edge.baseline.body')}</p>
          <ul className={styles.plainList}>
            {detail.baselineFeatures.map((b) => (
              <li key={b.feature}>{b.label}</li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <p className={styles.muted}>{t('edge.learned.intro')}</p>
          {detail.learned.length === 0 ? (
            <p>{t('edge.learned.empty')}</p>
          ) : (
            <ul className={styles.plainList}>
              {detail.learned.map((item) => (
                <Item key={item.feature} item={item} />
              ))}
            </ul>
          )}
        </>
      )}
      {detail.rateCompliant ? (
        <p className={styles.compliant}>
          {t('edge.compliant', {
            overall: f.rate(detail.rate, detail.n),
            complete: f.rate(detail.rateCompliant.rate, detail.rateCompliant.n),
          })}
        </p>
      ) : null}
    </div>
  );
}
