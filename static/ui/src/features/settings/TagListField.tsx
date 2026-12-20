import { useId, useRef, useState } from 'react';
import { Button } from '@ui/components/Button';
import { Field } from '@ui/components/Field';
import { IconButton } from '@ui/components/IconButton';
import { CloseIcon } from '@ui/components/Icons';
import { LiveRegion, useLiveMessage } from '@ui/components/LiveRegion';
import { t } from '@ui/lib/i18n/messages';
import controlStyles from '@ui/components/Control.module.css';
import styles from './Settings.module.css';

export interface TagListFieldProps {
  /** Group label (the setting's name). */
  label: string;
  hint: string;
  addLabel: string;
  values: readonly string[];
  max: number;
  onChange: (next: string[]) => void;
  /** Returns an error message for an entry the schema rejects, else null. */
  validate: (value: string) => string | null;
  disabled?: boolean;
  /** Form-level error for the whole list (e.g. after a failed save). */
  error?: string | undefined;
  mono?: boolean;
}

/** A list of short strings with add / remove; entries are validated before they enter the list. */
export function TagListField({
  label,
  hint,
  addLabel,
  values,
  max,
  onChange,
  validate,
  disabled = false,
  error,
  mono = false,
}: TagListFieldProps) {
  const [text, setText] = useState('');
  const [entryError, setEntryError] = useState<string | null>(null);
  const [message, announce] = useLiveMessage();
  const input = useRef<HTMLInputElement>(null);
  const legendId = useId();

  const add = (): void => {
    const value = text.trim();
    if (value === '') return;
    if (values.length >= max) {
      setEntryError(t('settings.tags.full', { max }));
      return;
    }
    const invalid = validate(value);
    if (invalid !== null) {
      setEntryError(invalid);
      return;
    }
    if (values.includes(value)) {
      setEntryError(t('settings.tags.duplicate', { item: value }));
      return;
    }
    onChange([...values, value]);
    announce(t('settings.tags.added', { item: value }));
    setText('');
    setEntryError(null);
    input.current?.focus();
  };

  const remove = (value: string): void => {
    onChange(values.filter((v) => v !== value));
    announce(t('settings.tags.removed', { item: value }));
    input.current?.focus();
  };

  return (
    <fieldset className={styles.tagField} aria-labelledby={legendId}>
      <legend id={legendId} className={styles.legend}>
        {label}
      </legend>
      <p className={styles.hint}>{hint}</p>
      {values.length === 0 ? (
        <p className={styles.muted}>{t('settings.tags.none')}</p>
      ) : (
        <ul className={styles.tags}>
          {values.map((v) => (
            <li key={v} className={styles.tag}>
              <span className={mono ? styles.mono : undefined} title={v}>
                {v}
              </span>
              {disabled ? null : (
                <IconButton
                  label={t('settings.tags.remove', { item: v })}
                  icon={<CloseIcon size={14} />}
                  size="sm"
                  onClick={() => {
                    remove(v);
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      <p className={styles.muted}>{t('settings.tags.count', { count: values.length, max })}</p>
      {disabled ? null : (
        <div className={styles.addRow}>
          <Field label={addLabel} error={entryError ?? error}>
            {(control) => (
              <input
                {...control}
                ref={input}
                type="text"
                autoComplete="off"
                spellCheck={false}
                className={controlStyles.control}
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setEntryError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    add();
                  }
                }}
              />
            )}
          </Field>
          <Button variant="secondary" onClick={add}>
            {t('settings.tags.add')}
          </Button>
        </div>
      )}
      {disabled && error ? <p className={styles.errorText}>{error}</p> : null}
      <LiveRegion message={message} />
    </fieldset>
  );
}
