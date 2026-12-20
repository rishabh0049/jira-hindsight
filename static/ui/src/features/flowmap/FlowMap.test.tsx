import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { expectNoA11yViolationsInBothModes } from '../../../tests/a11y';
import { setMediaMatch } from '../../../tests/mocks/browser';
import { overviewFixture } from '../../../tests/mocks/fixtures';
import { COMPACT_QUERY, FlowMap } from './FlowMap';

const data = overviewFixture();

function setup(onOpenEdge = vi.fn()) {
  const view = render(<FlowMap stages={data.stages} edges={data.edges} onOpenEdge={onOpenEdge} />);
  return { ...view, onOpenEdge };
}

const edgeButtons = (): HTMLElement[] =>
  screen.getAllByRole('button', { name: /Press Enter for details/ });

describe('FlowMap', () => {
  it('draws a ribbon per visible edge with a numeric "rate · n" label and a loss-ramp stroke pattern', () => {
    const { container } = setup();
    expect(edgeButtons()).toHaveLength(5);
    const defineBuild = container.querySelector('[data-edge="define>build"]');
    expect(defineBuild?.textContent).toBe('52% · n=112');
    const strokes = [...container.querySelectorAll('[data-edge] path')]
      .map((p) => p.getAttribute('stroke'))
      .filter((s): s is string => s !== null);
    expect(strokes.length).toBe(5);
    for (const s of strokes) expect(s).toMatch(/^url\(#hs-loss-pattern-[1-5]\)$/);
    // colour is not the only channel: the patterns exist and differ per step
    for (const step of [1, 2, 3, 4, 5]) {
      expect(container.querySelector(`pattern#hs-loss-pattern-${step}`)).not.toBeNull();
    }
    expect(strokes).toContain('url(#hs-loss-pattern-5)');
    expect(strokes).toContain('url(#hs-loss-pattern-2)');
    expect(screen.getByText('→ agent')).toBeInTheDocument();
  });

  it('gives every edge an accessible name with rate, n, volume and rank', () => {
    setup();
    const first = screen.getByRole('button', { name: /Define → Build: 52% ±9 pts \(n=112\)/ });
    expect(first).toHaveAccessibleName(/about 8\.6 per week\. Rank 1\. Press Enter/);
    // WCAG 2.5.3 (label in name): the accessible name leads with the visible label text
    expect(first).toHaveAccessibleName(/^52%/);
  });

  it('arrow keys move focus between edges (roving tabindex); Home/End jump; Enter and Space open details', async () => {
    const user = userEvent.setup();
    const { onOpenEdge } = setup();
    const buttons = edgeButtons();
    expect(buttons.filter((b) => b.getAttribute('tabindex') === '0')).toHaveLength(1);
    await user.tab();
    // the Switch is first in the tab order; tab again to land on the map
    await user.tab();
    expect(buttons[0]).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(buttons[1]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(buttons[2]).toHaveFocus();
    await user.keyboard('{ArrowLeft}{ArrowUp}');
    expect(buttons[0]).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('button', { name: /low-volume handoff/ })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(buttons[0]).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onOpenEdge).toHaveBeenLastCalledWith('define>build');
    await user.keyboard('{ArrowRight}{ }');
    expect(onOpenEdge).toHaveBeenLastCalledWith('build>review');
    await user.click(buttons[2]!);
    expect(onOpenEdge).toHaveBeenLastCalledWith('review>verify');
  });

  it('shows a tooltip card on focus and hides it with Escape', async () => {
    const user = userEvent.setup();
    setup();
    await user.tab();
    await user.tab();
    expect(screen.getByText('58 of 112 lost context')).toBeInTheDocument();
    expect(screen.getByText('Hotspot rank 1')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByText('58 of 112 lost context')).toBeNull();
    // hover also shows it
    await user.hover(edgeButtons()[1]!);
    expect(await screen.findByText('33 of 104 lost context')).toBeInTheDocument();
  });

  it('collapses low-volume edges into an "Other" group that lists them on demand', async () => {
    const user = userEvent.setup();
    const { onOpenEdge } = setup();
    const other = screen.getByRole('button', { name: /1 low-volume handoff, hidden from the map/ });
    expect(other).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Other: 1 low-volume handoff')).toBeInTheDocument();
    other.focus();
    await user.keyboard('{Enter}');
    expect(other).toHaveAttribute('aria-expanded', 'true');
    const item = await screen.findByRole('button', { name: /Define → Review: 50% \(n=6\)/ });
    await user.click(item);
    expect(onOpenEdge).toHaveBeenCalledWith('define>review');
    await user.click(other);
    expect(other).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps BOTH the map and a real sortable table in the DOM; the table is the described alternative', async () => {
    const user = userEvent.setup();
    const { container } = setup();
    const svg = container.querySelector('svg[role="group"]');
    const describedBy = svg?.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)).toHaveTextContent(/same data is in the table/);
    const table = screen.getByRole('table', { name: /same data as the flow map/ });
    expect(within(table).getAllByRole('row')).toHaveLength(1 + data.edges.length);
    // default sort: rank ascending, unranked (low volume) last
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[0]!).getByRole('button')).toHaveTextContent('Define → Build');
    expect(within(rows.at(-1)!).getByText('Low volume')).toBeInTheDocument();
    // sortable headers
    await user.click(within(table).getByRole('button', { name: 'Sort by n' }));
    expect(within(table).getByRole('columnheader', { name: /n$/ })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
    // toggle: map is hidden from view, table stays
    const toggle = screen.getByRole('switch', { name: 'View as table' });
    await user.click(toggle);
    expect(container.querySelector('svg')?.closest('[hidden]')).not.toBeNull();
    expect(screen.getByRole('table')).toBeInTheDocument();
    await user.click(toggle);
    expect(container.querySelector('svg')?.closest('[hidden]')).toBeNull();
  });

  it('on a tiny viewport (EC-84) the table is the only visible view and the toggle disappears', () => {
    setMediaMatch(COMPACT_QUERY, true);
    const { container } = setup();
    expect(screen.queryByRole('switch', { name: 'View as table' })).toBeNull();
    expect(container.querySelector('svg')?.closest('[hidden]')).not.toBeNull();
    expect(screen.getByRole('table')).toBeInTheDocument();
  });

  it('never prints a rate without n', () => {
    const { container } = setup();
    const percentTexts = [...container.querySelectorAll('svg text')]
      .map((t) => t.textContent)
      .filter((text) => text.includes('%') && !/^(under|\d+–\d+%|\d+% or more)/.test(text));
    expect(percentTexts.length).toBeGreaterThan(0);
    for (const text of percentTexts) expect(text).toMatch(/n=\d+/);
    for (const cell of screen.getAllByRole('cell').filter((c) => c.textContent.includes('%'))) {
      expect(cell.textContent).toMatch(/n=\d+/);
    }
  });

  it('has no axe violations in light and dark', async () => {
    const { container } = setup();
    await expectNoA11yViolationsInBothModes(container);
  });

  it('renders an empty list of edges without crashing', () => {
    render(<FlowMap stages={data.stages} edges={[]} onOpenEdge={vi.fn()} />);
    expect(screen.getByText('No handoffs to show.')).toBeInTheDocument();
  });
});
