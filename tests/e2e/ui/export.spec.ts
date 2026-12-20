import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { gotoTab, openProject } from './support';

test('trends CSV download has the documented header and one row per series/week', async ({
  page,
}) => {
  await openProject(page);
  await gotoTab(page, 'Trends');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^hindsight-PROJ-trends-seq\d+\.csv$/);
  const path = await download.path();
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split('\r\n');
  expect(lines[0]).toBe(
    'project,series,edge_id,label,week_start_utc,n,k,rate,ci_low,ci_high,partial,snapshot_seq,snapshot_source,computed_at_utc,settings_hash,window_hours,loss_threshold,lookback_days',
  );
  expect(lines.length).toBeGreaterThan(20);
  expect(lines[1]?.startsWith('PROJ,overall,,All handoffs,')).toBe(true);
  expect(lines.some((l) => l.startsWith('PROJ,edge,define>build,'))).toBe(true);
  expect(lines.every((l) => l.split(',').length >= 18)).toBe(true);
});

test('trends JSON download parses and carries meta', async ({ page }) => {
  await openProject(page);
  await gotoTab(page, 'Trends');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download JSON' }).click(),
  ]);
  const json = JSON.parse(readFileSync(await download.path(), 'utf8')) as {
    meta: { project: string };
    overall: unknown[];
  };
  expect(json.meta.project).toBe('PROJ');
  expect(json.overall.length).toBeGreaterThan(0);
});
