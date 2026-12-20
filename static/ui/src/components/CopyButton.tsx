import { useId, useState } from 'react';
import { copyText } from '@ui/lib/clipboard';
import { t } from '@ui/lib/i18n/messages';
import { cx } from '@ui/lib/cx';
import { Button } from './Button';
import type { ButtonProps } from './Button';
import { CheckIcon, CopyIcon } from './Icons';
import { LiveRegion, useLiveMessage } from './LiveRegion';
import styles from './CopyButton.module.css';

export interface CopyButtonProps extends Omit<ButtonProps, 'onClick' | 'children' | 'iconBefore'> {
  /** Text to place on the clipboard. */
  text: string;
  children?: string;
  /** Called after an attempt with the outcome (for analytics / tests). */
  onResult?: (result: { copied: boolean; fallbackNeeded: boolean }) => void;
}

/**
 * "Copy" button with a polite live-region confirmation and the EC-83 fallback: when the clipboard is blocked a
 * read-only, auto-selected text area appears so the user can copy manually.
 */
export function CopyButton({
  text,
  children,
  onResult,
  className,
  variant = 'secondary',
  ...rest
}: CopyButtonProps) {
  const [message, announce] = useLiveMessage();
  const [copied, setCopied] = useState(false);
  const [fallback, setFallback] = useState(false);
  const areaId = useId();

  const onClick = async (): Promise<void> => {
    const result = await copyText(text);
    setCopied(result.copied);
    setFallback(result.fallbackNeeded);
    announce(result.copied ? t('common.copied') : t('common.copyFallback'));
    onResult?.(result);
  };

  return (
    <div className={cx(styles.root, className)}>
      <Button
        {...rest}
        variant={variant}
        iconBefore={copied ? <CheckIcon /> : <CopyIcon />}
        onClick={() => {
          void onClick();
        }}
      >
        {children ?? t('common.copy')}
      </Button>
      <LiveRegion message={message} />
      {fallback ? (
        <div className={styles.fallback}>
          <label htmlFor={areaId} className={styles.fallbackLabel}>
            {t('common.copyFallbackLabel')}
          </label>
          <textarea
            id={areaId}
            className={styles.area}
            readOnly
            rows={4}
            value={text}
            onFocus={(event) => {
              event.currentTarget.select();
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
