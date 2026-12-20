import type { CSSProperties } from 'react';
import { t } from '@ui/lib/i18n/messages';
import { cx } from '@ui/lib/cx';
import { VisuallyHidden } from './VisuallyHidden';
import styles from './Skeleton.module.css';

export interface SkeletonProps {
  /** Number of text-like bars. Default 1. */
  lines?: number;
  /** CSS length (e.g. `'60%'`, `'12rem'`). Default 100%. */
  width?: string;
  /** CSS length for each bar. Default `1em`. */
  height?: string;
  /** Render as a block (card/chart placeholder) instead of text lines. */
  block?: boolean;
  /** Announce a polite "Loading…" status (use once per loading region, not per skeleton). */
  announce?: boolean;
  label?: string;
  className?: string | undefined;
}

type SizeVars = CSSProperties & { '--sk-w'?: string; '--sk-h'?: string };

/** Loading placeholder. Decorative by default; dynamic sizes go through CSS custom properties (CSP-safe). */
export function Skeleton({
  lines = 1,
  width,
  height,
  block = false,
  announce = false,
  label,
  className,
}: SkeletonProps) {
  const style: SizeVars = {};
  if (width !== undefined) style['--sk-w'] = width;
  if (height !== undefined) style['--sk-h'] = height;
  const count = block ? 1 : Math.max(1, Math.floor(lines));
  const bars = Array.from({ length: count }, (_, i) => (
    <span
      key={i}
      className={cx(
        styles.bar,
        block && styles.block,
        !block && i === count - 1 && count > 1 && styles.last,
      )}
      style={style}
    />
  ));
  return (
    <span
      className={cx(styles.root, className)}
      aria-busy="true"
      {...(announce ? { role: 'status' } : {})}
    >
      {announce ? <VisuallyHidden>{label ?? t('common.loading')}</VisuallyHidden> : null}
      <span className={styles.bars} aria-hidden="true">
        {bars}
      </span>
    </span>
  );
}
