import { expect, test } from '@playwright/test';
import { openProject } from './support';

test.describe('sample vs live', () => {
  test('toggle switches between live and a labelled sample banner, never mixing', async ({
    page,
  }) => {
    await openProject(page);
    await expect(page.getByText('Live · synced 3h ago')).toBeVisible();
    await expect(
      page.getByText(
        'Generated sample data'.slice(0, 0) + 'You are looking at generated sample data',
      ),
    ).toHaveCount(0);

    await page.getByText('Show sample data', { exact: true }).click();
    await expect(page.getByText('Sample data', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/You are looking at generated sample data/)).toBeVisible();

    await page.getByText('Show sample data', { exact: true }).click();
    await expect(page.getByText('Live · synced 3h ago')).toBeVisible();
    await expect(page.getByText(/You are looking at generated sample data/)).toHaveCount(0);
  });

  test('the toggle reflects the current mode', async ({ page }) => {
    await openProject(page);
    const sw = page.getByRole('switch', { name: 'Show sample data' });
    await expect(sw).not.toBeChecked();
    await page.getByText('Show sample data', { exact: true }).click();
    await expect(sw).toBeChecked();
  });

  test('rate-limited state explains the pause', async ({ page }) => {
    await openProject(page, { state: 'ratelimited' });
    await expect(
      page.getByText(/Sync paused by Jira rate limits|paused by Jira rate limits/).first(),
    ).toBeVisible();
  });
});
