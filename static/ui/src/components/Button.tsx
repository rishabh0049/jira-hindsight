import type { ComponentPropsWithRef, MouseEvent, ReactNode } from 'react';
import { cx } from '@ui/lib/cx';
import { Spinner } from './Spinner';
import styles from './Button.module.css';

export type ButtonVariant = 'primary' | 'secondary' | 'subtle' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends Omit<ComponentPropsWithRef<'button'>, 'children'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /**
   * Busy: shows a spinner, sets `aria-busy`, and swallows clicks, but stays FOCUSABLE (a disabled button
   * would drop keyboard focus to <body> mid-action).
   */
  loading?: boolean;
  iconBefore?: ReactNode;
  iconAfter?: ReactNode;
  children?: ReactNode;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  iconBefore,
  iconAfter,
  children,
  className,
  type = 'button',
  onClick,
  ...rest
}: ButtonProps) {
  const handleClick = (event: MouseEvent<HTMLButtonElement>): void => {
    if (loading) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };
  return (
    <button
      {...rest}
      type={type}
      className={cx(
        styles.root,
        styles[variant],
        styles[size],
        loading && styles.loading,
        className,
      )}
      aria-busy={loading || undefined}
      onClick={handleClick}
    >
      {loading ? <Spinner size="sm" decorative /> : iconBefore}
      {children === undefined ? null : <span className={styles.label}>{children}</span>}
      {iconAfter}
    </button>
  );
}
