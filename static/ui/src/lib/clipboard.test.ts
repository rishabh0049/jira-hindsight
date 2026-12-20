/* eslint-disable @typescript-eslint/no-deprecated, @typescript-eslint/unbound-method -- exercising the legacy execCommand path */
import { describe, expect, it, vi } from 'vitest';
import { copyText } from './clipboard';

describe('copyText (EC-83)', () => {
  it('uses the async clipboard API', async () => {
    expect(await copyText('hi')).toEqual({ copied: true, fallbackNeeded: false });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('hi');
  });
  it('falls back to execCommand when the API rejects', async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error('NotAllowed'));
    document.execCommand = vi.fn().mockReturnValue(true);
    expect(await copyText('hi')).toEqual({ copied: true, fallbackNeeded: false });
    expect(document.execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
  });
  it('asks for a manual fallback when everything is blocked', async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error('x'));
    document.execCommand = vi.fn().mockReturnValue(false);
    expect(await copyText('hi')).toEqual({ copied: false, fallbackNeeded: true });
    document.execCommand = vi.fn(() => {
      throw new Error('x');
    });
    expect(await copyText('hi')).toEqual({ copied: false, fallbackNeeded: true });
  });
  it('handles a missing clipboard API and execCommand', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: undefined });
    expect(await copyText('hi')).toEqual({ copied: false, fallbackNeeded: true });
  });
});
