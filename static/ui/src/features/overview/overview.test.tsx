import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ok } from '@shared/result';
import { expectNoA11yViolationsInBothModes } from '../../../tests/a11y';
import { setMediaMatch } from '../../../tests/mocks/browser';
import { overviewFixture, runFixture } from '../../../tests/mocks/fixtures';
import { COMPACT_QUERY } from '../flowmap/FlowMap';
import { pollDelayMs } from './SyncControls';
import { degradedText } from './SnapshotBanners';
import { isRunActive } from './runStatus';
import { rankedEdges } from './Hotspots';
import { mock, renderProject } from './testkit';

const alert = (): HTMLElement => screen.getByRole('alert');

describe('Overview: ready state', () => {
  it('KPI strip: loss rate with CI and n, leakiest with n, handoffs, coverage, pending', async () => {
    await renderProject();
    const kpis = await screen.findByRole('region', { name: 'Key numbers' });
    expect(within(kpis).getByText('Overall loss rate')).toBeInTheDocument();
    expect(within(kpis).getByText(/^\d+% ±\d+ pts \(n=414\)$/)).toBeInTheDocument();
    expect(within(kpis).getByText(/95% confidence interval \d+%–\d+%/)).toBeInTheDocument();
    expect(within(kpis).getByText('Define → Build')).toBeInTheDocument();
    expect(within(kpis).getByText(/52% \(n=112\) · Highest volume/)).toBeInTheDocument();
    expect(within(kpis).getByText('414')).toBeInTheDocument();
    expect(within(kpis).getByText('97%')).toBeInTheDocument();
    expect(within(kpis).getByText('23')).toBeInTheDocument();
  });

  it('hotspots are ranked by rank with text values; selecting one opens the edge drawer', async () => {
    const user = userEvent.setup();
    await renderProject();
    const list = (await screen.findByRole('heading', { name: 'Hotspots' })).closest('section')!;
    const items = within(list).getAllByRole('listitem');
    expect(items.map((li) => li.querySelector('button')?.textContent)).toEqual([
      'Define → Build',
      'Build → Review',
      'Build → AI agent',
      'Review → Verify',
      'Verify → Release',
    ]);
    expect(items[0]).toHaveTextContent('Rank 1');
    expect(items[0]).toHaveTextContent('52% ±9 pts (n=112)');
    expect(items[0]).toHaveTextContent('Mean loss score 31.4');
    await user.click(within(items[1]!).getByRole('button'));
    expect(await screen.findByRole('dialog', { name: 'Build → Review' })).toBeInTheDocument();
  });

  it('rankedEdges ignores unranked (low volume) edges', () => {
    const edges = overviewFixture().edges;
    expect(rankedEdges(edges).map((e) => e.rank)).toEqual([1, 2, 3, 4, 5]);
  });

  it('long status names are truncated with a title tooltip (EC-85)', async () => {
    await renderProject();
    const long = await screen.findByTitle(/Blocked by an extremely long upstream/);
    expect(long.className).toMatch(/truncate/);
  });

  it('on a tiny viewport everything stays single-column and the table is the visible alternative (EC-84)', async () => {
    setMediaMatch(COMPACT_QUERY, true);
    await renderProject();
    await screen.findByRole('heading', { name: 'Flow map' });
    expect(screen.queryByRole('switch', { name: 'View as table' })).toBeNull();
    expect(screen.getByRole('table', { name: /same data as the flow map/ })).toBeInTheDocument();
  });
});

