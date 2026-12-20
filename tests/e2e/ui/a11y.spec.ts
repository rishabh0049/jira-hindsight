import { test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { expectNoAxeViolations, gotoTab, openApp, openGuard, openProject } from './support';
import { expect } from '@playwright/test';
import type { Theme } from './support';

async function openState(page: Page, state: string, theme: Theme): Promise<void> {
  await openApp(page, { state }, theme);
  await expect(page.getByText(/^Loading/)).toHaveCount(0);
  await expect(page.locator('#root')).not.toBeEmpty();
}

const THEMES: Theme[] = ['light', 'dark'];

for (const theme of THEMES) {
  test.describe(`axe-core, ${theme}`, () => {
    test('overview, drawer, handoffs', async ({ page }) => {
      await openProject(page, {}, theme);
      await expectNoAxeViolations(page, `overview ${theme}`);
      await gotoTab(page, 'Handoffs');
      await expectNoAxeViolations(page, `handoffs ${theme}`);
      await gotoTab(page, 'Overview');
      await page.getByRole('button', { name: 'Open details for Define → Build' }).click();
      await page.getByRole('dialog').waitFor();
      // Let the open transition finish: axe would measure contrast on a half-transparent drawer.
      await page.waitForTimeout(700);
      await expectNoAxeViolations(page, `drawer ${theme}`);
    });

    test('replay, trends, settings', async ({ page }) => {
      await openProject(page, {}, theme);
      await gotoTab(page, 'Replay');
      await page.getByRole('button', { name: 'Pause' }).click();
      await expectNoAxeViolations(page, `replay ${theme}`);
      await gotoTab(page, 'Trends');
      await expectNoAxeViolations(page, `trends ${theme}`);
      await gotoTab(page, 'Settings');
      await expectNoAxeViolations(page, `settings ${theme}`);
    });

    test('guard, sample, empty and error states', async ({ page }) => {
      await openGuard(page, {}, theme);
      await expectNoAxeViolations(page, `guard ${theme}`);
      await openState(page, 'empty', theme);
      await expectNoAxeViolations(page, `empty ${theme}`);
      await openState(page, 'error', theme);
      await expectNoAxeViolations(page, `error ${theme}`);
      await openState(page, 'notSynced', theme);
      await expectNoAxeViolations(page, `notSynced ${theme}`);
    });
  });
}
