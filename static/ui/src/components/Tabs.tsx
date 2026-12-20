import { useId, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { cx } from '@ui/lib/cx';
import styles from './Tabs.module.css';

export interface TabItem {
  id: string;
  label: ReactNode;
  /** Panel content. ONLY the selected tab's content is mounted (cheap tabs, lazy data). */
  content: ReactNode;
  disabled?: boolean;
}

export interface TabsProps {
  /** Accessible name of the tablist. */
  label: string;
  tabs: readonly TabItem[];
  value: string;
  onChange: (id: string) => void;
  /**
   * `automatic` (default): arrow keys move focus AND select. `manual`: arrows move focus, Enter/Space selects
   * (use when a tab's content is expensive to mount).
   */
  activation?: 'automatic' | 'manual';
  className?: string | undefined;
}

/**
 * WAI-ARIA tabs: roving tabindex, <- -> Home End (wrapping), `aria-controls` / `aria-labelledby` wiring. Every
 * panel element exists in the DOM (so `aria-controls` always resolves) but only the active one is populated.
 */
export function Tabs({
  label,
  tabs,
  value,
  onChange,
  activation = 'automatic',
  className,
}: TabsProps) {
  const base = useId();
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const enabled = tabs.filter((tab) => !tab.disabled);
  const selected = tabs.find((tab) => tab.id === value && !tab.disabled) ?? enabled[0];

  const tabId = (id: string): string => `${base}-tab-${id}`;
  const panelId = (id: string): string => `${base}-panel-${id}`;

  const focusTab = (id: string): void => {
    refs.current.get(id)?.focus();
    if (activation === 'automatic') onChange(id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, fromId: string): void => {
    if (enabled.length === 0) return;
    const from = Math.max(
      0,
      enabled.findIndex((tab) => tab.id === fromId),
    );
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = (from + 1) % enabled.length;
        break;
      case 'ArrowLeft':
        next = (from - 1 + enabled.length) % enabled.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = enabled.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = enabled[next];
    if (target) focusTab(target.id);
  };

  return (
    <div className={cx(styles.root, className)}>
      <div role="tablist" aria-label={label} className={styles.list}>
        {tabs.map((tab) => {
          const isSelected = tab.id === selected?.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                if (el) refs.current.set(tab.id, el);
                else refs.current.delete(tab.id);
              }}
              type="button"
              role="tab"
              id={tabId(tab.id)}
              aria-selected={isSelected}
              aria-controls={panelId(tab.id)}
              tabIndex={isSelected ? 0 : -1}
              disabled={tab.disabled}
              className={cx(styles.tab, isSelected && styles.selected)}
              onClick={() => {
                onChange(tab.id);
              }}
              onKeyDown={(event) => {
                onKeyDown(event, tab.id);
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      {tabs.map((tab) => {
        const isSelected = tab.id === selected?.id;
        return (
          <div
            key={tab.id}
            role="tabpanel"
            id={panelId(tab.id)}
            aria-labelledby={tabId(tab.id)}
            hidden={!isSelected}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- APG: focusable panel when it may hold no focusable content
            tabIndex={isSelected ? 0 : undefined}
            className={styles.panel}
          >
            {isSelected ? tab.content : null}
          </div>
        );
      })}
    </div>
  );
}
