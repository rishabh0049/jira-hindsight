/**
 * Clipboard access that degrades gracefully (EC-83). Order: async Clipboard API (allowed in the Forge iframe via
 * the `clipboard-write` feature policy) -> legacy `execCommand('copy')` -> `fallbackNeeded` so the caller can
 * show a selectable text area. Never throws.
 */
export interface CopyResult {
  copied: boolean;
  /** True when automatic copy is impossible: show the text in a selectable field instead. */
  fallbackNeeded: boolean;
}

function legacyCopy(text: string): boolean {
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- deliberate legacy fallback when the async API is blocked
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.tabIndex = -1;
  area.className = 'hs-offscreen';
  const previouslyFocused = document.activeElement;
  document.body.appendChild(area);
  try {
    area.select();
    area.setSelectionRange(0, text.length);
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- see above
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
    if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus();
  }
}

export async function copyText(text: string): Promise<CopyResult> {
  try {
    // `clipboard` is undefined in insecure contexts although the DOM typings say otherwise.
    const clipboard = (typeof navigator === 'undefined' ? undefined : navigator) as
      { clipboard?: Clipboard } | undefined;
    if (typeof clipboard?.clipboard?.writeText === 'function') {
      await clipboard.clipboard.writeText(text);
      return { copied: true, fallbackNeeded: false };
    }
  } catch {
    /* permission policy / insecure context / user gesture lost: try the legacy path */
  }
  if (legacyCopy(text)) return { copied: true, fallbackNeeded: false };
  return { copied: false, fallbackNeeded: true };
}
