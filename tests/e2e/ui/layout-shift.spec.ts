import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openApp } from './support';

/**
 * Plan/06 §4.3 / EC-84: skeletons must reserve the space of the content that replaces them, so loading never
 * shoves the page around. Cumulative Layout Shift is measured with the browser's own `layout-shift` entries
 * (Chromium only; Firefox and WebKit do not implement the API). 0.1 is the "good" threshold of Core Web Vitals.
 */
const CLS_BUDGET = 0.1;

declare global {
  interface Window {
    __cls?: { value: number; entries: { value: number; sources: string[] }[] };
  }
}

async function observeShifts(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__cls = { value: 0, entries: [] };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as {
        value: number;
        hadRecentInput: boolean;
        sources?: { node?: Node }[];
      }[]) {
        if (entry.hadRecentInput || window.__cls === undefined) continue;
        window.__cls.value += entry.value;
        window.__cls.entries.push({
          value: entry.value,
          sources: (entry.sources ?? []).map((s) => {
            const el = s.node instanceof Element ? s.node : s.node?.parentElement;
            return el
              ? `${el.tagName.toLowerCase()}.${(el.getAttribute('class') ?? '').slice(0, 40)}`
              : '?';
          }),
        });
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
}

async function cls(page: Page): Promise<{ value: number; entries: unknown[] }> {
  // let late renders (lazy chunks, relative-time formatting) settle
  await page.waitForTimeout(600);
  const result = await page.evaluate(() => window.__cls ?? { value: -1, entries: [] });
  test.info().annotations.push({ type: 'cls', description: result.value.toFixed(4) });
  return result;
}

test.describe('cumulative layout shift while loading', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'layout-shift is Chromium-only');

  for (const width of [360, 1280]) {
    test(`project page, overview, ${String(width)}px, slow backend`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await observeShifts(page);
      await openApp(page, { latency: '250' });
      await expect(page.getByRole('heading', { name: 'Flow map' })).toBeVisible();
      const result = await cls(page);
      expect(result.value, JSON.stringify(result.entries)).toBeGreaterThanOrEqual(0);
      expect(result.value, JSON.stringify(result.entries)).toBeLessThan(CLS_BUDGET);
    });
  }

  test('guard panel, 360px, slow backend', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 700 });
    await observeShifts(page);
    await openApp(page, { surface: 'guard', issueKey: 'PROJ-12', latency: '250' });
    await expect(page.getByRole('heading', { name: /Handoff check/ })).toBeVisible();
    const result = await cls(page);
    expect(result.value, JSON.stringify(result.entries)).toBeGreaterThanOrEqual(0);
    expect(result.value, JSON.stringify(result.entries)).toBeLessThan(CLS_BUDGET);
  });
});
