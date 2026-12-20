import { useId } from 'react';
import type { ReactNode } from 'react';
import { t } from '@ui/lib/i18n/messages';
import { cx } from '@ui/lib/cx';
import styles from './Switch.module.css';

export interface SwitchProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  hint?: ReactNode;
  disabled?: boolean;
  /** Print "On"/"Off" next to the label (default true: the state is never colour/position only). */
  showState?: boolean;
  className?: string | undefined;
}

/** A native checkbox exposed as `role="switch"`: free keyboard support (Space) and form semantics. */
export function Switch({
  label,
  checked,
  onChange,
  hint,
  disabled = false,
  showState = true,
  className,
}: SwitchProps) {
  const hintId = useId();
  const hasHint = hint !== undefined && hint !== null && hint !== false;
  return (
    <div className={cx(styles.root, className)}>
      <label className={cx(styles.label, disabled && styles.disabled)}>
        <input
          type="checkbox"
          role="switch"
          className={styles.input}
          checked={checked}
          disabled={disabled}
          aria-describedby={hasHint ? hintId : undefined}
          onChange={(event) => {
            onChange(event.target.checked);
          }}
        />
        <span className={styles.track} aria-hidden="true">
          <span className={styles.thumb} />
        </span>
        <span className={styles.text}>{label}</span>
        {showState ? (
          <span className={styles.state}>{checked ? t('form.on') : t('form.off')}</span>
        ) : null}
      </label>
      {hasHint ? (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}
