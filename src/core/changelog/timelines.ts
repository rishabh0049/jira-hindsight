/**
 * Feature timeline builders (plan/04 §4). Each timeline stores the CURRENT value of a feature plus the events that
 * changed it, so `reconstruct.ts` can answer "what was true at time T" by walking backwards from the present.
 * No text is kept: only lengths, a regex flag, counts and set/unset booleans.
 */
import type {
  CountEvent,
  CountTimeline,
  LenEvent,
  LenTimeline,
  PresenceEvent,
  PresenceTimeline,
} from '../types';
import type { TextStats } from './read';

export function lenTimeline(current: TextStats, events: LenEvent[]): LenTimeline {
  return { kind: 'len', current: { len: current.len, hasAC: current.hasAC }, events };
}

export function lenEvent(at: number, hid: number, from: TextStats, to: TextStats): LenEvent {
  return {
    at,
    hid,
    fromLen: from.len,
    toLen: to.len,
    fromHasAC: from.hasAC,
    toHasAC: to.hasAC,
  };
}

export function countTimeline(current: number, events: CountEvent[]): CountTimeline {
  return { kind: 'count', current, events };
}

/** Raw presence observation from one Jira field; several fields may feed one feature (e.g. Parent + Epic Link). */
export interface PresenceObservation {
  at: number;
  hid: number;
  /** Identity of the underlying Jira field. */
  key: string;
  fromSet: boolean;
  toSet: boolean;
}

/**
 * Combines per-field set/unset observations into ONE presence timeline whose state is the OR over all fields.
 * Input must be ordered by (at, hid). Each field's initial state is the `fromSet` of its first observation; only
 * histories whose NET effect flips the combined state become events (set→set replacements and an Epic Link → Parent
 * migration inside one history are no-ops for presence).
 */
export function presenceTimeline(
  observations: readonly PresenceObservation[],
  current: boolean,
): PresenceTimeline {
  const state = new Map<string, boolean>();
  for (const o of observations) {
    if (!state.has(o.key)) state.set(o.key, o.fromSet);
  }
  const anySet = (): boolean => {
    for (const v of state.values()) if (v) return true;
    return false;
  };
  // All observations of one history are applied together: only the net change of the history is an event.
  const groups: { at: number; hid: number; items: PresenceObservation[] }[] = [];
  for (const o of observations) {
    const last = groups[groups.length - 1];
    if (last?.at === o.at && last.hid === o.hid) last.items.push(o);
    else groups.push({ at: o.at, hid: o.hid, items: [o] });
  }
  const events: PresenceEvent[] = [];
  let before = anySet();
  for (const g of groups) {
    for (const o of g.items) state.set(o.key, o.toSet);
    const after = anySet();
    if (after !== before) events.push({ at: g.at, hid: g.hid, fromSet: before, toSet: after });
    before = after;
  }
  return { kind: 'presence', current, events };
}
