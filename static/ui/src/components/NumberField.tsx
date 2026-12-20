import { useState } from 'react';
import type { ReactNode } from 'react';
import { t } from '@ui/lib/i18n/messages';
import { cx } from '@ui/lib/cx';
import { Field } from './Field';
import controlStyles from './Control.module.css';
import styles from './NumberField.module.css';

export interface NumberFieldProps {
  label: string;
  /** `null` = empty / not a valid number. */
  value: number | null;
  onChange: (value: number | null) => void;
  min?: number | undefined;
  max?: number | undefined;
  step?: number | undefined;
  /** Reject fractions (default true). */
  integer?: boolean | undefined;
  /** Unit shown after the input and announced with the hint (e.g. "hours"). */
  unit?: string | undefined;
  hint?: ReactNode | undefined;
  /** External error (e.g. a server field error); wins over the built-in range message. */
  error?: ReactNode | undefined;
  required?: boolean | undefined;
  disabled?: boolean | undefined;
  hideLabel?: boolean | undefined;
  className?: string | undefined;
}

function parse(draft: string): number | null {
  if (draft.trim() === '') return null;
  const n = Number(draft);
  return Number.isFinite(n) ? n : null;
}

/** Built-in validation message for a draft string, or null when valid / empty. Pure; exported for tests. */
export function validateNumber(
  draft: string,
  { min, max, integer }: { min?: number | undefined; max?: number | undefined; integer: boolean },
): string | null {
  if (draft.trim() === '') return null;
  const n = parse(draft);
  if (n === null) return t('form.number');
  if (integer && !Number.isInteger(n)) return t('form.integer');
  if (min !== undefined && max !== undefined && (n < min || n > max))
    return t('form.range', { min, max });
  if (min !== undefined && n < min) return t('form.min', { min });
  if (max !== undefined && n > max) return t('form.max', { max });
  return null;
}

/**
 * Numeric input that keeps its own text draft (so clearing the field or typing "-" never snaps the value),
 * reports `number | null` upward, and validates on blur (not while typing) with an associated error message.
 */
export function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  integer = true,
  unit,
  hint,
  error,
  required,
  disabled,
  hideLabel,
  className,
}: NumberFieldProps) {
  const [draft, setDraft] = useState(value === null ? '' : String(value));
  const [lastValue, setLastValue] = useState(value);
  const [touched, setTouched] = useState(false);

  // Adopt external changes (reset / loaded settings) without clobbering what the user is typing.
  if (value !== lastValue) {
    setLastValue(value);
    if (parse(draft) !== value) setDraft(value === null ? '' : String(value));
  }

  const builtIn = touched ? validateNumber(draft, { min, max, integer }) : null;
  const requiredMissing =
    touched && required === true && draft.trim() === '' ? t('form.number') : null;
  const message = error ?? builtIn ?? requiredMissing;

  return (
    <Field
      label={label}
      hint={hint}
      error={message}
      required={required}
      hideLabel={hideLabel}
      className={className}
    >
      {(control) => (
        <span className={styles.row}>
          <input
            {...control}
            type="number"
            inputMode={integer ? 'numeric' : 'decimal'}
            className={cx(controlStyles.control, styles.input)}
            value={draft}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            onChange={(event) => {
              const text = event.target.value;
              setDraft(text);
              const next = parse(text);
              setLastValue(next);
              onChange(next);
            }}
            onBlur={() => {
              setTouched(true);
            }}
            onWheel={(event) => {
              // Scrolling the page must never change a focused number.
              event.currentTarget.blur();
            }}
          />
          {unit ? <span className={styles.unit}>{unit}</span> : null}
        </span>
      )}
    </Field>
  );
}
