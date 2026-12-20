import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { expectNoHorizontalOverflow, gotoTab, openGuard, openProject } from './support';

/**
 * SEC-10 / EC-85 in a real browser: server strings that are hostile (markup, script URLs) AND extremely long and
 * unbroken are injected into every DTO that carries text. Nothing may execute, and no tab may overflow
 * horizontally even at the smallest supported width (320 px). The component-level counterpart is
 * `static/ui/src/security/hostile.test.tsx`.
 */
const MARKUP = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';

declare global {
  interface Window {
    __pwned?: number;
    __hindsightMock?: unknown;
  }
}

/** Installs the transforms as soon as the harness creates its mock (before the first request). */
async function injectHostileData(page: Page): Promise<void> {
  await page.addInitScript((markup: string) => {
    const long = (c: string, n = 4000): string => c.repeat(n); // unbroken: no spaces to wrap on
    const w = long('W');
    interface Mock {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- DTOs are untyped inside the page
      transform: (name: string, fn: (d: any) => unknown) => void;
    }
    const install = (m: Mock): void => {
      m.transform('getBootstrap', (d) => ({
        ...d,
        settings: {
          ...d.settings,
          statuses: d.settings.statuses.map((s: { name: string }, i: number) =>
            i < 2 ? { ...s, name: i === 0 ? w : markup + w } : s,
          ),
          issueTypes: [w.slice(0, 40), markup.slice(0, 40)],
          extraLexicon: [w.slice(0, 40)],
          agentAccountIds: [long('a', 100)],
        },
      }));
      m.transform('getOverview', (d) => ({
        ...d,
        stages: d.stages.map((s: { id: string }) =>
          s.id === 'build' ? { ...s, label: markup + w } : s,
        ),
        kpis: { ...d.kpis, leakiest: { ...d.kpis.leakiest, label: w } },
        unmappedStatuses: [
          { id: '1', name: w, count: 3 },
          { id: '2', name: markup },
        ],
      }));
      m.transform('getEdgeDetail', (d) => ({
        ...d,
        label: w,
        signals: d.signals.map((s: object) => ({ ...s, label: w })),
        learned: d.learned.map((l: object) => ({ ...l, label: w, evidence: markup + w })),
        baselineFeatures: d.baselineFeatures.map((b: object) => ({ ...b, label: w })),
      }));
      m.transform('getTrends', (d) => ({
        ...d,
        byEdge: d.byEdge.map((e: object) => ({ ...e, label: w })),
      }));
      m.transform('getGuardBrief', (d) => ({
        ...d,
        items: d.items.map((i: object) => ({ ...i, label: w, evidence: markup + w })),
        commonSignals: d.commonSignals.map((s: object) => ({ ...s, label: w })),
        note: markup + w,
      }));
    };
    let current: unknown;
    Object.defineProperty(window, '__hindsightMock', {
      configurable: true,
      get: () => current,
      set: (value: unknown) => {
        const first = current === undefined;
        current = value;
        if (first) install(value as Mock);
      },
    });
  }, MARKUP);
}

async function expectInert(page: Page): Promise<void> {
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
  expect(await page.locator('body img, body script, body iframe').count()).toBe(0);
}

for (const width of [320, 1280]) {
  test.describe(`hostile and very long server strings at ${String(width)}px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await injectHostileData(page);
    });

    test('project page: every tab and the edge drawer stay inert and inside the viewport', async ({
      page,
    }) => {
      await openProject(page);
      for (const tab of ['Overview', 'Handoffs', 'Replay', 'Trends', 'Settings']) {
        await gotoTab(page, tab);
        await expect(page.getByRole('tabpanel', { name: tab })).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await expectInert(page);
      }
      // the injection really happened: the long text is on the (Settings) page, as text
      await expect(page.getByRole('tabpanel', { name: 'Settings' })).toContainText('WWWWWWWWWW');
      await gotoTab(page, 'Overview');
      await page.getByRole('button', { name: 'Open details for Define → Build' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Signals' })).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectInert(page);
    });

    test('guard panel stays inert and inside the viewport', async ({ page }) => {
      await openGuard(page);
      await expect(page.locator('body')).toContainText('WWWWWWWWWW');
      await expect(page.locator('body')).toContainText('<img src=x onerror=');
      await expectNoHorizontalOverflow(page);
      await expectInert(page);
    });
  });
}
