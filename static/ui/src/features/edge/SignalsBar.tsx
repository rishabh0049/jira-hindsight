import type { CSSProperties } from 'react';
import type { EdgeDetailDTO } from '@shared/defs';
import { useFormatters } from '@ui/lib/format';
import { t } from '@ui/lib/i18n/messages';
import styles from './EdgeDrawer.module.css';

const SERIES = ['brand', 'info', 'success', 'warning', 'danger', 'neutral'] as const;

type Vars = CSSProperties & { '--w'?: string; '--c'?: string };

/** Stacked bar (decorative) + a legend list that carries every value as text. */
export function SignalsBar({ detail }: { detail: EdgeDetailDTO }) {
  const f = useFormatters();
  const signals = [...detail.signals].sort((a, b) => b.rate - a.rate);
  const total = signals.reduce((s, x) => s + x.rate, 0);
  if (signals.length === 0 || total <= 0) {
    return <p>{t('edge.signals.empty')}</p>;
  }
  return (
    <div className={styles.series}>
      <div className={styles.stack} aria-hidden="true">
        {signals.map((s, i) => {
          const style: Vars = {
            '--w': `${(s.rate / total) * 100}%`,
            '--c': `var(--hs-series-${SERIES[i % SERIES.length] ?? 'neutral'})`,
          };
          return <span key={s.signal} className={styles.segment} style={style} />;
        })}
      </div>
      <ul className={styles.legend}>
        {signals.map((s, i) => {
          const style: Vars = {
            '--c': `var(--hs-series-${SERIES[i % SERIES.length] ?? 'neutral'})`,
          };
          return (
            <li key={s.signal}>
              <span className={styles.swatch} style={style} aria-hidden="true" />
              {t('edge.signals.item', { label: s.label, value: f.rate(s.rate, detail.k) })}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
