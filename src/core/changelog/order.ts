/**
 * Deterministic event ordering (plan/04: "sort by (at, historyId numeric, index)").
 *
 * `compareEvents` orders by (at, hid). The third key — original index — is supplied by the stability of
 * `Array.prototype.sort` (ES2019+), so equal (at, hid) pairs keep input order. EC-06.
 */

export interface Ordered {
  at: number;
  hid: number;
}

export function compareEvents(a: Ordered, b: Ordered): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.hid !== b.hid) return a.hid < b.hid ? -1 : 1;
  return 0;
}

/** Returns a new array sorted by (at, hid, original index). Never mutates the input. */
export function sortEvents<T extends Ordered>(events: readonly T[]): T[] {
  return [...events].sort(compareEvents);
}

/** True iff `events` is already ordered by (at, hid). Used by invariants/tests. */
export function isSortedEvents(events: readonly Ordered[]): boolean {
  for (let i = 1; i < events.length; i += 1) {
    const prev = events[i - 1];
    const cur = events[i];
    if (prev !== undefined && cur !== undefined && compareEvents(prev, cur) > 0) return false;
  }
  return true;
}
