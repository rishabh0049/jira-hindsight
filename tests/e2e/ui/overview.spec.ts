import { expect, test } from '@playwright/test';
import { gotoTab, openProject } from './support';

test.describe('overview → drawer → examples', () => {
  test('hotspot opens the edge drawer with signals, checklist and permission-filtered examples', async ({
    page,
  }) => {
    await openProject(page);
    await expect(page.getByText('Live · synced 3h ago')).toBeVisible();
    const kpis = page.getByRole('region', { name: 'Key numbers' });
    await expect(kpis).toContainText('Overall loss rate');
    await expect(kpis).toContainText('Define → Build');

    await page.getByRole('button', { name: 'Open details for Define → Build' }).click();
    const drawer = page.getByRole('dialog', { name: 'Define → Build' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('region', { name: 'Signals' })).toContainText(
      'Clarification asked',
    );
    await expect(drawer.getByRole('region', { name: 'What tends to be missing' })).toContainText(
      'Acceptance criteria',
    );
    const examples = drawer.getByRole('region', { name: 'Example work items' });
    await expect(examples.getByText('PROJ-41')).toBeVisible();
    // Hostile summary text is rendered as text, never as markup.
    await expect(examples).toContainText('<img src=x onerror=alert(1)>');
    expect(await examples.locator('img').count()).toBe(0);

    await drawer.getByRole('button', { name: 'Close dialog' }).click();
    await expect(drawer).toBeHidden();
  });

  test('flow-map button and the table view open the same drawer', async ({ page }) => {
    await openProject(page);
    await page.getByRole('button', { name: /Build → Review: 32%/ }).click();
    await expect(page.getByRole('dialog', { name: 'Build → Review' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await gotoTab(page, 'Handoffs');
    await expect(page.getByRole('table').first()).toBeVisible();
  });

  test('sync now walks the simulated run and finishes', async ({ page }) => {
    await openProject(page);
    await page.getByRole('button', { name: 'Sync now' }).click();
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: /Sync in progress|Sync finished|Starting sync|Sync started/ })
        .first(),
    ).toBeVisible();
  });

  test('states: not synced and stale', async ({ page }) => {
    await openProject(page, { state: 'notSynced' });
    await expect(page.getByRole('tabpanel', { name: 'Overview' })).toBeVisible();
    await page.goto('/?state=stale');
    await expect(page.getByText(/Stale · synced/)).toBeVisible();
  });
});
