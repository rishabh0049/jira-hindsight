import { expect, test } from '@playwright/test';
import { gotoTab, openProject } from './support';

test.describe('trends', () => {
  test('charts, data table toggle and the Guard proof card (association, not causation)', async ({
    page,
  }) => {
    await openProject(page);
    await gotoTab(page, 'Trends');
    await expect(page.getByRole('article', { name: 'All handoffs' })).toBeVisible();
    await page.getByText('Show data table').first().click();
    await expect(page.getByRole('table', { name: /Weekly loss rate: All handoffs/ })).toBeVisible();

    const proof = page.getByRole('region', { name: 'Does the Guard help?' });
    await expect(proof).toContainText('Association, not causation');
    await expect(proof.getByRole('table', { name: 'Guard exposure and loss rate' })).toContainText(
      'Guard shown',
    );
    await expect(proof).toContainText('Difference: -16 points');
    await expect(proof).toContainText('lost context less often');
  });

  test('range select changes the number of weeks', async ({ page }) => {
    await openProject(page);
    await gotoTab(page, 'Trends');
    await page
      .getByRole('combobox', { name: 'Time range' })
      .selectOption({ label: 'Last 4 weeks' });
    await expect(
      page.getByRole('img', { name: /weekly loss rate over 4 weeks/ }).first(),
    ).toBeVisible();
  });
});