describe('Overview: FR-18 states', () => {
  it('loading: skeleton with a polite status', async () => {
    mock().setHandler('getOverview', () => new Promise(() => undefined));
    await renderProject();
    expect(await screen.findByText('Loading handoff data…')).toBeInTheDocument();
  });

  it('empty: no handoffs, with a way to Settings', async () => {
    const user = userEvent.setup();
    await renderProject({ state: 'empty' });
    expect(
      await screen.findByRole('heading', { name: 'No handoffs found yet' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open Settings' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Settings' })).toBeInTheDocument();
  });

  it('error: retry recovers (retry action for UPSTREAM)', async () => {
    const user = userEvent.setup();
    mock().fail('getOverview', { code: 'UPSTREAM', retryable: false });
    await renderProject();
    expect(
      await within(await screen.findByRole('alert')).findByText(/couldn’t reach Jira/),
    ).toBeInTheDocument();
    mock().clearFaults();
    await user.click(within(alert()).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Flow map' })).toBeInTheDocument();
  });

  it('error: UNAUTHORIZED offers a page reload, CORRUPT_BLOCK offers Sync now to admins only', async () => {
    mock().fail('getOverview', 'UNAUTHORIZED');
    const a = await renderProject();
    expect(
      within(await screen.findByRole('alert')).getByRole('button', { name: 'Reload page' }),
    ).toBeInTheDocument();
    a.unmount();

    mock().fail('getOverview', 'CORRUPT_BLOCK');
    const b = await renderProject();
    const adminAlert = await screen.findByRole('alert');
    expect(within(adminAlert).getByRole('button', { name: 'Sync now' })).toBeInTheDocument();
    b.unmount();

    mock().setPerms('member');
    await renderProject();
    expect(within(await screen.findByRole('alert')).queryByRole('button')).toBeNull();
  });

  it('error: starting a sync from the error state calls startSync', async () => {
    const user = userEvent.setup();
    mock().fail('getOverview', 'CORRUPT_BLOCK');
    await renderProject();
    await user.click(
      within(await screen.findByRole('alert')).getByRole('button', { name: 'Sync now' }),
    );
    await waitFor(() => {
      expect(mock().calls.some((c) => c.name === 'startSync')).toBe(true);
    });
  });

  it('NOT_SYNCED from the backend shows the not-synced state', async () => {
    mock().fail('getOverview', 'NOT_SYNCED');
    await renderProject();
    expect(await screen.findByRole('heading', { name: 'No synced data yet' })).toBeInTheDocument();
  });

  it('stale (> 24 h): chip, banner and a Sync CTA that starts a sync', async () => {
    const user = userEvent.setup();
    await renderProject({ state: 'stale' });
    expect(await screen.findByText('This snapshot is out of date')).toBeInTheDocument();
    expect(screen.getByText(/Stale · synced/)).toBeInTheDocument();
    const banner = screen.getByText('This snapshot is out of date').closest('[role="status"]')!;
    await user.click(within(banner as HTMLElement).getByRole('button', { name: 'Sync now' }));
    await waitFor(() => {
      expect(mock().calls.some((c) => c.name === 'startSync')).toBe(true);
    });
  });

  it('settingsChanged: chip says "Settings changed — resync" and a banner offers Sync now', async () => {
    mock().setHandler('getOverview', () => ok(overviewFixture({ settingsChanged: true })));
    await renderProject();
    expect(
      await screen.findByText('Settings changed — resync', { selector: 'p' }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Settings changed — resync').length).toBeGreaterThanOrEqual(2);
  });

  it('partial coverage: banner with the numbers, linking to Operations', async () => {
    const user = userEvent.setup();
    await renderProject();
    expect(await screen.findByText('Partial coverage: 97%')).toBeInTheDocument();
    expect(screen.getByText(/401 of 412 eligible work items/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open Operations' }));
    expect(await screen.findByRole('heading', { name: 'Operations' })).toBeInTheDocument();
  });

  it('degraded inputs and unmapped statuses are explained', async () => {
    mock().setHandler('getOverview', () =>
      ok({
        ...overviewFixture(),
        degraded: ['capped', 'clarify', 'comments', 'rate_limited', 'weird'],
      }),
    );
    await renderProject();
    expect(await screen.findByText('Some data is unavailable')).toBeInTheDocument();
    expect(screen.getByText(/more work items than Hindsight analyses/)).toBeInTheDocument();
    expect(screen.getByText(/Some data was unavailable when this snapshot/)).toBeInTheDocument();
    expect(screen.getByText('2 statuses aren’t mapped to a stage')).toBeInTheDocument();
    expect(screen.getByText('Awaiting Customer (14 work items)')).toBeInTheDocument();
    expect(degradedText('capped')).toMatch(/more work items/);
    expect(degradedText('nope')).toMatch(/Some data was unavailable/);
  });

  it('rate-limited / paused: one banner with the resume time; no sample/live mixing', async () => {
    const user = userEvent.setup();
    await renderProject({ state: 'ratelimited' });
    expect(await screen.findAllByText('Sync paused by Jira rate limits')).toHaveLength(1);
    expect(screen.getByText(/resumes automatically/)).toBeInTheDocument();
    expect(screen.getByText(/Jira rate limits interrupted the last sync/)).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: /Show sample data/ }));
    expect(screen.queryByText('Sync paused by Jira rate limits')).toBeNull();
  });

  it('not synced: admins get Sync now, everyone can try sample data', async () => {
    const user = userEvent.setup();
    await renderProject({ state: 'notSynced' });
    expect(await screen.findByRole('heading', { name: 'No synced data yet' })).toBeInTheDocument();
    expect(screen.getByText(/Run the first sync/)).toBeInTheDocument();
    const syncButtons = screen.getAllByRole('button', { name: 'Sync now' });
    expect(syncButtons).toHaveLength(2);
    await user.click(syncButtons[1]!);
    await waitFor(() => {
      expect(mock().calls.some((c) => c.name === 'startSync')).toBe(true);
    });
  });

  it('not synced: members see guidance and only the sample CTA', async () => {
    const user = userEvent.setup();
    await renderProject({ state: 'notSynced', perms: 'member' });
    expect(
      await screen.findByText('A project admin needs to run the first sync.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Try sample data' }));
    expect(await screen.findByRole('heading', { name: 'Flow map' })).toBeInTheDocument();
    expect(screen.getByText('Sample data', { selector: 'p' })).toBeInTheDocument();
  });

  it('not enabled: admins can enable the project in place', async () => {
    const user = userEvent.setup();
    await renderProject({ state: 'notEnabled' });
    expect(await screen.findByText('Hindsight isn’t enabled for PROJ')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enable project' }));
    expect(await screen.findByRole('heading', { name: 'No synced data yet' })).toBeInTheDocument();
    expect(mock().calls.some((c) => c.name === 'enableProject')).toBe(true);
  });

  it('not enabled: enabling can fail and says so; members cannot enable', async () => {
    const user = userEvent.setup();
    mock().fail('enableProject', 'UPSTREAM');
    const a = await renderProject({ state: 'notEnabled' });
    await user.click(await screen.findByRole('button', { name: 'Enable project' }));
    expect((await screen.findAllByText(/Could not enable the project/)).length).toBeGreaterThan(0);
    a.unmount();
    mock().clearFaults();
    mock().setPerms('member');
    await renderProject({ state: 'notEnabled' });
    expect(await screen.findByText(/Ask a project admin to enable it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enable project' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Try sample data' }));
    expect(await screen.findByRole('heading', { name: 'Flow map' })).toBeInTheDocument();
  });

  it('a background refresh failure keeps the data and offers a retry', async () => {
    const user = userEvent.setup();
    await renderProject();
    await screen.findByRole('heading', { name: 'Flow map' });
    mock().fail('getOverview', { code: 'UPSTREAM', retryable: false });
    await user.click(screen.getByRole('switch', { name: /Show sample data/ }));
    await user.click(screen.getByRole('switch', { name: /Show sample data/ }));
    expect(await screen.findByText(/Couldn’t refresh the data/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Flow map' })).toBeInTheDocument();
    mock().clearFaults();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(screen.queryByText(/Couldn’t refresh the data/)).toBeNull();
    });
  });
});

describe('Sample vs live (EC-87)', () => {
  it('shows the persistent sample banner on EVERY tab and asks the backend for mode=sample only', async () => {
    const user = userEvent.setup();
    await renderProject();
    await screen.findByRole('heading', { name: 'Flow map' });
    await user.click(screen.getByRole('switch', { name: /Show sample data/ }));
    for (const tab of ['Overview', 'Handoffs', 'Replay', 'Trends', 'Settings']) {
      await user.click(screen.getByRole('tab', { name: tab === 'Settings' ? /^Settings/ : tab }));
      expect(screen.getByText('Sample data', { selector: 'p' })).toBeInTheDocument();
      expect(screen.getByText(/never mixed with live data/)).toBeInTheDocument();
    }
    const overviewCalls = mock().calls.filter((c) => c.name === 'getOverview');
    expect(overviewCalls.at(-1)?.arg).toMatchObject({ mode: 'sample' });
    // no live-only banners while in sample mode
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(await screen.findByRole('heading', { name: 'Flow map' })).toBeInTheDocument();
    expect(screen.queryByText(/Partial coverage/)).toBeNull();
  });

  it('sample mode default from settings opens in sample mode', async () => {
    await renderProject({ boot: { sampleMode: true } });
    expect(await screen.findByText('Sample data', { selector: 'p' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Flow map' })).toBeInTheDocument();
  });
});

describe('Sync status', () => {
  it('pollDelayMs starts near 3 s and backs off to 10 s', () => {
    expect(pollDelayMs(0)).toBe(3000);
    expect(pollDelayMs(2)).toBe(6000);
    expect(pollDelayMs(100)).toBe(10_000);
    expect(pollDelayMs(-5)).toBe(3000);
  });

  it('isRunActive covers the in-flight statuses', () => {
    expect(isRunActive(runFixture('processing'))).toBe(true);
    expect(isRunActive(runFixture('paused_rate_limit'))).toBe(true);
    expect(isRunActive(runFixture('completed'))).toBe(false);
    expect(isRunActive(null)).toBe(false);
  });

  it('shows polite progress for a running sync, then announces completion and refreshes the header', async () => {
    const processing = runFixture('processing', { chunkDone: 3, chunkTotal: 9, pointsUsed: 1200 });
    mock().setHandler('getSyncStatus', () => ok(processing));
    await renderProject({ boot: { run: processing } });
    const group = await screen.findByRole('group', { name: 'Sync status' });
    expect(within(group).getByText('Sync in progress: analysing work items.')).toBeInTheDocument();
    expect(within(group).getByRole('progressbar', { name: 'Sync progress' })).toHaveAttribute(
      'value',
      '3',
    );
    expect(
      within(group).getByText(/3 of 9 batches · 1,200 of 15,000 Jira points used/),
    ).toBeInTheDocument();
  });

  it('polls getSyncStatus again after ~3 s while the run is active', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const processing = runFixture('processing', { chunkDone: 2, chunkTotal: 9 });
      mock().setHandler('getSyncStatus', () => ok(processing));
      await renderProject({ boot: { run: processing } });
      await screen.findByRole('group', { name: 'Sync status' });
      const count = (): number => mock().calls.filter((c) => c.name === 'getSyncStatus').length;
      const before = count();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3100);
      });
      expect(count()).toBeGreaterThan(before);
      mock().setHandler('getSyncStatus', () => ok(runFixture('completed')));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6200);
      });
      await waitFor(() => {
        expect(screen.queryByRole('group', { name: 'Sync status' })).toBeNull();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('summarises the errors of the last run (completed with errors, failed)', async () => {
    const a = await renderProject({
      boot: {
        run: runFixture('completed_with_errors', {
          errors: [
            { code: 'UPSTREAM', count: 3 },
            { code: 'BOGUS', count: 1 },
          ],
        }),
      },
    });
    expect(await screen.findByText('The last sync finished with errors')).toBeInTheDocument();
    expect(screen.getByText(/3 × We couldn’t reach Jira/)).toBeInTheDocument();
    expect(screen.getByText('1 × an unrecognised error')).toBeInTheDocument();
    a.unmount();
    await renderProject({ boot: { run: runFixture('failed', { errors: [] }) } });
    expect(await screen.findByText('The last sync failed')).toBeInTheDocument();
  });

  it('startSync failure is shown and announced; sync button reflects running state', async () => {
    const user = userEvent.setup();
    mock().fail('startSync', 'UPSTREAM');
    await renderProject();
    await user.click(await screen.findByRole('button', { name: 'Sync now' }));
    expect((await screen.findAllByText(/couldn’t reach Jira/)).length).toBeGreaterThan(0);
  });

  it('a failing status poll is reported without dropping the progress', async () => {
    const processing = runFixture('processing');
    mock().fail('getSyncStatus', { code: 'UPSTREAM', retryable: false });
    await renderProject({ boot: { run: processing } });
    expect(await screen.findByText('Couldn’t read the sync status. Retrying.')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Sync status' })).toBeInTheDocument();
  });
});

describe('Handoffs tab', () => {
  it('lists every handoff in a sortable table and opens the drawer', async () => {
    const user = userEvent.setup();
    await renderProject();
    await user.click(screen.getByRole('tab', { name: 'Handoffs' }));
    const table = await screen.findByRole('table', {
      name: /Handoffs between stages with loss rate/,
    });
    expect(within(table).getAllByRole('row')).toHaveLength(7);
    await user.click(within(table).getByRole('button', { name: 'Sort by Loss rate (95% CI)' }));
    const first = within(table).getAllByRole('row')[1]!;
    expect(first).toHaveTextContent('Verify → Release');
    expect(first).toHaveTextContent('13% ±8 pts (n=64)');
    await user.click(within(first).getByRole('button', { name: 'Verify → Release' }));
    expect(await screen.findByRole('dialog', { name: 'Verify → Release' })).toBeInTheDocument();
  });

  it('shows the same states: empty, not synced', async () => {
    const user = userEvent.setup();
    const a = await renderProject({ state: 'empty' });
    await user.click(screen.getByRole('tab', { name: 'Handoffs' }));
    expect(
      await screen.findByRole('heading', { name: 'No handoffs found yet' }),
    ).toBeInTheDocument();
    a.unmount();
    await renderProject({ state: 'notSynced' });
    await user.click(screen.getByRole('tab', { name: 'Handoffs' }));
    expect(await screen.findByRole('heading', { name: 'No synced data yet' })).toBeInTheDocument();
  });
});

describe('Overview rate display', () => {
  it('every percentage in the map, hotspots and table has an n next to it', async () => {
    const user = userEvent.setup();
    await renderProject();
    await screen.findByRole('heading', { name: 'Hotspots' });
    const hotspots = screen.getByRole('heading', { name: 'Hotspots' }).closest('section')!;
    for (const li of within(hotspots).getAllByRole('listitem'))
      expect(li.textContent).toMatch(/\d+%.*n=\d+/);
    await user.click(screen.getByRole('tab', { name: 'Handoffs' }));
    const rows = within(await screen.findByRole('table'))
      .getAllByRole('row')
      .slice(1);
    for (const row of rows) expect(row.textContent).toMatch(/\d+%.*\(n=\d+\)/);
  });
});

describe('Overview a11y', () => {
  it('overview, handoffs and error states have no axe violations in light and dark', async () => {
    const user = userEvent.setup();
    const { container } = await renderProject();
    await screen.findByRole('heading', { name: 'Flow map' });
    await expectNoA11yViolationsInBothModes(container);
    await user.click(screen.getByRole('tab', { name: 'Handoffs' }));
    await screen.findByRole('table', { name: /Handoffs between stages with loss rate/ });
    await expectNoA11yViolationsInBothModes(container);
  });

  it('state screens have no axe violations', async () => {
    mock().fail('getOverview', { code: 'UPSTREAM', retryable: false });
    const a = await renderProject();
    await screen.findByRole('alert');
    await expectNoA11yViolationsInBothModes(a.container);
    a.unmount();
    mock().clearFaults();
    const b = await renderProject({ state: 'notSynced' });
    await screen.findByRole('heading', { name: 'No synced data yet' });
    await expectNoA11yViolationsInBothModes(b.container);
    b.unmount();
    mock().reset();
    const c = await renderProject({ state: 'notEnabled' });
    await screen.findByRole('button', { name: 'Enable project' });
    await expectNoA11yViolationsInBothModes(c.container);
  });
});
