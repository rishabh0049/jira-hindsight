import { useId } from 'react';
import type { ReactNode } from 'react';
import { cx } from '@ui/lib/cx';
import styles from './Card.module.css';

export interface CardProps {
  /** Visible heading; also names the region via `aria-labelledby`. */
  heading?: ReactNode;
  headingLevel?: 2 | 3 | 4 | 5;
  /** Right-aligned controls in the header row. */
  actions?: ReactNode;
  as?: 'section' | 'article' | 'div';
  /** Remove body padding (tables, charts that bleed to the edge). */
  flush?: boolean;
  className?: string | undefined;
  children?: ReactNode;
}

export function Card({
  heading,
  headingLevel = 3,
  actions,
  as: Tag = 'section',
  flush = false,
  className,
  children,
}: CardProps) {
  const headingId = useId();
  const Heading = `h${headingLevel}` as const;
  const hasHeading = heading !== undefined && heading !== null && heading !== false;
  return (
    <Tag
      className={cx(styles.root, className)}
      {...(hasHeading && Tag !== 'div' ? { 'aria-labelledby': headingId } : {})}
    >
      {hasHeading || actions ? (
        <div className={styles.header}>
          {hasHeading ? (
            <Heading id={headingId} className={styles.heading}>
              {heading}
            </Heading>
          ) : null}
          {actions ? <div className={styles.actions}>{actions}</div> : null}
        </div>
      ) : null}
      <div className={cx(styles.body, flush && styles.flush)}>{children}</div>
    </Tag>
  );
}
