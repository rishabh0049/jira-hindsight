import { expect, test } from '@playwright/test';
import { gotoTab, openProject } from './support';

test.describe('replay', () => {
  test('play, pause, speed and scrub', async ({ page }) => {
    await openProject(page);
    await gotoTab(page, 'Replay');
    const slider = page.getByRole('slider', { name: 'Time scrubber' });
    await expect(slider).toBeVisible();
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();

    const frozen = await slider.inputValue();
    await page.waitForTimeout(400);
    expect(await slider.inputValue()).toBe(frozen);

    await page.getByRole('button', { name: 'Speed 4×' }).click();
    await expect(page.getByRole('button', { name: 'Speed 4×' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await slider.focus();
    await page.keyboard.press('PageUp');
    const afterPage = Number(await slider.inputValue());
    expect(Math.abs(afterPage - Number(frozen))).toBeGreaterThanOrEqual(3_600_000);
    await page.keyboard.press('Home');
    const atStart = Number(await slider.inputValue());
    await page.keyboard.press('ArrowRight');
    expect(Number(await slider.inputValue())).toBe(atStart + 3_600_000);
    await expect(page.getByText(/handoffs so far/)).toBeVisible();

    await page.getByRole('button', { name: 'Play' }).click();
    const before = Number(await slider.inputValue());
    await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(before);
  });

  test('range select reloads the replay', async ({ page }) => {
    await openProject(page);
    await gotoTab(page, 'Replay');
    await page.getByRole('combobox', { name: 'Time range' }).selectOption({ label: 'Last 7 days' });
    await expect(page.getByRole('combobox', { name: 'Time range' })).toHaveValue(/7/);
  });

  test('prefers-reduced-motion: no animation, day stepper instead', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openProject(page);
    await gotoTab(page, 'Replay');
    await expect(page.getByText(/does not animate/)).toBeVisible();
    const step = page.locator('strong', { hasText: /^Day \d+ of \d+:/ });
    const first = await step.textContent();
    await page.getByRole('button', { name: 'Next day' }).click();
    await expect(step).not.toHaveText(first ?? '');
    await page.getByRole('button', { name: 'Previous day' }).click();
    await expect(step).toHaveText(first ?? '');
  });
});
