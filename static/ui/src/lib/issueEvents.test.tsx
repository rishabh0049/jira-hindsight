import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { events } from '@forge/bridge';
import { ensureHindsightMock } from '../../tests/mocks/bridge';
import { ISSUE_CHANGED_DEBOUNCE_MS, ISSUE_CHANGED_EVENT, useIssueChanged } from './issueEvents';

const mock = () => ensureHindsightMock();

function Probe({ onChange, enabled = true }: { onChange: () => void; enabled?: boolean }) {
  useIssueChanged(onChange, enabled);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useIssueChanged', () => {
  it('debounces bursts of JIRA_ISSUE_CHANGED into one call and always uses the latest callback', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const view = render(<Probe onChange={first} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mock().eventSubscribers(ISSUE_CHANGED_EVENT)).toBe(1);
    view.rerender(<Probe onChange={second} />);
    act(() => {
      mock().emitEvent(ISSUE_CHANGED_EVENT, { whatever: 'the payload is never read' });
      mock().emitEvent(ISSUE_CHANGED_EVENT);
      mock().emitEvent(ISSUE_CHANGED_EVENT);
    });
    expect(second).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ISSUE_CHANGED_DEBOUNCE_MS + 1);
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes on unmount and drops a pending refresh', async () => {
    const cb = vi.fn();
    const view = render(<Probe onChange={cb} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => {
      mock().emitEvent(ISSUE_CHANGED_EVENT);
    });
    view.unmount();
    expect(mock().eventSubscribers(ISSUE_CHANGED_EVENT)).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ISSUE_CHANGED_DEBOUNCE_MS * 2);
    });
    expect(cb).not.toHaveBeenCalled();
  });

  it('does not subscribe while disabled, and subscribes once enabled', async () => {
    const view = render(<Probe onChange={vi.fn()} enabled={false} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mock().eventSubscribers(ISSUE_CHANGED_EVENT)).toBe(0);
    view.rerender(<Probe onChange={vi.fn()} enabled />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mock().eventSubscribers(ISSUE_CHANGED_EVENT)).toBe(1);
  });

  it('tolerates an event bus that rejects the subscription (logs, never throws)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(events, 'on').mockRejectedValue(new Error('no event bus'));
    render(<Probe onChange={vi.fn()} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(warn).toHaveBeenCalledWith('[issueEvents.useIssueChanged] subscription unavailable');
  });

  it('unsubscribes immediately when unmounted before the subscription resolved', async () => {
    let resolve: (s: { unsubscribe: () => void }) => void = () => undefined;
    const unsubscribe = vi.fn();
    vi.spyOn(events, 'on').mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const view = render(<Probe onChange={vi.fn()} />);
    view.unmount();
    await act(async () => {
      resolve({ unsubscribe });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
