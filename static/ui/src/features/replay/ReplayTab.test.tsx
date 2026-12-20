import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ok } from '@shared/result';
import { DAY_MS } from '@shared/vocab';
import { expectNoA11yViolationsInBothModes } from '../../../tests/a11y';
import { ensureHindsightMock } from '../../../tests/mocks/bridge';
import { setMediaMatch } from '../../../tests/mocks/browser';
import { replayFixture } from '../../../tests/mocks/fixtures';
import { renderInProject } from '../trends/testSupport';
import ReplayTab from './ReplayTab';

const mock = () => ensureHindsightMock();
const REDUCED = '(prefers-reduced-motion: reduce)';

// ── manual animation clock ──
let queue = new Map<number, FrameRequestCallback>();
let nextId = 1;
let clock = 0;
beforeEach(() => {
  queue = new Map();
  nextId = 1;
  clock = 1000;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    queue.delete(id);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});
function frame(ms: number): void {
  clock += ms;
  const cbs = [...queue.values()];
  queue.clear();
  act(() => {
    for (const cb of cbs) cb(clock);
  });
}

const show = () => renderInProject(<ReplayTab projectKey="PROJ" mode="live" />);
const slider = () => screen.getByRole('slider', { name: 'Time scrubber' });
const val = () => Number((slider() as HTMLInputElement).value);
const counter = () => screen.getByText(/handoffs so far/).textContent;
const shownCount = () => Number(/^(\d[\d,]*) of/.exec(counter())?.[1]?.replace(/,/g, ''));

