import type { ReactNode } from 'react';
import { cx } from '@ui/lib/cx';
import { Button } from './Button';
import type { ButtonProps } from './Button';
import styles from './IconButton.module.css';

export interface IconButtonProps extends Omit<
  ButtonProps,
  'children' | 'iconBefore' | 'iconAfter' | 'aria-label'
> {
  /** REQUIRED accessible name (the icon alone is not a name). */
  label: string;
  icon: ReactNode;
}

/** Square icon-only button with a >= 24 x 24 target. Pair with <Tooltip> when the icon is not self-evident. */
export function IconButton({
  label,
  icon,
  variant = 'subtle',
  size = 'md',
  className,
  ...rest
}: IconButtonProps) {
  return (
    <Button
      {...rest}
      variant={variant}
      size={size}
      className={cx(styles.root, size === 'sm' ? styles.sm : styles.md, className)}
      aria-label={label}
    >
      {icon}
    </Button>
  );
}
