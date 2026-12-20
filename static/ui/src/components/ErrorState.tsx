import type { AppError } from '@shared/result';
import { ERROR_ACTION_LABEL, errorCopyFor, t } from '@ui/lib/i18n/messages';
import { cx } from '@ui/lib/cx';
import { Button } from './Button';
import { ErrorIcon } from './Icons';
import styles from './ErrorState.module.css';

export interface ErrorStateProps {
  error: Pick<AppError, 'code' | 'details'>;
  /** Heading override; default "Something went wrong". */
  title?: string;
  /** Wired to the 'retry' action. The button only renders when the handler exists. */
  onRetry?: () => void;
  /** Wired to the 'sync' action (admins only: omit for non-admins). */
  onSync?: () => void;
  /** Wired to the 'signin' action. Defaults to nothing: pass `() => window.location.reload()`. */
  onSignIn?: () => void;
  /** Compact (inline) layout. */
  compact?: boolean;
  className?: string | undefined;
}

/**
 * An `AppError` as user copy + at most one action. Shows the catalog message for the error CODE, never the
 * server's free-form message (which may contain internals).
 */
export function ErrorState({
  error,
  title,
  onRetry,
  onSync,
  onSignIn,
  compact = false,
  className,
}: ErrorStateProps) {
  const copy = errorCopyFor(error);
  const handler =
    copy.action === 'retry'
      ? onRetry
      : copy.action === 'sync'
        ? onSync
        : copy.action === 'signin'
          ? onSignIn
          : undefined;
  return (
    <div className={cx(styles.root, compact && styles.compact, className)} role="alert">
      <span className={styles.icon}>
        <ErrorIcon size={compact ? 20 : 32} />
      </span>
      <div className={styles.text}>
        <h3 className={styles.title}>{title ?? t('state.error.title')}</h3>
        <p className={styles.message}>{copy.message}</p>
      </div>
      {copy.action !== 'none' && handler ? (
        <Button variant="primary" onClick={handler}>
          {t(ERROR_ACTION_LABEL[copy.action])}
        </Button>
      ) : null}
    </div>
  );
}
