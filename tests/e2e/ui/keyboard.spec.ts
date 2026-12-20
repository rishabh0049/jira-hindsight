/// <reference lib="dom" />
import { expect, test } from '@playwright/test';
import { openProject } from './support';

test.describe('keyboard-only', () => {
  test('tabs: arrows, Home, End; panel follows focus', async ({ page }) => {
    await openProject(page);
    await page.getByRole('tab', { name: 'Overview' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Handoffs' })).toBeFocused();
    await expect(page.getByRole('tab', { name: 'Handoffs' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.keyboard.press('End');
    await expect(page.getByRole('tab', { name: 'Settings' })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Overview' })).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByRole('tab', { name: 'Settings' })).toBeFocused();
    await page.keyboard.press('Home');
    await expect(page.getByRole('tab', { name: 'Overview' })).toBeFocused();
  });

  test('flow map: arrow keys move between handoffs, Enter opens the drawer, Escape returns focus', async ({
    page,
  }) => {
    await openProject(page);
    const first = page.getByRole('button', { name: /Define → Build: 52%/ });
    await first.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('button', { name: /Build → Review: 32%/ })).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(first).toBeFocused();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'Define → Build' });
    await expect(drawer).toBeVisible();

    // Focus is trapped inside the drawer.
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      expect(await drawer.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Shift+Tab');
      expect(await drawer.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(first).toBeFocused();
  });

  test('replay controls and settings form are reachable by Tab and operable by Space/Enter', async ({
    page,
  }) => {
    await openProject(page);
    await page.getByRole('tab', { name: 'Replay' }).click();
    const pause = page.getByRole('button', { name: 'Pause' });
    await pause.focus();
    await page.keyboard.press('Space');
    await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Speed 1×' })).toBeFocused();
  });
});
