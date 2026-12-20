/* eslint-disable @typescript-eslint/no-deprecated, @typescript-eslint/unbound-method -- exercising the legacy execCommand path */
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { expectNoA11yViolationsInBothModes } from '../../tests/a11y';
import {
  Button,
  CopyButton,
  DataTable,
  Dialog,
  Drawer,
  NumberField,
  Select,
  Switch,
  Tabs,
  Tooltip,
  sortRows,
  useLiveMessage,
  validateNumber,
} from '.';
import type { Column, TabItem } from '.';

function TabsHarness({ activation }: { activation?: 'automatic' | 'manual' }) {
  const [v, setV] = useState('a');
  const tabs: TabItem[] = [
    { id: 'a', label: 'Alpha', content: <p>alpha body</p> },
    { id: 'b', label: 'Beta', content: <p>beta body</p> },
    { id: 'x', label: 'Skip', content: null, disabled: true },
    { id: 'c', label: 'Gamma', content: <p>gamma body</p> },
  ];
  return (
    <Tabs
      label="Sections"
      tabs={tabs}
      value={v}
      onChange={setV}
      {...(activation ? { activation } : {})}
    />
  );
}

describe('Tabs', () => {
  it('wires roles, aria-controls and roving tabindex', async () => {
    const { container } = render(<TabsHarness />);
    const tabs = screen.getAllByRole('tab');
    expect(screen.getByRole('tablist')).toHaveAccessibleName('Sections');
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
    for (const t of tabs)
      expect(document.getElementById(t.getAttribute('aria-controls') ?? '')).not.toBeNull();
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName('Alpha');
    expect(screen.getByText('alpha body')).toBeInTheDocument();
    expect(screen.queryByText('beta body')).toBeNull();
    await expectNoA11yViolationsInBothModes(container);
  });
  it('arrows, Home, End wrap and skip disabled tabs (automatic activation)', async () => {
    render(<TabsHarness />);
    await userEvent.tab();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Beta' })).toHaveFocus();
    expect(screen.getByText('beta body')).toBeInTheDocument();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Gamma' })).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Alpha' })).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Gamma' })).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: 'Alpha' })).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Gamma' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('tab', { name: 'Gamma' })).toHaveFocus();
  });
  it('manual activation moves focus only; click selects', async () => {
    render(<TabsHarness activation="manual" />);
    await userEvent.tab();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Beta' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: 'Alpha' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('tab', { name: 'Beta' })).toHaveAttribute('aria-selected', 'true');
  });
  it('falls back to the first enabled tab for an unknown value', () => {
    render(
      <Tabs
        label="t"
        tabs={[{ id: 'a', label: 'A', content: 'AA' }]}
        value="zzz"
        onChange={() => undefined}
      />,
    );
    expect(screen.getByRole('tab', { name: 'A' })).toHaveAttribute('aria-selected', 'true');
  });
});

function DialogHarness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        Open
      </button>
      <Dialog
        open={open}
        onClose={() => {
          onClose?.();
          setOpen(false);
        }}
        title="Edge details"
        description="About this edge"
        footer={<Button>Footer</Button>}
      >
        <button type="button">First</button>
        <button type="button">Second</button>
      </Dialog>
    </div>
  );
}

