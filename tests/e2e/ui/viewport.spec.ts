import { test } from '@playwright/test';
import { expectNoHorizontalOverflow, gotoTab, openGuard, openProject } from './support';

const WIDTHS = [320, 360, 480, 768, 1024, 1280, 1440];

for (const width of WIDTHS) {
  test(`no horizontal overflow at ${String(width)}px (all tabs, guard, drawer)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openProject(page);
    for (const tab of ['Overview', 'Handoffs', 'Replay', 'Trends', 'Settings']) {
      await gotoTab(page, tab);
      await expectNoHorizontalOverflow(page);
    }
    await gotoTab(page, 'Overview');
    await page.getByRole('button', { name: 'Open details for Define → Build' }).click();
    await expectNoHorizontalOverflow(page);
    await openGuard(page);
    await expectNoHorizontalOverflow(page);
  });
}
