import type { ReactNode } from 'react';
import { t } from '@ui/lib/i18n/messages';
import { cx } from '@ui/lib/cx';
import { IconButton } from './IconButton';
import { CheckIcon, CloseIcon, ErrorIcon, InfoIcon, WarningIcon } from './Icons';
import { VisuallyHidden } from './VisuallyHidden';
import styles from './Banner.module.css';

export type BannerTone = 'info' | 'warning' | 'error' | 'success';

export interface BannerProps {
  tone?: BannerTone;
  title?: ReactNode;
  children?: ReactNode;
  /** Buttons / links shown under the message. */
  actions?: ReactNode;
  /** Shows a dismiss button when provided. */
  onDismiss?: () => void;
  className?: string | undefined;
}

const ICONS: Record<BannerTone, () => ReactNode> = {
  info: () => <InfoIcon size={20} />,
  warning: () => <WarningIcon size={20} />,
  error: () => <ErrorIcon size={20} />,
  success: () => <CheckIcon size={20} />,
};

/**
 * Inline message. `error` is `role="alert"` (assertive); the others are `role="status"` (polite). The tone is
 * also spoken ("Warning:") and shown by icon, so colour is never the only channel.
 */
export function Banner({
  tone = 'info',
  title,
  children,
  actions,
  onDismiss,
  className,
}: BannerProps) {
  return (
    <div
      className={cx(styles.root, styles[tone], className)}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      <span className={styles.icon}>{ICONS[tone]()}</span>
      <div className={styles.content}>
        <VisuallyHidden>{`${t(`tone.${tone}`)}: `}</VisuallyHidden>
        {title ? <p className={styles.title}>{title}</p> : null}
        {children ? <div className={styles.body}>{children}</div> : null}
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
      {onDismiss ? (
        <IconButton
          label={t('common.dismiss')}
          icon={<CloseIcon />}
          size="sm"
          onClick={onDismiss}
        />
      ) : null}
    </div>
  );
}