describe('Dialog / Drawer', () => {
  it('is a modal dialog named by its title, focuses first control, inerts the page, locks scroll', async () => {
    const { container } = render(<DialogHarness />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dlg = screen.getByRole('dialog', { name: 'Edge details' });
    expect(dlg).toHaveAttribute('aria-modal', 'true');
    expect(dlg).toHaveAccessibleDescription('About this edge');
    expect(screen.getByRole('button', { name: 'First' })).toHaveFocus();
    expect(container).toHaveAttribute('inert');
    expect(document.documentElement).toHaveClass('hs-scroll-lock');
    await expectNoA11yViolationsInBothModes(dlg);
  });
  it('traps Tab in both directions', async () => {
    render(<DialogHarness />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const first = screen.getByRole('button', { name: 'First' });
    const close = screen.getByRole('button', { name: 'Close dialog' });
    const footer = screen.getByRole('button', { name: 'Footer' });
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Second' })).toHaveFocus();
    await userEvent.tab();
    expect(footer).toHaveFocus();
    await userEvent.tab();
    expect(close).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(footer).toHaveFocus();
    close.focus();
    await userEvent.tab({ shift: true });
    expect(footer).toHaveFocus();
    first.focus();
    await userEvent.tab({ shift: true });
    expect(close).toHaveFocus();
  });
  it('Esc closes and focus returns to the opener; page un-inerted', async () => {
    const onClose = vi.fn();
    const { container } = render(<DialogHarness onClose={onClose} />);
    const opener = screen.getByRole('button', { name: 'Open' });
    await userEvent.click(opener);
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
    expect(container).not.toHaveAttribute('inert');
    expect(document.documentElement).not.toHaveClass('hs-scroll-lock');
  });
  it('close button and backdrop click close; clicks inside do not', async () => {
    const onClose = vi.fn();
    render(<DialogHarness onClose={onClose} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await userEvent.click(screen.getByRole('button', { name: 'First' }));
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const backdrop = screen.getByRole('dialog').parentElement;
    if (!backdrop) throw new Error('no backdrop');
    await userEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
  it('alertdialog ignores backdrop clicks; initialFocusRef is honoured; empty dialog focuses the panel', async () => {
    const onClose = vi.fn();
    function H() {
      const ref = useRef<HTMLButtonElement>(null);
      return (
        <Dialog
          open
          onClose={onClose}
          title="Purge"
          role="alertdialog"
          initialFocusRef={ref}
          size="sm"
          closeLabel="Dismiss purge"
        >
          <button type="button">Keep</button>
          <button type="button" ref={ref}>
            Delete
          </button>
        </Dialog>
      );
    }
    render(<H />);
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveFocus();
    await userEvent.click(screen.getByRole('alertdialog').parentElement!);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Dismiss purge' })).toBeInTheDocument();
  });
  it('only the top-most of stacked dialogs handles Esc', async () => {
    const outer = vi.fn();
    const inner = vi.fn();
    render(
      <>
        <Drawer open onClose={outer} title="Outer">
          <button type="button">o</button>
        </Drawer>
        <Dialog open onClose={inner} title="Inner">
          <button type="button">i</button>
        </Dialog>
      </>,
    );
    await userEvent.keyboard('{Escape}');
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });
  it('Tooltip Esc dismisses the tooltip without closing the dialog', async () => {
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} title="T">
        <Tooltip content="Helpful">
          <button type="button">Hover me</button>
        </Tooltip>
      </Dialog>,
    );
    screen.getByRole('button', { name: 'Hover me' }).focus();
    expect(screen.getByRole('tooltip')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('tooltip', { hidden: true })).not.toBeVisible();
  });
});

describe('Tooltip', () => {
  it('shows on focus and hover, is described-by, hides on blur/leave and Esc', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { container } = render(
      <Tooltip content="Explains the thing">
        <button type="button">Info</button>
      </Tooltip>,
    );
    const btn = screen.getByRole('button', { name: 'Info' });
    expect(btn).toHaveAccessibleDescription('Explains the thing');
    expect(screen.getByRole('tooltip', { hidden: true })).not.toBeVisible();
    await userEvent.tab();
    expect(screen.getByRole('tooltip')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('tooltip', { hidden: true })).not.toBeVisible();
    await userEvent.tab();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    await userEvent.hover(btn);
    expect(screen.getByRole('tooltip')).toBeVisible();
    await userEvent.unhover(btn);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(screen.getByRole('tooltip', { hidden: true })).not.toBeVisible();
    await expectNoA11yViolationsInBothModes(container);
    vi.useRealTimers();
  });
  it('flips below when there is no room above, and dismisses on scroll', async () => {
    render(
      <Tooltip content="x" placement="top">
        <button type="button">B</button>
      </Tooltip>,
    );
    const btn = screen.getByRole('button');
    vi.spyOn(btn.parentElement!, 'getBoundingClientRect').mockReturnValue({
      top: 2,
      bottom: 20,
      left: 0,
      right: 40,
      width: 40,
      height: 18,
      x: 0,
      y: 2,
      toJSON: () => ({}),
    });
    act(() => {
      btn.focus();
    });
    const tip = screen.getByRole('tooltip');
    expect(tip.style.getPropertyValue('--tt-top')).toMatch(/px$/);
    expect(tip.style.getPropertyValue('--tt-left')).toBe('20px');
    act(() => {
      window.dispatchEvent(new Event('scroll'));
    });
    expect(screen.getByRole('tooltip', { hidden: true })).not.toBeVisible();
  });
});

interface Row {
  name: string;
  n: number | null;
}
const ROWS: Row[] = [
  { name: 'beta', n: 5 },
  { name: 'Alpha', n: null },
  { name: 'gamma10', n: 20 },
  { name: 'gamma2', n: 1 },
];
const COLS: Column<Row>[] = [
  { id: 'name', header: 'Name', cell: (r) => r.name, sortValue: (r) => r.name, rowHeader: true },
  {
    id: 'n',
    header: 'Count',
    cell: (r) => r.n ?? '—',
    sortValue: (r) => r.n,
    align: 'end',
    width: '6rem',
  },
  { id: 'static', header: 'Static', cell: () => 'x' },
];
const names = (): string[] => screen.getAllByRole('rowheader').map((c) => c.textContent);

describe('DataTable', () => {
  it('is a real table with caption, headers and row headers', async () => {
    const { container } = render(
      <DataTable caption="Edges" columns={COLS} rows={ROWS} rowKey={(r) => r.name} />,
    );
    expect(screen.getByRole('table', { name: 'Edges' })).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader')).toHaveLength(3);
    expect(screen.getByRole('columnheader', { name: /Count/ })).toHaveAttribute(
      'aria-sort',
      'none',
    );
    expect(screen.getByRole('columnheader', { name: 'Static' })).not.toHaveAttribute('aria-sort');
    await expectNoA11yViolationsInBothModes(container);
  });
  it('sorts by keyboard with aria-sort on exactly one header, natural order, nulls last, and announces', async () => {
    render(
      <DataTable
        caption="Edges"
        captionVisible
        dense
        columns={COLS}
        rows={ROWS}
        rowKey={(r) => r.name}
      />,
    );
    await userEvent.tab(); // scroll region
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Sort by Name' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(names()).toEqual(['Alpha', 'beta', 'gamma2', 'gamma10']);
    expect(screen.getByRole('columnheader', { name: /Name/ })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
    expect(screen.getByRole('status')).toHaveTextContent('Sorted by Name, ascending.');
    await userEvent.keyboard(' ');
    expect(names()).toEqual(['gamma10', 'gamma2', 'beta', 'Alpha']);
    await userEvent.click(screen.getByRole('button', { name: 'Sort by Count' }));
    expect(names()).toEqual(['gamma2', 'beta', 'gamma10', 'Alpha']);
    expect(screen.getByRole('columnheader', { name: /Name/ })).toHaveAttribute('aria-sort', 'none');
    await userEvent.click(screen.getByRole('button', { name: 'Sort by Count' }));
    expect(names()).toEqual(['gamma10', 'beta', 'gamma2', 'Alpha']);
  });
  it('supports controlled sort, initial sort and empty state', async () => {
    const onSortChange = vi.fn();
    const { rerender } = render(
      <DataTable
        caption="E"
        columns={COLS}
        rows={ROWS}
        rowKey={(r) => r.name}
        sort={{ columnId: 'n', direction: 'descending' }}
        onSortChange={onSortChange}
      />,
    );
    expect(names()[0]).toBe('gamma10');
    await userEvent.click(screen.getByRole('button', { name: 'Sort by Name' }));
    expect(onSortChange).toHaveBeenCalledWith({ columnId: 'name', direction: 'ascending' });
    expect(names()[0]).toBe('gamma10'); // controlled: parent decides
    rerender(
      <DataTable
        caption="E"
        columns={COLS}
        rows={[]}
        rowKey={(r) => r.name}
        initialSort={{ columnId: 'name', direction: 'ascending' }}
        emptyMessage="Nothing"
      />,
    );
    expect(screen.getByText('Nothing')).toBeInTheDocument();
    rerender(<DataTable caption="E" columns={COLS} rows={[]} rowKey={(r) => r.name} />);
    expect(screen.getByText('No rows to show.')).toBeInTheDocument();
  });
  it('sortRows is stable and does not mutate; no sortValue keeps order', () => {
    const rows = [
      { k: 1, v: 1 },
      { k: 2, v: 1 },
      { k: 3, v: 0 },
    ];
    const col: Column<{ k: number; v: number }> = {
      id: 'v',
      header: 'v',
      cell: () => null,
      sortValue: (r) => r.v,
    };
    expect(sortRows(rows, col, 'ascending').map((r) => r.k)).toEqual([3, 1, 2]);
    expect(sortRows(rows, col, 'descending').map((r) => r.k)).toEqual([1, 2, 3]);
    expect(rows.map((r) => r.k)).toEqual([1, 2, 3]);
    expect(sortRows(rows, undefined, 'ascending')).toEqual(rows);
    const nulls = [{ v: null }, { v: null }, { v: 2 }];
    const c2: Column<{ v: number | null }> = {
      id: 'v',
      header: 'v',
      cell: () => null,
      sortValue: (r) => r.v,
    };
    expect(sortRows(nulls, c2, 'descending').map((r) => r.v)).toEqual([2, null, null]);
  });
});

describe('Select', () => {
  it('is a labelled native select; change reports the typed value', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <Select
        label="Stage"
        value="build"
        onChange={onChange}
        hint="Pick one"
        error="Bad"
        required
        options={[
          { value: 'define', label: 'Define' },
          { value: 'build', label: 'Build' },
          { value: 'x', label: 'X', disabled: true },
        ]}
      />,
    );
    const sel = screen.getByRole('combobox', { name: /Stage/ });
    expect(sel).toHaveAccessibleDescription('Pick one Bad');
    expect(sel).toBeInvalid();
    await userEvent.selectOptions(sel, 'define');
    expect(onChange).toHaveBeenCalledWith('define');
    await expectNoA11yViolationsInBothModes(container);
  });
  it('hideLabel keeps an accessible name; disabled', () => {
    render(
      <Select
        label="Hidden"
        hideLabel
        disabled
        value="a"
        onChange={() => undefined}
        options={[{ value: 'a', label: 'A' }]}
      />,
    );
    expect(screen.getByRole('combobox', { name: 'Hidden' })).toBeDisabled();
  });
});

describe('Switch', () => {
  it('toggles with Space, exposes switch role and state text', async () => {
    function H() {
      const [on, setOn] = useState(false);
      return <Switch label="Sample data" checked={on} onChange={setOn} hint="Generated" />;
    }
    const { container } = render(<H />);
    const sw = screen.getByRole('switch', { name: /Sample data/ });
    expect(sw).not.toBeChecked();
    expect(sw).toHaveAccessibleDescription('Generated');
    expect(screen.getByText('Off')).toBeInTheDocument();
    await userEvent.tab();
    await userEvent.keyboard(' ');
    expect(sw).toBeChecked();
    expect(screen.getByText('On')).toBeInTheDocument();
    await expectNoA11yViolationsInBothModes(container);
  });
  it('disabled does not toggle; showState=false hides text', async () => {
    const onChange = vi.fn();
    render(<Switch label="X" checked={false} onChange={onChange} disabled showState={false} />);
    await userEvent.click(screen.getByRole('switch'));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByText('Off')).toBeNull();
  });
});