describe('Replay (animated)', () => {
  it('renders labelled controls, a legend with patterns, and autoplays with a Pause control', async () => {
    const { container } = show();
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeInTheDocument();
    expect(slider()).toHaveAttribute('type', 'range');
    expect(screen.getByRole('group', { name: 'Speed' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Speed 1×' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Speed 16×' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByLabelText('Time range')).toHaveValue('30');
    expect(screen.getByRole('list', { name: 'Loss score legend' }).children).toHaveLength(5);
    expect(screen.getByText('Score 0–9')).toBeInTheDocument();
    expect(screen.getByText('Score 50+')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Handoffs moving between stages' })).toBeInTheDocument();
    expect(counter()).toMatch(/^0 of 400 handoffs so far$/);
    await expectNoA11yViolationsInBothModes(container);
  });

  it('time advances with frames, speed multiplies it, pause stops the loop', async () => {
    show();
    await screen.findByRole('button', { name: 'Pause' });
    frame(0);
    frame(1000); // 1x: 30 days in 60 s -> 12 h
    const t1 = val();
    const from = Number(slider().getAttribute('min'));
    expect(t1 - from).toBeCloseTo(DAY_MS / 2, -3);
    await userEvent.click(screen.getByRole('button', { name: 'Speed 4×' }));
    expect(screen.getByRole('button', { name: 'Speed 4×' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    frame(0);
    frame(1000);
    const t2 = val();
    expect(t2 - t1).toBeCloseTo(2 * DAY_MS, -3);
    expect(shownCount()).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
    expect(queue.size).toBe(0);
    frame(5000);
    expect(val()).toBe(t2);
  });

  it('runs to the end, stops, and offers a restart', async () => {
    show();
    await screen.findByRole('button', { name: 'Pause' });
    await userEvent.click(screen.getByRole('button', { name: 'Speed 16×' }));
    frame(0);
    frame(10_000);
    expect(
      await screen.findByRole('button', { name: 'Replay from the start' }),
    ).toBeInTheDocument();
    expect(shownCount()).toBe(400);
    expect(val()).toBe(Number(slider().getAttribute('max')));
    await userEvent.click(screen.getByRole('button', { name: 'Replay from the start' }));
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    expect(val()).toBe(Number(slider().getAttribute('min')));
  });

  it('scrubber is keyboard operable: arrows = 1 h, Page = 1 day, Home/End; seeking pauses', async () => {
    show();
    await screen.findByRole('button', { name: 'Pause' });
    const el = slider();
    const min = Number(el.getAttribute('min'));
    const max = Number(el.getAttribute('max'));
    el.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(val()).toBe(min + 3_600_000);
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
    await userEvent.keyboard('{PageUp}');
    expect(val()).toBe(min + 3_600_000 + DAY_MS);
    await userEvent.keyboard('{ArrowLeft}{ArrowDown}{ArrowUp}'); // -1 h, -1 h, +1 h
    expect(val()).toBe(min + DAY_MS);
    await userEvent.keyboard('{PageDown}{Home}');
    expect(val()).toBe(min);
    await userEvent.keyboard('{ArrowLeft}');
    expect(val()).toBe(min);
    await userEvent.keyboard('{End}');
    expect(val()).toBe(max);
    expect(shownCount()).toBe(400);
    await userEvent.keyboard('{a}');
    expect(slider().getAttribute('aria-valuetext')).toMatch(/2026/);
  });

  it('keyboard: play/pause and speed buttons work with Enter and Space', async () => {
    show();
    const pause = await screen.findByRole('button', { name: 'Pause' });
    pause.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
    await userEvent.keyboard(' ');
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    screen.getByRole('button', { name: 'Speed 4×' }).focus();
    await userEvent.keyboard(' ');
    expect(screen.getByRole('button', { name: 'Speed 4×' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('native range input changes (pointer) seek too', async () => {
    show();
    await screen.findByRole('button', { name: 'Pause' });
    const el = slider() as HTMLInputElement;
    const target = Number(el.min) + 5 * DAY_MS;
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.change(el, { target: { value: String(target) } });
    expect(val()).toBe(target);
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
  });

  it('range selector reloads with 7 / 90 days', async () => {
    show();
    await screen.findByRole('button', { name: 'Pause' });
    await userEvent.selectOptions(screen.getByLabelText('Time range'), 'Last 90 days');
    await waitFor(() => {
      expect(
        mock().calls.some((c) => c.name === 'getReplay' && (c.arg as { days: number }).days === 90),
      ).toBe(true);
    });
    await screen.findByRole('button', { name: 'Pause' });
    await userEvent.selectOptions(screen.getByLabelText('Time range'), 'Last 7 days');
    await waitFor(() => {
      expect(
        mock().calls.some((c) => c.name === 'getReplay' && (c.arg as { days: number }).days === 7),
      ).toBe(true);
    });
  });

  it('dots are encoded by size and ring, not colour alone', async () => {
    const from = replayFixture({ mode: 'live' }).from;
    mock().setHandler('getReplay', () =>
      ok({
        ...replayFixture({ mode: 'live' }),
        events: [
          { at: from + DAY_MS, edgeId: 'define>build', score: 80 },
          { at: from + DAY_MS, edgeId: 'build>review', score: 5 },
        ],
        total: 2,
      }),
    );
    const { container } = show();
    await screen.findByRole('button', { name: 'Pause' });
    slider().focus();
    await userEvent.keyboard('{PageUp}');
    const dots = [...container.querySelectorAll('svg[role="img"] circle')];
    expect(dots).toHaveLength(2);
    const radii = dots.map((d) => Number(d.getAttribute('r')));
    expect(new Set(radii).size).toBe(2);
    const big = dots[radii.indexOf(Math.max(...radii))];
    expect(big?.getAttribute('class')).toMatch(/ring/);
    expect(dots[radii.indexOf(Math.min(...radii))]?.getAttribute('class')).not.toMatch(/ring/);
  });

  it('daily summary table is available as a text alternative', async () => {
    show();
    await screen.findByRole('button', { name: 'Pause' });
    await userEvent.click(screen.getByText('Show daily summary table'));
    const table = screen.getByRole('table', { name: 'Handoffs per day' });
    expect(within(table).getAllByRole('row')).toHaveLength(31);
    const total = within(table)
      .getAllByRole('row')
      .slice(1)
      .reduce(
        (s, r) => s + Number(within(r).getAllByRole('cell')[0]?.textContent.replace(/,/g, '')),
        0,
      );
    expect(total).toBe(400);
  });

  it('truncated replays say so; more than 2,000 events are never drawn', async () => {
    const base = replayFixture({ mode: 'live' });
    mock().setHandler('getReplay', () =>
      ok({ ...base, events: base.events, total: 5200, truncated: true }),
    );
    const a = show();
    expect(await screen.findByText('Showing a sample of the handoffs')).toBeInTheDocument();
    expect(screen.getByText(/5,200 handoffs; the replay draws 400/)).toBeInTheDocument();
    a.unmount();
    const many = Array.from({ length: 2600 }, (_, i) => ({
      at: base.from + i * 1000,
      edgeId: 'define>build' as const,
      score: i % 100,
    }));
    mock().setHandler('getReplay', () =>
      ok({ ...base, events: many, total: 2600, truncated: false }),
    );
    show();
    expect(await screen.findByText('Showing a sample of the handoffs')).toBeInTheDocument();
    expect(screen.getByText(/draws 2,000 of them/)).toBeInTheDocument();
    slider().focus();
    await userEvent.keyboard('{End}');
    expect(shownCount()).toBe(2000);
  });

  it('empty, loading and error states', async () => {
    mock().setState('empty');
    const a = show();
    expect(await screen.findByText('No handoffs in this period')).toBeInTheDocument();
    a.unmount();
    mock().reset();
    mock().setState('loading');
    const b = show();
    expect(screen.getByRole('status')).toHaveTextContent('Loading replay…');
    await expectNoA11yViolationsInBothModes(b.container);
    b.unmount();
    mock().reset();
    mock().fail('getReplay', 'UPSTREAM');
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load the replay');
    mock().clearFaults();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });
});

describe('Replay with prefers-reduced-motion (EC-81)', () => {
  it('no autoplay, no animation loop, no play/speed/scrubber: step mode with a day table', async () => {
    setMediaMatch(REDUCED, true);
    const { container } = show();
    expect(
      await screen.findByRole('heading', { name: 'Step through the days' }),
    ).toBeInTheDocument();
    expect(queue.size).toBe(0);
    expect(screen.queryByRole('button', { name: /Play|Pause/ })).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Speed' })).toBeNull();
    expect(screen.getByText(/reduced motion/)).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Handoffs per day' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous day' })).toBeDisabled();
    expect(screen.getByText(/^Day 1 of 30:/)).toBeInTheDocument();
    await expectNoA11yViolationsInBothModes(container);
  });

  it('prev/next day buttons step through the days with a spoken summary; dots are static', async () => {
    setMediaMatch(REDUCED, true);
    const { container } = show();
    const next = await screen.findByRole('button', { name: 'Next day' });
    const dotsOnDay = () => container.querySelectorAll('svg[role="img"] circle').length;
    const day1 = Number(
      /^(\d+) handoffs on this day/.exec(screen.getByText(/handoffs on this day/).textContent)?.[1],
    );
    expect(dotsOnDay()).toBe(day1);
    next.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getAllByText(/^Day 2 of 30:/).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Previous day' })).toBeEnabled();
    expect(screen.getAllByRole('status').some((s) => s.textContent.includes('Day 2 of 30'))).toBe(
      true,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Previous day' }));
    expect(screen.getAllByText(/^Day 1 of 30:/).length).toBeGreaterThan(0);
    for (let i = 0; i < 40; i++) {
      if ((next as HTMLButtonElement).disabled) break;
      await userEvent.click(next);
    }
    expect(screen.getAllByText(/^Day 30 of 30:/).length).toBeGreaterThan(0);
    expect(next).toBeDisabled();
    expect(queue.size).toBe(0);
    expect(counterTotal()).toBe(400);
  });

  it('switching to reduced motion while playing stops the animation immediately', async () => {
    show();
    await screen.findByRole('button', { name: 'Pause' });
    expect(queue.size).toBeGreaterThan(0);
    act(() => {
      setMediaMatch(REDUCED, true);
    });
    expect(
      await screen.findByRole('heading', { name: 'Step through the days' }),
    ).toBeInTheDocument();
    expect(queue.size).toBe(0);
  });
});

function counterTotal(): number {
  return Number(/^(\d+) of/.exec(screen.getByText(/handoffs so far/).textContent)?.[1]);
}
