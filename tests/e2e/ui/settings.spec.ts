import { expect, test } from '@playwright/test';
import { gotoTab, openProject } from './support';

test.describe('settings', () => {
  test('edit, validate and save; the tab shows the unsaved marker', async ({ page }) => {
    await openProject(page);
    await gotoTab(page, 'Settings');
    const win = page.getByRole('spinbutton', { name: 'Observation window' });
    await win.fill('48');
    await expect(page.getByRole('tab', { name: /Settings/ })).toContainText('unsaved changes');
    await expect(page.getByText('You have unsaved changes')).toBeVisible();

    await win.fill('0');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText(/Enter a whole number from/).first()).toBeVisible();

    await win.fill('48');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(
      page.getByText('Settings saved. Sync again to apply them to the data.').first(),
    ).toBeVisible();
    await expect(win).toHaveValue('48');
  });

  test('tag list add/remove and discard', async ({ page }) => {
    await openProject(page);
    await gotoTab(page, 'Settings');
    await page.getByRole('textbox', { name: 'Add an issue type' }).fill('Epic');
    await page.getByRole('button', { name: 'Add' }).first().click();
    await expect(page.getByRole('button', { name: 'Remove Epic' })).toBeVisible();
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(page.getByRole('button', { name: 'Remove Epic' })).toHaveCount(0);
  });

  test('CONFLICT on save shows the settings-changed-elsewhere state', async ({ page }) => {
    await openProject(page, { state: 'conflict' });
    await gotoTab(page, 'Settings');
    await page.getByRole('spinbutton', { name: 'Loss threshold' }).fill('30');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Settings changed elsewhere').first()).toBeVisible();
  });

  test('members see settings read-only', async ({ page }) => {
    await openProject(page, { perms: 'member' });
    await gotoTab(page, 'Settings');
    await expect(page.getByText(/Only project admins can change them/)).toBeVisible();
  });
});
