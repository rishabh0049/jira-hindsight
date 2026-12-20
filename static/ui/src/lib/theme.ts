/**
 * Colour-mode observation (EC-80). Atlassian's `view.theme.enable()` sets `data-color-mode` on <html>
 * (`light` | `dark` | `auto`); `auto`/missing defers to `prefers-color-scheme`. Both are observed live.
 */
import { useSyncExternalStore } from 'react';

export type ColorMode = 'light' | 'dark';
export type ColorModeSetting = ColorMode | 'auto';

const ATTR = 'data-color-mode';
const DARK_QUERY = '(prefers-color-scheme: dark)';

export function readColorModeSetting(
  root: HTMLElement = document.documentElement,
): ColorModeSetting {
  const v = root.getAttribute(ATTR);
  return v === 'dark' || v === 'light' ? v : 'auto';
}

function prefersDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches;
}

export function resolveColorMode(root: HTMLElement = document.documentElement): ColorMode {
  const setting = readColorModeSetting(root);
  if (setting !== 'auto') return setting;
  return prefersDark() ? 'dark' : 'light';
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: [ATTR] });
  const mql = typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null;
  mql?.addEventListener('change', onChange);
  return () => {
    observer.disconnect();
    mql?.removeEventListener('change', onChange);
  };
}

/** The effective colour mode, re-rendering when Jira (or the OS, for `auto`) switches it. */
export function useColorMode(): ColorMode {
  return useSyncExternalStore(
    subscribe,
    () => resolveColorMode(),
    () => 'light',
  );
}
