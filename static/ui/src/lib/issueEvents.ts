/**
 * Best-effort live refresh for the issue panel. Jira emits `JIRA_ISSUE_CHANGED` on the Forge bridge event bus
 * whenever the issue view updates (a field is edited, the status changes, another issue is opened in the same
 * view). Without it the checklist would keep saying "Missing" after the user has just added the missing field.
 *
 * The event is Early Access and its payload is not documented, so nothing is read from it: it is only a signal to
 * re-read. Subscription failures (event bus unavailable, platform change) are logged and ignored: the panel still
 * works, it just refreshes on reload.
 */
import { useEffect, useRef } from 'react';
import { events } from '@forge/bridge';
import { log } from './log';

export const ISSUE_CHANGED_EVENT = 'JIRA_ISSUE_CHANGED';
export const ISSUE_CHANGED_DEBOUNCE_MS = 750;

/**
 * Calls `onChange` (debounced, latest callback) after Jira reports a change to the displayed issue. The argument is
 * the time (ms epoch) of the most recent event, so a caller whose data was read after it can skip the refresh.
 */
export function useIssueChanged(
  onChange: (changedAt: number) => void,
  enabled = true,
  debounceMs = ISSUE_CHANGED_DEBOUNCE_MS,
): void {
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });

  useEffect(() => {
    if (!enabled) return;
    const live = { alive: true };
    let timer: ReturnType<typeof setTimeout> | null = null;
    let changedAt = 0;
    const held: { subscription: { unsubscribe: () => void } | null } = { subscription: null };
    void (async () => {
      try {
        const sub = await events.on(ISSUE_CHANGED_EVENT, () => {
          changedAt = Date.now();
          if (timer !== null) clearTimeout(timer);
          timer = setTimeout(() => {
            timer = null;
            if (live.alive) latest.current(changedAt);
          }, debounceMs);
        });
        if (live.alive) held.subscription = sub;
        else sub.unsubscribe();
      } catch {
        log.warn('[issueEvents.useIssueChanged] subscription unavailable');
      }
    })();
    return () => {
      live.alive = false;
      if (timer !== null) clearTimeout(timer);
      held.subscription?.unsubscribe();
    };
  }, [enabled, debounceMs]);
}