describe('NumberField', () => {
  function H(props: {
    initial?: number | null;
    onValue?: (v: number | null) => void;
    error?: string;
  }) {
    const [v, setV] = useState<number | null>('initial' in props ? (props.initial ?? null) : 72);
    return (
      <>
        <NumberField
          label="Window"
          unit="hours"
          value={v}
          onChange={(n) => {
            setV(n);
            props.onValue?.(n);
          }}
          min={1}
          max={336}
          hint="1–336"
          required
          {...(props.error ? { error: props.error } : {})}
        />
        <button
          type="button"
          onClick={() => {
            setV(10);
          }}
        >
          reset
        </button>
      </>
    );
  }
  it('reports number|null, validates on blur only, and links the error', async () => {
    const onValue = vi.fn();
    const { container } = render(<H onValue={onValue} />);
    const input = screen.getByRole('spinbutton', { name: /Window/ });
    await userEvent.clear(input);
    expect(onValue).toHaveBeenLastCalledWith(null);
    await userEvent.type(input, '999');
    expect(onValue).toHaveBeenLastCalledWith(999);
    expect(input).not.toHaveAttribute('aria-invalid');
    await userEvent.tab();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/1–336.*between 1 and 336/);
    await userEvent.clear(input);
    await userEvent.type(input, '48');
    expect(input).not.toHaveAttribute('aria-invalid');
    await expectNoA11yViolationsInBothModes(container);
  });
  it('adopts external value changes and shows external errors first', async () => {
    render(<H error="Server says no" />);
    await userEvent.click(screen.getByRole('button', { name: 'reset' }));
    expect(screen.getByRole('spinbutton')).toHaveValue(10);
    expect(screen.getByText('Server says no')).toBeInTheDocument();
  });
  it('required empty after blur is invalid; wheel blurs', async () => {
    render(<H initial={null} />);
    const input = screen.getByRole('spinbutton');
    await userEvent.click(input);
    await userEvent.tab();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    input.focus();
    input.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    expect(input).not.toHaveFocus();
  });
  it('validateNumber covers every branch', () => {
    const o = { integer: true };
    expect(validateNumber('', o)).toBeNull();
    expect(validateNumber('x', o)).toMatch(/number/);
    expect(validateNumber('1.5', o)).toMatch(/whole/);
    expect(validateNumber('1.5', { integer: false })).toBeNull();
    expect(validateNumber('0', { ...o, min: 1, max: 5 })).toMatch(/between 1 and 5/);
    expect(validateNumber('0', { ...o, min: 1 })).toMatch(/at least 1/);
    expect(validateNumber('9', { ...o, max: 5 })).toMatch(/at most 5/);
    expect(validateNumber('3', { ...o, min: 1, max: 5 })).toBeNull();
  });
});

