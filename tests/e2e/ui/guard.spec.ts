import { expect, test } from '@playwright/test';
import { blockClipboard, installClipboard, openGuard } from './support';

test.describe('guard panel', () => {
  test('brief shows risk, checklist and signals', async ({ page }) => {
    await openGuard(page);
    await expect(
      page.getByRole('heading', { name: 'Handoff check: Build → Review' }),
    ).toBeVisible();
    await expect(page.getByText('High risk').first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Checklist' }).first()).toBeVisible();
    await expect(page.getByText('Sent back: 42% (n=104)')).toBeVisible();
  });

  test('copy handoff note puts the note on the clipboard', async ({
    page,
    context,
    browserName,
  }) => {
    const clip = await installClipboard(context, page, browserName);
    await openGuard(page);
    await page.getByRole('button', { name: 'Copy handoff note' }).click();
    await expect(page.getByText('Copied to clipboard.').first()).toBeAttached();
    expect((await clip.read()).length).toBeGreaterThan(20);
    await page.getByRole('button', { name: 'Copy note for the AI agent' }).click();
    expect((await clip.read()).length).toBeGreaterThan(20);
  });

  test('clipboard blocked: manual-copy fallback text area appears (EC-83)', async ({ page }) => {
    await blockClipboard(page);
    await openGuard(page);
    await page.getByRole('button', { name: 'Copy handoff note' }).click();
    const area = page.getByRole('textbox', { name: 'Text to copy' });
    await expect(area).toBeVisible();
    await expect(area).not.toHaveValue('');
    await expect(page.getByText(/Automatic copy is blocked here/).first()).toBeAttached();
  });

  test('not synced shows the not-synced state, not a brief', async ({ page }) => {
    await page.goto('/?surface=guard&issueKey=PROJ-12&state=notSynced');
    await expect(page.getByRole('heading', { name: /Handoff check: / })).toHaveCount(0);
  });
});
