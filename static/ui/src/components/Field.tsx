import { useId } from 'react';
import type { ReactNode } from 'react';
import { t } from '@ui/lib/i18n/messages';
import { cx } from '@ui/lib/cx';
import { VisuallyHidden } from './VisuallyHidden';
import styles from './Field.module.css';

export interface FieldControlProps {
  id: string;
  /** Space-separated ids of the hint and (when present) error text. */
  'aria-describedby': string | undefined;
  'aria-invalid': true | undefined;
  'aria-required': true | undefined;
}

export interface FieldProps {
  label: string;
  hint?: ReactNode | undefined;
  /** Error text; its presence marks the control invalid. */
  error?: ReactNode;
  required?: boolean | undefined;
  /** Keep the label for assistive tech only. */
  hideLabel?: boolean | undefined;
  /** Render the control with the wiring props. */
  children: (control: FieldControlProps) => ReactNode;
  className?: string | undefined;
}

/** Label + hint + error wiring shared by Select / NumberField / custom inputs. */
export function Field({
  label,
  hint,
  error,
  required = false,
  hideLabel = false,
  children,
  className,
}: FieldProps) {
  const base = useId();
  const id = `${base}-control`;
  const hintId = `${base}-hint`;
  const errorId = `${base}-error`;
  const hasHint = hint !== undefined && hint !== null && hint !== false && hint !== '';
  const hasError = error !== undefined && error !== null && error !== false && error !== '';
  const describedBy = [hasHint ? hintId : null, hasError ? errorId : null]
    .filter(Boolean)
    .join(' ');
  const labelBody = (
    <>
      {label}
      {required ? <span className={styles.required}> ({t('form.required')})</span> : null}
    </>
  );
  return (
    <div className={cx(styles.root, className)}>
      <label htmlFor={id} className={hideLabel ? styles.hidden : styles.label}>
        {hideLabel ? <VisuallyHidden>{labelBody}</VisuallyHidden> : labelBody}
      </label>
      {children({
        id,
        'aria-describedby': describedBy === '' ? undefined : describedBy,
        'aria-invalid': hasError ? true : undefined,
        'aria-required': required ? true : undefined,
      })}
      {hasHint ? (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      ) : null}
      {hasError ? (
        <p id={errorId} className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
