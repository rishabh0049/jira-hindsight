import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { setMediaMatch } from '../../tests/mocks/browser';
import { readColorModeSetting, resolveColorMode, useColorMode } from './theme';

const DARK = '(prefers-color-scheme: dark)';

describe('theme', () => {
  it('reads the attribute and resolves auto via prefers-color-scheme', () => {
    expect(readColorModeSetting()).toBe('auto');
    expect(resolveColorMode()).toBe('light');
    setMediaMatch(DARK, true);
    expect(resolveColorMode()).toBe('dark');
    document.documentElement.setAttribute('data-color-mode', 'light');
    expect(resolveColorMode()).toBe('light');
  });
  it('useColorMode reacts live to attribute and OS changes (EC-80)', () => {
    const { result } = renderHook(() => useColorMode());
    expect(result.current).toBe('light');
    act(() => {
      document.documentElement.setAttribute('data-color-mode', 'dark');
    });
    return Promise.resolve().then(async () => {
      await new Promise((r) => setTimeout(r, 0));
      expect(result.current).toBe('dark');
      act(() => {
        document.documentElement.removeAttribute('data-color-mode');
        setMediaMatch(DARK, false);
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(result.current).toBe('light');
      act(() => {
        setMediaMatch(DARK, true);
      });
      expect(result.current).toBe('dark');
    });
  });
});
