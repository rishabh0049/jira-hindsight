import type { ReactNode } from 'react';
import { cx } from '@ui/lib/cx';
import { Field } from './Field';
import controlStyles from './Control.module.css';
import styles from './Select.module.css';

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  disabled?: boolean;
}

export interface SelectProps<V extends string = string> {
  label: string;
  value: V;
  options: readonly SelectOption<V>[];
  onChange: (value: V) => void;
  hint?: ReactNode | undefined;
  error?: ReactNode | undefined;
  required?: boolean | undefined;
  disabled?: boolean | undefined;
  hideLabel?: boolean | undefined;
  className?: string | undefined;
}

/** Native `<select>` (best a11y and mobile behaviour) with the shared label / hint / error wiring. */
export function Select<V extends string = string>({
  label,
  value,
  options,
  onChange,
  hint,
  error,
  required,
  disabled,
  hideLabel,
  className,
}: SelectProps<V>) {
  return (
    <Field
      label={label}
      hint={hint}
      error={error}
      required={required}
      hideLabel={hideLabel}
      className={className}
    >
      {(control) => (
        <select
          {...control}
          className={cx(controlStyles.control, styles.select)}
          value={value}
          disabled={disabled}
          onChange={(event) => {
            const next = options.find((o) => o.value === event.target.value);
            if (next) onChange(next.value);
          }}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}
