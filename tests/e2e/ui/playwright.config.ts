/**
 * Harness e2e (plan/08 §5): the real UI build with a mock `@forge/bridge` (static/ui/tests/mocks), served by
 * `vite preview`. Run: `npm run test:e2e:ui`. Set PW_SKIP_BUILD=1 to reuse an existing `static/ui/build-harness`.
 * Screenshot baselines are host-specific (fonts): regenerate with `--update-snapshots` in the CI image.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const PORT = 4173;
const build = process.env.PW_SKIP_BUILD === '1' ? '' : 'npm run build:harness-ui --silent && ';

export default defineConfig({
  testDir: here,
  testMatch: '**/*.spec.ts',
  outputDir: join(root, 'test-results'),
  snapshotDir: join(here, '__screenshots__'),
  snapshotPathTemplate: '{snapshotDir}/{testFileName}/{arg}-{projectName}{ext}',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : '50%',
  timeout: 60_000,
  expect: {
    timeout: 10_000,
    toHaveScreenshot: { maxDiffPixelRatio: 0.001, animations: 'disabled' },
  },
  reporter: [['list'], ['html', { outputFolder: join(root, 'playwright-report'), open: 'never' }]],
  use: {
    baseURL: `http://localhost:${String(PORT)}`,
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'light',
    viewport: { width: 1280, height: 900 },
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `${build}cd static/ui && npx vite preview --config vite.harness.config.ts --port ${String(PORT)} --strictPort`,
    cwd: root,
    url: `http://localhost:${String(PORT)}`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
});
