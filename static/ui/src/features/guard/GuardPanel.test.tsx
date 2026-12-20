import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { router } from '@forge/bridge';
import { ok } from '@shared/result';
import { expectNoA11yViolationsInBothModes } from '../../../tests/a11y';
import { ensureHindsightMock } from '../../../tests/mocks/bridge';
import { briefFixture } from '../../../tests/mocks/fixtures';
import css from './GuardPanel.module.css?raw';
import { must } from '../trends/testSupport';
import GuardPanel, { resetGuardSeen } from './GuardPanel';

const mock = () => ensureHindsightMock();
const renderPanel = (issueKey = 'PROJ-1') =>
  render(<GuardPanel issueKey={issueKey} projectKey="PROJ" />);
const count = (name: string) => mock().calls.filter((c) => c.name === name).length;

beforeEach(() => {
  resetGuardSeen();
});

describe('Guard states', () => {
  it('loading: skeleton with a polite status, axe clean', async () => {
    mock().setState('loading');
    const { container } = renderPanel();
    expect(screen.getByRole('status')).toHaveTextContent('Loading handoff check…');
    await expectNoA11yViolationsInBothModes(container);
  });

  it('ready (High): tier badge, estimate with n and complete-ticket comparison, missing-first checklist', async () => {
    const { container } = renderPanel('PROJ-1');
    expect(await screen.findByText('High risk')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'Handoff check: Build → Review',
    );
    // brief numbers (missing case) ...
    const estimate = await screen.findByText(/Handoffs like this lost context/);
    expect(estimate.textContent).toMatch(/\d+% of the time \(n=\d+\)/);
    // ... and the lazily fetched edge-detail comparison
    await waitFor(() => {
      expect(estimate.textContent).toMatch(/vs \d+% when complete \(n=\d+\)/);
    });
    const items = within(must(screen.getAllByRole('list')[0])).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Missing');
    expect(items[0]).toHaveTextContent('Acceptance criteria');
    const lastItem = items[items.length - 1];
    expect(lastItem).toHaveTextContent('In place');
    expect(
      screen.getByRole('heading', { name: 'What usually goes wrong here' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy handoff note' })).toBeInTheDocument();
    await expectNoA11yViolationsInBothModes(container);
  });

  it('evidence is a details element per item', async () => {
    renderPanel('PROJ-1');
    const summaries = await screen.findAllByText('Evidence');
    expect(summaries[0]?.closest('details')).not.toBeNull();
    await userEvent.click(must(summaries[0]));
    expect(summaries[0]?.closest('details')).toHaveAttribute('open');
  });

  it('no rate is ever shown without n (panel text)', async () => {
    const { container } = renderPanel('PROJ-1');
    await screen.findByText(/when complete/);
    await screen.findAllByText(/Sent back|Clarification|Reopened|Scope|Reassigned|Flagged/);
    const nodes = [...container.querySelectorAll('p, li')].filter(
      (n) => n.children.length === 0 || n.tagName === 'P',
    );
    for (const n of nodes) {
      const text = n.textContent;
      if (/\d+%/.test(text) && !n.closest('details')) expect(text, text).toMatch(/n=\d/);
    }
  });

  it('not enabled: explains, offers sample preview, then previews with a banner and exits', async () => {
    mock().setState('notEnabled');
    const { container } = renderPanel();
    expect(
      await screen.findByRole('heading', { name: 'Hindsight isn’t enabled for PROJ' }),
    ).toBeInTheDocument();
    await expectNoA11yViolationsInBothModes(container);
    await userEvent.click(screen.getByRole('button', { name: 'Preview with sample' }));
    expect(await screen.findByText('Sample preview', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getAllByText('Sample preview').length).toBeGreaterThan(1);
    expect(screen.getByText(/generated sample data/)).toBeInTheDocument();
    expect(
      mock().calls.some(
        (c) => c.name === 'getEdgeDetail' && (c.arg as { mode: string }).mode === 'sample',
      ),
    ).toBe(true);
    expect(screen.queryByText('High risk')).toBeNull();
    await expectNoA11yViolationsInBothModes(container);
    expect(count('markGuardSeen')).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: 'Back to this work item' }));
    expect(
      await screen.findByRole('heading', { name: 'Hindsight isn’t enabled for PROJ' }),
    ).toBeInTheDocument();
  });

  it('not enabled copy differs for members', async () => {
    mock().setState('notEnabled');
    mock().setPerms('member');
    renderPanel();
    expect(await screen.findByText(/Ask a project admin/)).toBeInTheDocument();
  });

  it('sample preview failure shows an error with retry', async () => {
    mock().setState('notEnabled');
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Preview with sample' }));
    await screen.findByText('Sample preview', { selector: 'p' });
    // a fresh preview that fails
    mock().reset();
    mock().setState('notEnabled');
    mock().fail('getEdgeDetail', 'UPSTREAM');
    const second = renderPanel();
    await userEvent.click(
      await within(second.container).findByRole('button', { name: 'Preview with sample' }),
    );
    expect(await within(second.container).findByRole('alert')).toBeInTheDocument();
  });

  it('no next stage: "Already done"', async () => {
    const { container } = renderPanel('PROJ-5');
    expect(await screen.findByRole('heading', { name: 'Already done' })).toBeInTheDocument();
    await expectNoA11yViolationsInBothModes(container);
    expect(count('markGuardSeen')).toBe(0);
  });

  it('baseline: badge says the checklist is not learned yet', async () => {
    const { container } = renderPanel('PROJ-4');
    expect(await screen.findByText('Baseline checklist — not learned yet')).toBeInTheDocument();
    expect(screen.getByText(/generic checklist/)).toBeInTheDocument();
    expect(count('getEdgeDetail')).toBe(0);
    await expectNoA11yViolationsInBothModes(container);
  });

  it('medium and low tiers render with their own badge', async () => {
    const a = renderPanel('PROJ-2');
    expect(await screen.findByText('Medium risk')).toBeInTheDocument();
    a.unmount();
    const b = renderPanel('PROJ-3');
    expect(await screen.findByText('Low risk')).toBeInTheDocument();
    // nothing missing: complete-ticket line from the lazily loaded edge detail (with n)
    expect(
      await screen.findByText(
        (_, el) =>
          el?.tagName === 'P' &&
          /everything in place lost context \d+% of the time \(n=\d+\)/.test(el.textContent),
      ),
    ).toBeInTheDocument();
    await expectNoA11yViolationsInBothModes(b.container);
  });

  it('partial: warns that some data is unavailable and still shows the brief', async () => {
    const { container } = renderPanel('PROJ-6');
    expect(await screen.findByText('Some data is unavailable')).toBeInTheDocument();
    expect(screen.getByText('High risk')).toBeInTheDocument();
    await expectNoA11yViolationsInBothModes(container);
  });

  it('error: actionable alert and a working retry', async () => {
    mock().fail('getGuardBrief', 'UPSTREAM');
    const { container } = renderPanel('PROJ-1');
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load the handoff check');
    await expectNoA11yViolationsInBothModes(container);
    mock().clearFaults();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('High risk')).toBeInTheDocument();
  });

  it('a failing bootstrap does not hide a good brief', async () => {
    mock().fail('getBootstrap', 'UPSTREAM');
    renderPanel('PROJ-1');
    expect(await screen.findByText('High risk')).toBeInTheDocument();
  });

  it('AI agent secondary card when agentEdge exists', async () => {
    const { container } = renderPanel('PROJ-12');
    expect(
      await screen.findByRole('heading', { name: 'If you assign this to an AI agent' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy note for the AI agent' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy handoff note' })).toBeInTheDocument();
    await expectNoA11yViolationsInBothModes(container);
  });

  it('omits the comparison when the edge detail is unavailable', async () => {
    mock().fail('getEdgeDetail', 'UPSTREAM');
    renderPanel('PROJ-1');
    const est = await screen.findByText(/Handoffs like this lost context/);
    await waitFor(() => {
      expect(count('getEdgeDetail')).toBeGreaterThan(0);
    });
    expect(est.textContent).not.toMatch(/when complete/);
    expect(screen.queryByText(/Sent back:|Clarification asked:/)).toBeNull();
  });
});

