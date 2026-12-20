import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ok } from '@shared/result';
import { expectNoA11yViolationsInBothModes } from '../../../tests/a11y';
import { edgeDetailFixture } from '../../../tests/mocks/fixtures';
import { mock, renderProject } from '../overview/testkit';

async function openEdge(name: string) {
  const user = userEvent.setup();
  const hotspot = await screen.findByRole('button', { name: `Open details for ${name}` });
  hotspot.focus();
  await user.keyboard('{Enter}');
  const dialog = await screen.findByRole('dialog', { name });
  await within(dialog).findByRole('heading', { name: 'Signals' });
  return { user, dialog, hotspot };
}

describe('Edge drawer', () => {
  it('header: edge label, rate ± CI and n', async () => {
    await renderProject();
    const { dialog } = await openEdge('Define → Build');
    expect(within(dialog).getByText('52% ±9 pts (n=112) lost context')).toBeInTheDocument();
    expect(
      within(dialog).getByText(/58 of 112 handoffs lost context · mean loss score 31\.4/),
    ).toBeInTheDocument();
    expect(mock().calls.some((c) => c.name === 'getEdgeDetail')).toBe(true);
  });

  it('signals: stacked bar plus a legend with every value as text', async () => {
    await renderProject();
    const { dialog } = await openEdge('Define → Build');
    const list = within(dialog).getByRole('heading', { name: 'Signals' }).closest('section')!;
    expect(within(list).getByText('Clarification asked: 34% (n=58)')).toBeInTheDocument();
    expect(within(list).getByText('Sent back: 27% (n=58)')).toBeInTheDocument();
    expect(within(list).getAllByRole('listitem')).toHaveLength(6);
  });

  it('learned checklist: label, backend evidence verbatim, paired bars with text, compliant line', async () => {
    await renderProject();
    const { dialog } = await openEdge('Define → Build');
    const detail = edgeDetailFixture('define>build')!;
    for (const item of detail.learned) {
      expect(within(dialog).getByText(item.evidence)).toBeInTheDocument();
      expect(within(dialog).getByRole('heading', { name: item.label })).toBeInTheDocument();
    }
    const first = within(dialog).getByText(detail.learned[0]!.evidence).closest('li')!;
    expect(first).toHaveTextContent('When missing');
    expect(first).toHaveTextContent('52% (n=25)');
    expect(first).toHaveTextContent('When present');
    expect(first).toHaveTextContent('19% (n=84)');
    expect(
      within(dialog).getByText(
        '52% (n=112) lost context overall vs 14% (n=71) when the checklist was complete',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText('Baseline checklist — not learned yet')).toBeNull();
  });

  it('baseline edges are labelled "not learned yet" and list the generic items', async () => {
    const user = userEvent.setup();
    await renderProject();
    await user.click(screen.getByRole('tab', { name: 'Handoffs' }));
    await user.click(await screen.findByRole('button', { name: 'Verify → Release' }));
    const dialog = await screen.findByRole('dialog', { name: 'Verify → Release' });
    expect(
      await within(dialog).findByText('Baseline checklist — not learned yet'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('Fix version')).toBeInTheDocument();
    expect(within(dialog).queryByText(/when the checklist was complete/)).toBeNull();
  });

  it('trend: recent vs prior with n and the direction in words', async () => {
    await renderProject();
    const { dialog } = await openEdge('Define → Build');
    expect(
      within(dialog).getByText(
        /Recent period: 46% \(n=48\)\. Period before: 57% \(n=64\)\. Down 11 points\./,
      ),
    ).toBeInTheDocument();
  });

  it('trend: "up" and "no change" wording, and no trend card when absent', async () => {
    mock().setHandler('getEdgeDetail', (arg) => {
      const d = edgeDetailFixture(arg.edgeId, arg.mode)!;
      return ok({
        ...d,
        trend:
          arg.edgeId === 'define>build'
            ? { recent: { rate: 0.6, n: 20 }, prior: { rate: 0.5, n: 30 } }
            : arg.edgeId === 'build>review'
              ? { recent: { rate: 0.3, n: 20 }, prior: { rate: 0.3, n: 30 } }
              : null,
      });
    });
    await renderProject();
    const a = await openEdge('Define → Build');
    expect(within(a.dialog).getByText(/Up 10 points\./)).toBeInTheDocument();
    await a.user.keyboard('{Escape}');
    const b = await openEdge('Build → Review');
    expect(within(b.dialog).getByText(/No change\./)).toBeInTheDocument();
    await b.user.keyboard('{Escape}');
    const c = await openEdge('Review → Verify');
    expect(within(c.dialog).queryByRole('heading', { name: 'Recent trend' })).toBeNull();
  });

  it('examples: only work items the viewer can see, summaries as plain text, copy-key buttons', async () => {
    mock().setJiraHandler(() => {
      return new Response(
        JSON.stringify({
          issues: [
            {
              key: 'PROJ-41',
              fields: { summary: 'Add retry to webhook delivery', status: { name: 'In Review' } },
            },
            {
              key: 'PROJ-88',
              fields: {
                summary: '<img src=x onerror=alert(1)> escaped, not rendered',
                status: { name: 'Verify' },
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    await renderProject();
    const { user, dialog } = await openEdge('Define → Build');
    expect(await within(dialog).findByText('Add retry to webhook delivery')).toBeInTheDocument();
    expect(
      within(dialog).getByText('<img src=x onerror=alert(1)> escaped, not rendered'),
    ).toBeInTheDocument();
    expect(dialog.querySelector('img')).toBeNull();
    // PROJ-57 / 63 / 91 are not visible to this viewer: not listed
    expect(within(dialog).queryByText('PROJ-57')).toBeNull();
    expect(within(dialog).getAllByText(/^PROJ-\d+$/)).toHaveLength(2);
    expect(within(dialog).getByText('Status: In Review')).toBeInTheDocument();
    // no anchors to navigate anywhere (sandbox: no popups / top navigation)
    expect(within(dialog).queryByRole('link')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Copy key PROJ-41' }));
    await expect(navigator.clipboard.readText()).resolves.toBe('PROJ-41');
    // the query only ever contains validated issue keys
    const jql = decodeURIComponent(mock().jiraCalls[0]?.path ?? '');
    expect(jql).toContain('key in (PROJ-41,PROJ-57,PROJ-63,PROJ-88,PROJ-91)');
  });

  it('examples: none visible, and a failing Jira call offers a retry', async () => {
    mock().setJiraHandler(() => new Response('{}', { status: 500 }));
    await renderProject();
    const { user, dialog } = await openEdge('Define → Build');
    expect(
      await within(dialog).findByText('Couldn’t load the example work items.'),
    ).toBeInTheDocument();
    mock().setJiraHandler(() => new Response(JSON.stringify({ issues: [] }), { status: 200 }));
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(
      await within(dialog).findByText('There are no example work items you can view.'),
    ).toBeInTheDocument();
  });

  it('examples: sample mode never calls Jira and says the keys are not real', async () => {
    const user = userEvent.setup();
    await renderProject({ boot: { sampleMode: true } });
    await openEdge('Define → Build');
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByText(/Sample data: the example work items are not real/),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('Sample data', { selector: 'span' })).toBeInTheDocument();
    expect(mock().jiraCalls).toHaveLength(0);
    expect(mock().calls.find((c) => c.name === 'getEdgeDetail')?.arg).toMatchObject({
      mode: 'sample',
    });
    await user.keyboard('{Escape}');
  });

  it('Rovo CTA only when Rovo is available', async () => {
    const a = await renderProject();
    const first = await openEdge('Define → Build');
    expect(
      within(first.dialog).getByRole('heading', { name: 'Ask Hindsight in Rovo' }),
    ).toBeInTheDocument();
    await first.user.click(within(first.dialog).getByRole('button', { name: 'Copy Rovo prompt' }));
    await expect(navigator.clipboard.readText()).resolves.toBe(
      'Why do Define → Build handoffs lose context in PROJ, and what should we add to the handoff?',
    );
    a.unmount();
    await renderProject({ boot: { rovo: false } });
    const second = await openEdge('Define → Build');
    expect(within(second.dialog).queryByText(/Rovo/)).toBeNull();
  });

  it('focus is trapped in the drawer, Esc closes it and returns focus to the opener', async () => {
    await renderProject();
    const { user, dialog, hotspot } = await openEdge('Define → Build');
    for (let i = 0; i < 14; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    for (let i = 0; i < 6; i++) {
      await user.tab({ shift: true });
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(hotspot).toHaveFocus();
  });

  it('the close button closes the drawer from the flow map too (map opener keeps focus)', async () => {
    const user = userEvent.setup();
    await renderProject();
    await screen.findByRole('heading', { name: 'Flow map' });
    const edge = screen.getByRole('button', { name: /Build → Review: / });
    edge.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Build → Review' });
    await user.click(within(dialog).getByRole('button', { name: 'Close dialog' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(edge).toHaveFocus();
  });

  it('errors: NOT_FOUND has no action, a retryable failure can be retried', async () => {
    mock().fail('getEdgeDetail', 'NOT_FOUND');
    await renderProject();
    const user = userEvent.setup();
    const hotspot = await screen.findByRole('button', { name: 'Open details for Define → Build' });
    await user.click(hotspot);
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/couldn’t find what you asked for/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Try again' })).toBeNull();
    await user.keyboard('{Escape}');
    mock().fail('getEdgeDetail', { code: 'UPSTREAM', retryable: false });
    await user.click(hotspot);
    const again = await screen.findByRole('dialog');
    mock().clearFaults();
    await user.click(await within(again).findByRole('button', { name: 'Try again' }));
    expect(await within(again).findByRole('heading', { name: 'Signals' })).toBeInTheDocument();
  });

  it('empty signal list is explained', async () => {
    mock().setHandler('getEdgeDetail', (arg) =>
      ok({
        ...edgeDetailFixture(arg.edgeId, arg.mode)!,
        signals: [],
        learned: [],
        baseline: false,
      }),
    );
    await renderProject();
    const { dialog } = await openEdge('Define → Build');
    expect(
      within(dialog).getByText('No signals were recorded for this handoff.'),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText('No checklist item stood out for this handoff.'),
    ).toBeInTheDocument();
  });

  it('has no axe violations in light and dark', async () => {
    await renderProject();
    const { dialog } = await openEdge('Define → Build');
    await within(dialog).findByText('Add retry to webhook delivery');
    await expectNoA11yViolationsInBothModes(dialog);
  });
});
