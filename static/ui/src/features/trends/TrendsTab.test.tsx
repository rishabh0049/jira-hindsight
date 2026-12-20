import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ok } from '@shared/result';
import { expectNoA11yViolationsInBothModes } from '../../../tests/a11y';
import { ensureHindsightMock } from '../../../tests/mocks/bridge';
import { proofFixture, trendsFixture } from '../../../tests/mocks/fixtures';
import TrendsTab from './TrendsTab';
import { must, renderInProject } from './testSupport';

const mock = () => ensureHindsightMock();
const show = (canExport = true, mode: 'live' | 'sample' = 'live') =>
  renderInProject(<TrendsTab projectKey="PROJ" mode={mode} canExport={canExport} />, { mode });

describe('TrendsTab', () => {
  it('loading skeleton then 7 charts (overall + top 6) with text alternatives', async () => {
    mock().setState('loading');
    const a = show();
    expect(screen.getByRole('status')).toHaveTextContent('Loading trends…');
    a.unmount();
    mock().reset();

    const { container } = show();
    expect(await screen.findByRole('heading', { level: 2, name: 'Trends' })).toBeInTheDocument();
    const charts = await screen.findAllByRole('img', { name: /weekly loss rate/ });
    expect(charts).toHaveLength(7);
    expect(screen.getAllByText('Show data table')).toHaveLength(7);
    // every chart has a described, real table behind a <details>
    const first = must(container.querySelector('details'));
    await userEvent.click(within(first).getByText('Show data table'));
    expect(first.open).toBe(true);
    const table = within(first).getByRole('table', { name: /Weekly loss rate: All handoffs/ });
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(headers).toEqual([
      'Week starting',
      'Handoffs (n)',
      'Lost context',
      'Loss rate',
      '95% CI',
      'Partial week',
    ]);
    const body = within(table).getAllByRole('row').slice(1);
    expect(body).toHaveLength(12);
    expect(body[body.length - 1]).toHaveTextContent('Yes');
    // rates in the table carry n
    for (const row of body) expect(row.textContent).toMatch(/\(n=\d+\)|—/);
    await expectNoA11yViolationsInBothModes(container);
  });

  it('partial week is hatched (pattern, not colour only) and excluded from the comparison text', async () => {
    const { container } = show();
    await screen.findAllByRole('img', { name: /weekly loss rate/ });
    const svg = must(container.querySelector('svg[role="img"]'));
    expect(svg.querySelector('pattern')).not.toBeNull();
    const hatched = svg.querySelector('rect[fill^="url(#tc-hatch-"]');
    expect(hatched).not.toBeNull();
    expect(svg.querySelector('path[class*="partialLine"]')).not.toBeNull();
    const data = trendsFixture({ mode: 'live', weeks: 12 });
    const latestComplete = data.overall[data.overall.length - 2];
    const partial = data.overall[data.overall.length - 1];
    expect(partial?.partial).toBe(true);
    const compare = must(screen.getAllByText(/^Week of /)[0]);
    expect(compare.textContent).toContain(`(n=${latestComplete?.n})`);
    expect(compare.textContent).not.toContain(`(n=${partial?.n})`);
    expect(compare.textContent).toMatch(/points (higher|lower) than the week before|unchanged/);
    expect(screen.getAllByText(/partial week is not included/).length).toBeGreaterThan(0);
    expect(
      screen.getByText(/Partial week \(hatched, left out of comparisons\)/),
    ).toBeInTheDocument();
  });

  it('weeks selector refetches with the chosen range', async () => {
    show();
    await screen.findAllByRole('img', { name: /weekly loss rate/ });
    expect(mock().calls.find((c) => c.name === 'getTrends')?.arg).toMatchObject({
      weeks: 12,
      mode: 'live',
    });
    await userEvent.selectOptions(screen.getByLabelText('Time range'), 'Last 26 weeks');
    await waitFor(() => {
      expect(
        mock().calls.some(
          (c) => c.name === 'getTrends' && (c.arg as { weeks: number }).weeks === 26,
        ),
      ).toBe(true);
    });
    const tables = await screen.findAllByRole('img', { name: /over 26 weeks/ });
    expect(tables.length).toBe(7);
  });

  it('Proof card: both arms with n and CI, risk difference with CI, and the association label', async () => {
    const { container } = show();
    const heading = await screen.findByRole('heading', { name: 'Does the Guard help?' });
    const card = must(heading.closest('section'));
    const p = proofFixture();
    expect(
      within(card).getByText(`${Math.round(p.exposed.rate * 100)}% (n=${p.exposed.n})`, {
        exact: false,
      }),
    ).toBeInTheDocument();
    expect(
      within(card).getByText(`${Math.round(p.unexposed.rate * 100)}% (n=${p.unexposed.n})`, {
        exact: false,
      }),
    ).toBeInTheDocument();
    const rows = within(card).getAllByRole('row');
    expect(rows[1]?.textContent).toMatch(/–/); // CI range
    expect(
      within(card).getByText(/Difference: -?\d+ points \(95% CI -?\d+ to -?\d+ points\)/),
    ).toBeInTheDocument();
    expect(within(card).getByText(/lost context less often/)).toBeInTheDocument();
    expect(
      within(card).getByText('Association, not causation (self-selection possible)'),
    ).toBeInTheDocument();
    await expectNoA11yViolationsInBothModes(container);
  });

  it.each([
    ['null proof', () => ({ ...trendsFixture({ mode: 'live' }), proof: null })],
    [
      'an arm below MIN_SUPPORT',
      () => ({
        ...trendsFixture({ mode: 'live' }),
        proof: { ...proofFixture(), unexposed: { ...proofFixture().unexposed, n: 14 } },
      }),
    ],
  ])('Proof card empty state names the per-arm threshold (%s)', async (_n, make) => {
    mock().setHandler('getTrends', () => ok(make()));
    const { container } = show();
    expect(await screen.findByText('Not enough data to compare yet')).toBeInTheDocument();
    expect(screen.getByText(/at least 15 handoffs in each group/)).toBeInTheDocument();
    expect(
      screen.getByText('Association, not causation (self-selection possible)'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Difference:/)).toBeNull();
    await expectNoA11yViolationsInBothModes(container);
  });

  it('positive and unclear risk differences are worded neutrally and keep the label', async () => {
    const base = trendsFixture({ mode: 'live' });
    mock().setHandler('getTrends', () =>
      ok({
        ...base,
        proof: {
          ...proofFixture(),
          riskDifference: 0.1,
          riskDifferenceCi: [0.02, 0.2] as [number, number],
        },
      }),
    );
    const a = show();
    expect(await screen.findByText(/lost context more often/)).toBeInTheDocument();
    a.unmount();
    mock().setHandler('getTrends', () =>
      ok({
        ...base,
        proof: {
          ...proofFixture(),
          riskDifference: 0.01,
          riskDifferenceCi: [-0.1, 0.12] as [number, number],
        },
      }),
    );
    show();
    expect(await screen.findByText(/No clear difference/)).toBeInTheDocument();
    expect(screen.getByText(/Association, not causation/)).toBeInTheDocument();
  });

  it('empty state when there are no weeks yet; proof explanation still shown', async () => {
    mock().setState('empty');
    show();
    expect(await screen.findByText('No trend data yet')).toBeInTheDocument();
    expect(screen.getByText('Not enough data to compare yet')).toBeInTheDocument();
  });

  it('error: actionable, retry works; NOT_SYNCED offers no dead button', async () => {
    mock().fail('getTrends', 'UPSTREAM');
    const a = show();
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load trends');
    mock().clearFaults();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findAllByRole('img', { name: /weekly loss rate/ })).toHaveLength(7);
    a.unmount();
    mock().reset();
    mock().fail('getTrends', 'NOT_SYNCED');
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent(/hasn’t been synced/);
    expect(screen.queryByRole('button', { name: /Sync now/ })).toBeNull();
  });

  it('long edge labels truncate with a title (EC-85)', async () => {
    const base = trendsFixture({ mode: 'live' });
    const long = 'Some very long stage name → another very long stage name that overflows the card';
    mock().setHandler('getTrends', () =>
      ok({ ...base, byEdge: base.byEdge.map((e, i) => (i === 0 ? { ...e, label: long } : e)) }),
    );
    show();
    const el = await screen.findByTitle(long);
    expect(el.className).toContain('hs-truncate');
  });

  it('weeks without any handoffs show a message instead of an empty plot', async () => {
    const base = trendsFixture({ mode: 'live' });
    mock().setHandler('getTrends', () =>
      ok({
        ...base,
        byEdge: base.byEdge.map((e, i) =>
          i === 0
            ? { ...e, points: e.points.map((p) => ({ ...p, n: 0, k: 0, rate: 0, partial: false })) }
            : e,
        ),
      }),
    );
    show();
    await screen.findAllByRole('img', { name: /weekly loss rate/ });
    expect(screen.getByText('No weeks with handoffs yet.')).toBeInTheDocument();
    expect(screen.getAllByText('Not enough complete weeks to compare yet.').length).toBeGreaterThan(
      0,
    );
  });
});