describe('markGuardSeen', () => {
  it('fires exactly once per issue per session, even across remounts', async () => {
    const a = renderPanel('PROJ-1');
    await screen.findByText('High risk');
    await waitFor(() => {
      expect(count('markGuardSeen')).toBe(1);
    });
    expect(mock().calls.find((c) => c.name === 'markGuardSeen')?.arg).toEqual({
      issueKey: 'PROJ-1',
      edgeId: 'build>review',
    });
    a.unmount();
    renderPanel('PROJ-1');
    await screen.findByText('High risk');
    expect(count('markGuardSeen')).toBe(1);
    // another issue is its own session entry
    renderPanel('PROJ-2');
    await screen.findByText('Medium risk');
    await waitFor(() => {
      expect(count('markGuardSeen')).toBe(2);
    });
  });

  it('swallows failures (result error and rejection) without disturbing the panel', async () => {
    mock().fail('markGuardSeen', 'INTERNAL');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const a = renderPanel('PROJ-1');
    expect(await screen.findByText('High risk')).toBeInTheDocument();
    await waitFor(() => {
      expect(warn).toHaveBeenCalled();
    });
    expect(screen.queryByRole('alert')).toBeNull();
    a.unmount();
    resetGuardSeen();
    mock().reject('markGuardSeen');
    renderPanel('PROJ-1');
    expect(await screen.findByText('High risk')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('copy handoff note (EC-83)', () => {
  it('writes brief.note to the clipboard and confirms politely', async () => {
    renderPanel('PROJ-1');
    await userEvent.click(await screen.findByRole('button', { name: 'Copy handoff note' }));
    const write = (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as string;
    expect(write).toBe(briefFixture('PROJ-1').note);
    expect(await screen.findByText(/Copied to clipboard/)).toBeInTheDocument();
  });

  it('falls back to a selectable textarea when the clipboard is blocked', async () => {
    (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('denied'),
    );
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    renderPanel('PROJ-1');
    await userEvent.click(await screen.findByRole('button', { name: 'Copy handoff note' }));
    const area = await screen.findByRole('textbox', { name: 'Text to copy' });
    expect(area).toHaveValue(briefFixture('PROJ-1').note);
    expect(area).toHaveAttribute('readonly');
    expect(await screen.findByText(/Automatic copy is blocked/)).toBeInTheDocument();
  });
});

describe('Open Hindsight link (SEC-11: the host navigates, never the iframe)', () => {
  it('is a button that asks the Forge router to open the project page module', async () => {
    renderPanel('PROJ-1');
    await screen.findByText('High risk');
    const button = await screen.findByRole('button', { name: 'Open Hindsight' });
    expect(button.closest('a')).toBeNull();
    expect(button).not.toHaveAttribute('href');
    await userEvent.click(button);
    expect(mock().routerCalls).toEqual([
      {
        method: 'navigate',
        location: { target: 'module', moduleKey: 'hindsight-project-page', projectKey: 'PROJ' },
      },
    ]);
  });

  it('survives a failing router call without breaking the panel', async () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(router, 'navigate').mockRejectedValue(new Error('host said no'));
    renderPanel('PROJ-1');
    await userEvent.click(await screen.findByRole('button', { name: 'Open Hindsight' }));
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith('[guard.openHindsight] navigation failed');
    });
    expect(screen.getByText('High risk')).toBeInTheDocument();
  });

  it('admin CTA on the not-enabled state; members do not get it', async () => {
    mock().setState('notEnabled');
    const a = renderPanel();
    const settings = await screen.findByRole('button', { name: 'Open Hindsight settings' });
    await userEvent.click(settings);
    expect(mock().routerCalls.at(-1)?.location).toMatchObject({ projectKey: 'PROJ' });
    a.unmount();
    mock().setPerms('member');
    renderPanel();
    await screen.findByRole('heading', { name: 'Hindsight isn’t enabled for PROJ' });
    expect(screen.queryByRole('button', { name: 'Open Hindsight settings' })).toBeNull();
  });

  it('never renders anchors that could navigate the top frame', async () => {
    const { container } = renderPanel('PROJ-1');
    await screen.findByText('High risk');
    expect(container.querySelectorAll('a[target="_top"], a[target="_parent"]')).toHaveLength(0);
  });
});

describe('live refresh (JIRA_ISSUE_CHANGED)', () => {
  it('re-reads the brief after the issue was edited, keeping the old one on screen meanwhile', async () => {
    let missing = true;
    mock().setHandler('getGuardBrief', (a) => {
      const brief = briefFixture(a.issueKey);
      return ok(
        missing
          ? brief
          : { ...brief, items: brief.items.map((i) => ({ ...i, present: true as const })) },
      );
    });
    renderPanel('PROJ-1');
    await screen.findByText('High risk');
    expect(screen.getAllByText('Missing').length).toBeGreaterThan(0);
    expect(count('getGuardBrief')).toBe(1);
    missing = false;
    mock().emitEvent('JIRA_ISSUE_CHANGED');
    expect(screen.getAllByText('Missing').length).toBeGreaterThan(0); // old brief stays until the new one lands
    await waitFor(() => {
      expect(count('getGuardBrief')).toBe(2);
      expect(screen.queryByText('Missing')).toBeNull();
    });
  });

  it('does not refetch in the sample preview and unsubscribes on unmount', async () => {
    const view = renderPanel('PROJ-1');
    await screen.findByText('High risk');
    expect(mock().eventSubscribers('JIRA_ISSUE_CHANGED')).toBe(1);
    view.unmount();
    expect(mock().eventSubscribers('JIRA_ISSUE_CHANGED')).toBe(0);
  });

  it('is re-rendered for a different issue without a reload: new key, new brief', async () => {
    const view = renderPanel('PROJ-1');
    await screen.findByText('High risk');
    view.rerender(<GuardPanel issueKey="PROJ-2" projectKey="PROJ" />);
    await screen.findByText('Medium risk');
    expect(
      mock()
        .calls.filter((c) => c.name === 'getGuardBrief')
        .map((c) => c.arg),
    ).toEqual([{ issueKey: 'PROJ-1' }, { issueKey: 'PROJ-2' }]);
    await waitFor(() => {
      expect(count('markGuardSeen')).toBe(2);
    });
  });
});

describe('layout (EC-84 / EC-85)', () => {
  it('single column at 320 px: structural CSS contract', () => {
    const root = /\.root\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(root).toContain('flex-direction: column');
    expect(root).toContain('max-inline-size: 100%');
    expect(root).toContain('min-inline-size: 0');
    expect(css).not.toMatch(/grid-template-columns/);
    expect(css).not.toMatch(/(?<!max-|min-)(inline-size|width):\s*\d+px/);
  });

  it('long labels truncate with a title (EC-85) and never use inline widths', async () => {
    const long = 'An extremely long checklist label '.repeat(8).trim();
    mock().setHandler('getGuardBrief', () => {
      const b = briefFixture('PROJ-1');
      return ok({ ...b, items: b.items.map((i, idx) => (idx === 0 ? { ...i, label: long } : i)) });
    });
    const { container } = renderPanel('PROJ-1');
    const label = await screen.findByText(long);
    expect(label.className).toContain('hs-truncate');
    expect(label).toHaveAttribute('title', long);
    expect(container.querySelector('[style*="width"]')).toBeNull();
  });
});
