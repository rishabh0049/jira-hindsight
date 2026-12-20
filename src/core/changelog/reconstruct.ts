/**
 * State reconstruction (plan/04 §4, property P-REC).
 *
 * "What did this issue look like at time T?" is answered from the CURRENT state plus the event log:
 *   - len / presence timelines : the `to` side of the last event with `at ≤ T`; if there is none, the `from` side of
 *                                the first event after T; if there are no events, the current value.
 *   - count timelines          : `current − Σ delta(events with at > T)`, clamped ≥ 0.
 * Ties: an event at exactly T has already happened (≤), consistent with "same-history events belong to the handoff".
 *
 * `undefined` ⇒ the feature is not detectable for this issue (it must not be treated as "missing").
 */
import { DESCRIPTION_OK_MIN_LEN, FEATURE_BIT, FEATURE_IDS } from '../constants';
import type {
  CountTimeline,
  FeatureId,
  LenTimeline,
  Ms,
  NormIssue,
  PresenceTimeline,
} from '../types';

/** Index of the first event with `at > t` (events are ordered by (at, hid)); `events.length` if none. */
function upperBound(events: readonly { at: Ms }[], t: Ms): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const e = events[mid];
    if (e !== undefined && e.at <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function lenStateAt(tl: LenTimeline, t: Ms): { len: number; hasAC: boolean } {
  const idx = upperBound(tl.events, t);
  const last = tl.events[idx - 1];
  if (last !== undefined) return { len: last.toLen, hasAC: last.toHasAC };
  const next = tl.events[idx];
  if (next !== undefined) return { len: next.fromLen, hasAC: next.fromHasAC };
  return tl.current;
}

function presenceAt(tl: PresenceTimeline, t: Ms): boolean {
  const idx = upperBound(tl.events, t);
  const last = tl.events[idx - 1];
  if (last !== undefined) return last.toSet;
  const next = tl.events[idx];
  if (next !== undefined) return next.fromSet;
  return tl.current;
}

function countAt(tl: CountTimeline, t: Ms): number {
  let count = tl.current;
  for (const e of tl.events.slice(upperBound(tl.events, t))) count -= e.delta;
  return count < 0 ? 0 : count;
}

/** Whether `feature` was present on `issue` at `at`; `undefined` when it is not detectable for the issue. */
export function presentAt(issue: NormIssue, feature: FeatureId, at: Ms): boolean | undefined {
  const tl = issue.features[feature];
  if (tl === undefined) return undefined;
  switch (tl.kind) {
    case 'len':
      return feature === 'description_ok'
        ? lenStateAt(tl, at).len >= DESCRIPTION_OK_MIN_LEN
        : undefined;
    case 'ac': {
      if (feature !== 'acceptance_criteria') return undefined;
      const field = tl.field;
      if (field !== undefined && lenStateAt(field, at).len > 0) return true;
      return lenStateAt(tl.description, at).hasAC;
    }
    case 'presence':
      return presenceAt(tl, at);
    case 'count':
      return countAt(tl, at) >= 1;
  }
}

function presentNowOf(issue: NormIssue, feature: FeatureId): boolean | undefined {
  const tl = issue.features[feature];
  if (tl === undefined) return undefined;
  switch (tl.kind) {
    case 'len':
      return feature === 'description_ok' ? tl.current.len >= DESCRIPTION_OK_MIN_LEN : undefined;
    case 'ac':
      if (feature !== 'acceptance_criteria') return undefined;
      return (tl.field?.current.len ?? 0) > 0 || tl.description.current.hasAC;
    case 'presence':
      return tl.current;
    case 'count':
      return tl.current >= 1;
  }
}

interface Masks {
  present: number;
  detect: number;
}

function masksFrom(probe: (f: FeatureId) => boolean | undefined): Masks {
  let present = 0;
  let detect = 0;
  for (const f of FEATURE_IDS) {
    const p = probe(f);
    if (p === undefined) continue;
    detect |= FEATURE_BIT[f];
    if (p) present |= FEATURE_BIT[f];
  }
  return { present, detect };
}

/** Bitmasks (bit = FEATURE_BIT[f]) of the features present / detectable at time `at`. */
export function featureMasksAt(issue: NormIssue, at: Ms): Masks {
  return masksFrom((f) => presentAt(issue, f, at));
}

/**
 * Bitmasks of the issue's state NOW. Uses the `current` value of every timeline directly (what the issue looks like
 * today), which equals the state after applying ALL events whenever the changelog is consistent with the fields.
 */
export function featureMasksNow(issue: NormIssue): Masks {
  return masksFrom((f) => presentNowOf(issue, f));
}
