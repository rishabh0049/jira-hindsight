import type { ReactNode } from 'react';
import { t } from '@ui/lib/i18n/messages';
import { cx } from '@ui/lib/cx';
import styles from './EmptyState.module.css';

export interface EmptyStateProps {
  title?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  /** Primary action(s). */
  action?: ReactNode;
  headingLevel?: 2 | 3 | 4;
  className?: string | undefined;
}

export function EmptyState({
  title,
  description,
  icon,
  action,
  headingLevel = 3,
  className,
}: EmptyStateProps) {
  const Heading = `h${headingLevel}` as const;
  return (
    <div className={cx(styles.root, className)}>
      {icon ? <div className={styles.icon}>{icon}</div> : null}
      <Heading className={styles.title}>{title ?? t('state.empty.title')}</Heading>
      <p className={styles.description}>{description ?? t('state.empty.description')}</p>
      {action ? <div className={styles.action}>{action}</div> : null}
    </div>
  );
}
