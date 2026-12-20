import { t } from '@ui/lib/i18n/messages';
import { cx } from '@ui/lib/cx';
import { VisuallyHidden } from './VisuallyHidden';
import styles from './Spinner.module.css';

export interface SpinnerProps {
  /** Accessible label (announced politely). Default "Loading…". */
  label?: string;
  size?: 'sm' | 'md' | 'lg';
  /** Hide from assistive tech (use inside a control that already communicates busy state). */
  decorative?: boolean;
  className?: string | undefined;
}

export function Spinner({ label, size = 'md', decorative = false, className }: SpinnerProps) {
  const ring = (
    <svg className={styles.ring} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle className={styles.track} cx="12" cy="12" r="9" />
      <circle className={styles.arc} cx="12" cy="12" r="9" />
    </svg>
  );
  if (decorative) {
    return (
      <span className={cx(styles.root, styles[size], className)} aria-hidden="true">
        {ring}
      </span>
    );
  }
  return (
    <span className={cx(styles.root, styles[size], className)} role="status">
      {ring}
      <VisuallyHidden>{label ?? t('common.loading')}</VisuallyHidden>
    </span>
  );
}