describe('CopyButton / useLiveMessage', () => {
  it('copies, confirms politely, and reports the result', async () => {
    const onResult = vi.fn();
    const { container } = render(
      <CopyButton text="note text" onResult={onResult}>
        Copy handoff note
      </CopyButton>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Copy handoff note' }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('note text');
    expect(screen.getByRole('status')).toHaveTextContent('Copied to clipboard.');
    expect(onResult).toHaveBeenCalledWith({ copied: true, fallbackNeeded: false });
    expect(screen.queryByRole('textbox')).toBeNull();
    await expectNoA11yViolationsInBothModes(container);
  });
  it('shows a selectable fallback when the clipboard is blocked (EC-83)', async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error('blocked'));
    document.execCommand = vi.fn().mockReturnValue(false);
    const { container } = render(<CopyButton text="the note" />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    const area = screen.getByRole('textbox', { name: 'Text to copy' });
    expect(area).toHaveValue('the note');
    expect(area).toHaveAttribute('readonly');
    await userEvent.click(area);
    expect((area as HTMLTextAreaElement).selectionEnd).toBe(8);
    expect(screen.getByRole('status')).toHaveTextContent('Automatic copy is blocked');
    await expectNoA11yViolationsInBothModes(container);
  });
  it('useLiveMessage clears itself and re-announces identical text', async () => {
    vi.useFakeTimers();
    function H() {
      const [m, a] = useLiveMessage(1000);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              a('Saved');
            }}
          >
            go
          </button>
          <output>{m}</output>
        </>
      );
    }
    render(<H />);
    const out = (): string => within(document.body).getByRole('status').textContent;
    act(() => {
      screen.getByRole('button').click();
    });
    const first = out();
    expect(first.replace('\u200B', '')).toBe('Saved');
    act(() => {
      screen.getByRole('button').click();
    });
    expect(out()).not.toBe(first);
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(out()).toBe('');
    vi.useRealTimers();
  });
});
