import { expect, test } from '@playwright/test';
import { gotoTab, openGuard, openProject } from './support';
import type { Theme } from './support';

// Baselines are host/font specific (see playwright.config.ts). Tolerance: 0.1% of pixels.
for (const theme of ['light', 'dark'] as Theme[]) {
  test.describe(`screenshots, ${theme}`, () => {
    test('overview', async ({ page }) => {
      await openProject(page, {}, theme);
      await expect(page.getByRole('heading', { name: 'Hotspots' })).toBeVisible();
      await expect(page).toHaveScreenshot(`overview-${theme}.png`, {
        fullPage: true,
        maxDiffPixelRatio: 0.001,
      });
    });
    test('trends', async ({ page }) => {
      await openProject(page, {}, theme);
      await gotoTab(page, 'Trends');
      // wait for real content: a screenshot of the loading skeleton verifies nothing
      await expect(page.getByRole('heading', { name: 'Does the Guard help?' })).toBeVisible();
      await expect(page).toHaveScreenshot(`trends-${theme}.png`, {
        fullPage: true,
        maxDiffPixelRatio: 0.001,
      });
    });
    test('settings', async ({ page }) => {
      await openProject(page, {}, theme);
      await gotoTab(page, 'Settings');
      await expect(page.getByText('Danger zone')).toBeVisible();
      await expect(page).toHaveScreenshot(`settings-${theme}.png`, {
        fullPage: true,
        maxDiffPixelRatio: 0.001,
      });
    });
    test('guard', async ({ page }) => {
      await openGuard(page, {}, theme);
      await expect(page.getByRole('heading', { name: /Handoff check/ })).toBeVisible();
      await expect(page).toHaveScreenshot(`guard-${theme}.png`, {
        fullPage: true,
        maxDiffPixelRatio: 0.001,
      });
    });
  });
}
