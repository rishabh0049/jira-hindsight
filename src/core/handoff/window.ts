/**
 * Observation windows & censoring (plan/04 §6).
 *
 *   windowEnd(i) = min(i.at + W, nextHandoffAt(i))      closed(i) = now ≥ windowEnd(i)
 *
 * `nextHandoffAt` is the `at` of the next instance of the SAME issue (any edge, including `→agent`) with `at`
 * STRICTLY greater: instances sharing a timestamp do not truncate each other.
 * Instances that are not yet closed are PENDING: kept (so they close on a later sync) but excluded from every rate.
 */
import type { Instance, Ms } from '../types';

/** `at` of the next entry with a strictly greater `at`; `+Infinity` if none. Order-independent (O(n)). */
export function nextHandoffAt(handoffs: readonly { at: Ms }[], index: number): number {
  const current = handoffs[index];
  if (current === undefined) return Infinity;
  let next = Infinity;
  for (const h of handoffs) {
    if (h.at > current.at && h.at < next) next = h.at;
  }
  return next;
}

/**
 * Linear-time version of `nextHandoffAt` for an array ALREADY sorted by `at`: returns a lookup `at → next at`.
 * Used by `computeInstances` so an issue with h handoffs costs O(h), not O(h²).
 */
export function nextAtLookup(sorted: readonly { at: Ms }[]): (at: Ms) => number {
  const next = new Map<Ms, Ms>();
  let prevAt: Ms | undefined;
  for (const h of sorted) {
    if (prevAt !== undefined && h.at !== prevAt) next.set(prevAt, h.at);
    prevAt = h.at;
  }
  return (at) => next.get(at) ?? Infinity;
}

export function windowEnd(at: Ms, nextAt: Ms, windowMs: Ms): Ms {
  return Math.min(at + windowMs, nextAt);
}

export function isClosed(now: Ms, end: Ms): boolean {
  return now >= end;
}

/**
 * Closes stored pending instances whose observation window has elapsed (`at + W ≤ now`).
 *
 * Valid without recomputation: a pending instance had no later handoff when it was computed (otherwise its window
 * would already have been cut and closed), and any new event on the issue would have changed `updated` and caused a
 * re-process — so its signals are complete once `at + W` passes. Signals/score are kept. Pure; unchanged entries are
 * returned by reference.
 */
export function closePending(instances: readonly Instance[], now: Ms, windowMs: Ms): Instance[] {
  return instances.map((i) =>
    !i.closed && isClosed(now, windowEnd(i.at, Infinity, windowMs)) ? { ...i, closed: true } : i,
  );
}
