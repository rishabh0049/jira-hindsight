import type { ElementType, ReactNode } from 'react';
import styles from './VisuallyHidden.module.css';

export interface VisuallyHiddenProps {
  children: ReactNode;
  as?: ElementType;
  id?: string;
}

/** Content for assistive tech only (still in the accessibility tree, off-screen visually). */
export function VisuallyHidden({ children, as: Tag = 'span', id }: VisuallyHiddenProps) {
  return (
    <Tag className={styles.root} {...(id === undefined ? {} : { id })}>
      {children}
    </Tag>
  );
}
