/// <reference lib="dom" />
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';

/** 2026-12-17 09:00 UTC: the fixture time of static/ui/tests/mocks/fixtures.ts. */
export const FIXTURE_NOW = Date.UTC(2026, 11, 17, 9, 0, 0);

const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
const axeSource = readFileSync(axePath, 'utf8');

/**
 * Rules switched off, each with a reason:
 *  - landmark-one-main / page-has-heading-one / region: page-level rules; Hindsight renders inside a Jira iframe that
 *    supplies the page landmarks.
 */
const AXE_OPTIONS = {
  rules: {
    'landmark-one-main': { enabled: false },
    'page-has-heading-one': { enabled: false },
    region: { enabled: false },
  },
};

export type Theme = 'light' | 'dark';

/** Opens the harness with the mock bridge (`?theme=`, `?state=`, `?surface=` … see static/ui/tests/mocks/bridge.ts). */
export async function openApp(
  page: Page,
  params: Record<string, string> = {},
  theme: Theme = 'light',
): Promise<void> {
  await page.clock.setFixedTime(FIXTURE_NOW);
  const q = new URLSearchParams({ ...(theme === 'dark' ? { theme: 'dark' } : {}), ...params });
  await page.goto(`/?${q.toString()}`);
  await page.waitForFunction(() => window.__hindsightMock !== undefined);
}

export async function openProject(
  page: Page,
  params: Record<string, string> = {},
  theme: Theme = 'light',
): Promise<void> {
  await openApp(page, params, theme);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Hindsight for');
  await expect(page.getByRole('tab', { name: 'Overview' })).toBeVisible();
}

export async function openGuard(
  page: Page,
  params: Record<string, string> = {},
  theme: Theme = 'light',
): Promise<void> {
  await openApp(page, { surface: 'guard', issueKey: 'PROJ-12', ...params }, theme);
  await expect(page.getByRole('heading', { name: /Handoff check/ })).toBeVisible();
}

export async function gotoTab(page: Page, name: string): Promise<void> {
  await page.getByRole('tab', { name }).click();
  await expect(page.getByRole('tabpanel', { name })).toBeVisible();
}

interface AxeResults {
  violations: { id: string; impact?: string | null; nodes: { target: unknown }[] }[];
}

/** Injects node_modules/axe-core and asserts zero violations for the current DOM. */
export async function expectNoAxeViolations(page: Page, label: string): Promise<void> {
  const injected = await page.evaluate(() => 'axe' in window);
  if (!injected) await page.addScriptTag({ content: axeSource });
  const results = (await page.evaluate(
    (opts) =>
      (window as unknown as { axe: { run: (o: unknown) => Promise<unknown> } }).axe.run(opts),
    AXE_OPTIONS,
  )) as AxeResults;
  const summary = results.violations.map(
    (v) => `${v.id} (${v.impact ?? '?'}): ${JSON.stringify(v.nodes.map((n) => n.target))}`,
  );
  expect(summary, `axe violations: ${label}`).toEqual([]);
}

/** No horizontal page overflow. */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const o = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }));
  expect(o.sw, `scrollWidth ${String(o.sw)} > clientWidth ${String(o.cw)}`).toBeLessThanOrEqual(
    o.cw,
  );
}

export interface ClipboardProbe {
  read(): Promise<string>;
}

/** Chromium: real clipboard with permissions granted. Other engines cannot grant them: use a recording stub. */
export async function installClipboard(
  context: BrowserContext,
  page: Page,
  browserName: string,
): Promise<ClipboardProbe> {
  if (browserName === 'chromium') {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    return { read: () => page.evaluate(() => navigator.clipboard.readText()) };
  }
  await page.addInitScript(() => {
    let stored = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (t: string) => {
          stored = t;
          return Promise.resolve();
        },
        readText: () => Promise.resolve(stored),
      },
    });
  });
  return { read: () => page.evaluate(() => navigator.clipboard.readText()) };
}

/** Clipboard API rejects and execCommand fails: the UI must show the manual-copy fallback (EC-83). */
export async function blockClipboard(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () => Promise.reject(new Error('blocked')),
        readText: () => Promise.reject(new Error('blocked')),
      },
    });
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- deliberately stubbing the legacy copy path
    document.execCommand = () => false;
  });
}

declare global {
  interface Window {
    __hindsightMock?: unknown;
  }
}
