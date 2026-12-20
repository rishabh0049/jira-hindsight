import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import * as axeMatchers from 'vitest-axe/matchers';
import { resetForgeContextCache } from '@ui/lib/forgeContext';
import { clearAsyncCache } from '@ui/lib/useAsync';
import { installBrowserMocks, resetMediaMatch } from './mocks/browser';
import { ensureHindsightMock } from './mocks/bridge';

expect.extend(axeMatchers);
installBrowserMocks();

beforeEach(() => {
  ensureHindsightMock().reset();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: vi.fn().mockResolvedValue(undefined),
      readText: vi.fn().mockResolvedValue(''),
    },
  });
});

afterEach(() => {
  cleanup();
  clearAsyncCache();
  resetForgeContextCache();
  resetMediaMatch();
  const root = document.documentElement;
  root.removeAttribute('data-color-mode');
  root.removeAttribute('lang');
  root.classList.remove('hs-scroll-lock');
  for (const el of document.body.querySelectorAll('[inert]')) el.removeAttribute('inert');
  window.history.replaceState(null, '', '/');
});