describe('Export', () => {
  async function capture(button: string): Promise<{ text: string; name: string }> {
    let blob: Blob | undefined;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      blob = b as Blob;
      return 'blob:x';
    });
    let name = '';
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      name = this.download;
    });
    await userEvent.click(await screen.findByRole('button', { name: button }));
    expect(click).toHaveBeenCalled();
    if (!blob) throw new Error('no blob');
    return { text: await blob.text(), name };
  }

  it('CSV and JSON include the snapshot seq and settings; live announces completion', async () => {
    show(true);
    const csv = await capture('Download CSV');
    expect(csv.name).toBe('hindsight-PROJ-trends-seq42.csv');
    const lines = csv.text.replace(/^\uFEFF/, '').split('\r\n');
    expect(lines[0]).toContain('snapshot_seq');
    expect(lines[1]).toContain(',42,live,');
    expect(lines[1]).toContain(',72,25,90');
    expect(await screen.findByText('Export downloaded.')).toBeInTheDocument();
    const json = await capture('Download JSON');
    expect(json.name).toBe('hindsight-PROJ-trends-seq42.json');
    const doc = JSON.parse(json.text) as {
      meta: { snapshot: { seq: number }; settings: { windowHours: number } };
    };
    expect(doc.meta.snapshot.seq).toBe(42);
    expect(doc.meta.settings.windowHours).toBe(72);
  });

  it('sample exports are labelled as sample', async () => {
    show(true, 'sample');
    const json = await capture('Download JSON');
    expect(json.name).toBe('hindsight-PROJ-trends-seq1-sample.json');
  });

  it('no export controls without permission', async () => {
    show(false);
    await screen.findAllByRole('img', { name: /weekly loss rate/ });
    expect(screen.queryByRole('button', { name: /Download/ })).toBeNull();
  });

  it('export buttons are keyboard operable', async () => {
    show(true);
    const csv = await screen.findByRole('button', { name: 'Download CSV' });
    const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    csv.focus();
    await userEvent.keyboard('{Enter}');
    expect(spy).toHaveBeenCalledOnce();
  });
});
