/**
 * Handoff detection (plan/04 §5).
 *
 *  - FORWARD status moves (order(to) > order(from)) are handoffs; backward and intra-stage moves are not.
 *  - Creation straight into a later stage is NOT a handoff (there is no prior status event — EC-11).
 *  - Skipped stages are kept as-is (`define>verify`).
 *  - A move into `done` whose resolution is excluded ("Won't Do", "Duplicate", …) is NOT a handoff (EC-12).
 *  - A status event whose ends cannot be classified (`stageOf` ⇒ null) is skipped.
 *  - Assignment to an AI agent is a handoff `<stage at that time> > agent`; never from `done` (no `done>agent` edge).
 *
 * Output is sorted by `(at, from, to)` and de-duplicated on that identity (the same key `instanceKey` uses).
 */
import { STAGE_ORDER } from '../constants';
import type { ActorTok, DetectContext, Ms, NormIssue, RealStageId, StageId } from '../types';
import { buildTimeline, stageAt, stageRank } from './timeline';
import type { Timeline } from './timeline';

export interface RawHandoff {
  at: Ms;
  from: RealStageId;
  to: StageId;
  actor: ActorTok;
}

/** Typographic apostrophes/backticks folded to `'` so "Won’t Do" equals "Won't Do". */
const APOSTROPHES = /[\u2018\u2019\u201B\u02BC\u2032\u0060\u00B4]/g;

/**
 * Canonical comparison key for resolution names: NFKC, trimmed, lower-cased, apostrophes folded, whitespace runs
 * collapsed. Applied to BOTH the configured set and each observed resolution, so the comparison is symmetric no
 * matter how the caller normalised the set (it is documented as lower-cased; this makes it robust to mixed case).
 */
export function resolutionKey(name: string): string {
  return name.normalize('NFKC').replace(APOSTROPHES, "'").trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Normalised copies of the (documented lower-cased) excluded-resolution set, memoised per set instance. */
const EXCLUDED_CACHE = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();

export function excludedResolutionKeys(excluded: ReadonlySet<string>): ReadonlySet<string> {
  let keys = EXCLUDED_CACHE.get(excluded);
  if (keys === undefined) {
    keys = new Set([...excluded].map(resolutionKey));
    EXCLUDED_CACHE.set(excluded, keys);
  }
  return keys;
}

const compareHandoffs = (a: RawHandoff, b: RawHandoff): number =>
  a.at - b.at || stageRank(a.from) - stageRank(b.from) || stageRank(a.to) - stageRank(b.to);

/** Detection over a prebuilt timeline (shared with `computeInstances` so the issue is indexed once). */
export function detectFromTimeline(tl: Timeline, excludedKeys: ReadonlySet<string>): RawHandoff[] {
  const found: RawHandoff[] = [];

  for (const m of tl.moves) {
    if (m.from === null || m.to === null) continue; // cannot classify
    if (STAGE_ORDER[m.to] <= STAGE_ORDER[m.from]) continue; // intra-stage or backward
    if (
      m.to === 'done' &&
      m.resolutionAfter !== null &&
      excludedKeys.has(resolutionKey(m.resolutionAfter))
    ) {
      continue;
    }
    found.push({ at: m.at, from: m.from, to: m.to, actor: m.actor });
  }

  for (const a of tl.assignees) {
    if (!a.toIsAgent) continue;
    const from = stageAt(tl, a.at);
    if (from === null || from === 'done') continue;
    found.push({ at: a.at, from, to: 'agent', actor: a.actor });
  }

  // Array#sort is stable: status-derived handoffs (already in (at, hid) order) precede assignment-derived ones on ties.
  found.sort(compareHandoffs);

  const out: RawHandoff[] = [];
  for (const h of found) {
    const prev = out.at(-1);
    if (prev?.at === h.at && prev.from === h.from && prev.to === h.to) continue; // same identity as instanceKey
    out.push(h);
  }
  return out;
}

export function detectHandoffs(issue: NormIssue, ctx: DetectContext): RawHandoff[] {
  return detectFromTimeline(
    buildTimeline(issue, ctx.stageOf),
    excludedResolutionKeys(ctx.excludedResolutions),
  );
}
