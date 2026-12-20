/**
 * Pure, deterministic replay engine (no React, no DOM, no clocks).
 *
 *  - Edge geometry is precomputed once (`buildLayout`).
 *  - Events live in typed arrays sorted by time; `visibleAt` uses two binary searches and writes into a
 *    caller-owned `DotBuffer`, so a frame allocates nothing.
 *  - A dot is visible for `travelMs` of *simulated* time after its event: progress p = (t - at) / travelMs
 *    moves it along its lane and fades it out.
 */
import { DAY_MS, HOUR_MS, REAL_STAGE_IDS, STAGE_LABELS, parseEdgeId } from '@shared/vocab';
import type { StageId } from '@shared/vocab';
import type { ReplayEventDTO } from '@shared/defs';
import { lossStep } from '@ui/lib/lossRamp';

export const MAX_RENDERED_EVENTS = 2000;
const LANE_HEIGHT = 22;
const PAD_X = 56;
const PAD_TOP = 34;
const PAD_BOTTOM = 14;

export interface LayoutStage {
  id: StageId;
  label: string;
  x: number;
}

export interface LayoutLane {
  edgeId: string;
  x0: number;
  x1: number;
  y: number;
}

export interface ReplayLayout {
  width: number;
  height: number;
  stages: LayoutStage[];
  lanes: LayoutLane[];
}

const STAGE_RANK: Readonly<Record<string, number>> = {
  ...Object.fromEntries(REAL_STAGE_IDS.map((s, i) => [s, i])),
  agent: REAL_STAGE_IDS.length,
};

/** Stage columns + one horizontal lane per distinct edge. Unknown / illegal edge ids are ignored. */
export function buildLayout(edgeIds: Iterable<string>, width = 640): ReplayLayout {
  const parsed = [...new Set(edgeIds)].flatMap((id) => {
    const p = parseEdgeId(id);
    return p ? [{ id, from: p.from, to: p.to }] : [];
  });
  parsed.sort(
    (a, b) =>
      (STAGE_RANK[a.from] ?? 0) - (STAGE_RANK[b.from] ?? 0) ||
      (STAGE_RANK[a.to] ?? 0) - (STAGE_RANK[b.to] ?? 0),
  );
  const used = new Set<StageId>();
  for (const p of parsed) {
    used.add(p.from);
    used.add(p.to);
  }
  const ids = [...REAL_STAGE_IDS, 'agent' as const].filter((s) => used.has(s));
  const left = PAD_X;
  const right = width - PAD_X;
  const stageX = new Map<StageId, number>();
  const stages: LayoutStage[] = ids.map((id, i) => {
    const x =
      ids.length === 1 ? (left + right) / 2 : left + (i * (right - left)) / (ids.length - 1);
    stageX.set(id, x);
    return { id, label: STAGE_LABELS[id], x };
  });
  const lanes: LayoutLane[] = parsed.map((p, i) => ({
    edgeId: p.id,
    x0: stageX.get(p.from) ?? left,
    x1: stageX.get(p.to) ?? right,
    y: PAD_TOP + (i + 0.5) * LANE_HEIGHT,
  }));
  return {
    width,
    height: PAD_TOP + Math.max(1, lanes.length) * LANE_HEIGHT + PAD_BOTTOM,
    stages,
    lanes,
  };
}

/** Reusable output of the engine: struct-of-arrays so a frame does not allocate. */
export interface DotBuffer {
  x: Float32Array;
  y: Float32Array;
  opacity: Float32Array;
  step: Uint8Array;
  /** Index into the engine's (sorted) events: stable React key. */
  id: Uint32Array;
  count: number;
}

export function createDotBuffer(capacity: number): DotBuffer {
  return {
    x: new Float32Array(capacity),
    y: new Float32Array(capacity),
    opacity: new Float32Array(capacity),
    step: new Uint8Array(capacity),
    id: new Uint32Array(capacity),
    count: 0,
  };
}

export interface ReplayEngine {
  /** Number of events the engine can draw (after dropping unknown edges / capping). */
  readonly size: number;
  readonly from: number;
  readonly to: number;
  readonly travelMs: number;
  /** Events with `at <= t`. */
  countThrough(t: number): number;
  /** Dots in flight at simulated time `t`; returns (and sets) `out.count`. */
  visibleAt(t: number, out: DotBuffer): number;
  /** Step mode: every event in [start, end) as a static, fully opaque dot mid-lane. */
  dayDots(start: number, end: number, out: DotBuffer): number;
}

/** First index in sorted `a` whose value is strictly greater than `v`. */
function upperBound(a: Float64Array, v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((a[mid] ?? 0) <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function createReplayEngine(
  events: readonly ReplayEventDTO[],
  layout: ReplayLayout,
  range: { from: number; to: number },
): ReplayEngine {
  const laneIndex = new Map(layout.lanes.map((l, i) => [l.edgeId, i] as const));
  const known = events
    .filter((e) => laneIndex.has(e.edgeId) && Number.isFinite(e.at))
    .slice(0, MAX_RENDERED_EVENTS);
  // Stable sort by time (the backend already sorts; this keeps the engine correct on any input).
  const order = Array.from({ length: known.length }, (_, i) => i).sort(
    (a, b) => (known[a]?.at ?? 0) - (known[b]?.at ?? 0) || a - b,
  );
  const n = order.length;
  const ats = new Float64Array(n);
  const lane = new Uint16Array(n);
  const step = new Uint8Array(n);
  order.forEach((src, i) => {
    const e = known[src];
    if (!e) return;
    ats[i] = e.at;
    lane[i] = laneIndex.get(e.edgeId) ?? 0;
    step[i] = lossStep(e.score / 100);
  });
  const x0 = Float32Array.from(layout.lanes, (l) => l.x0);
  const x1 = Float32Array.from(layout.lanes, (l) => l.x1);
  const ly = Float32Array.from(layout.lanes, (l) => l.y);
  const travelMs = Math.max(HOUR_MS, (range.to - range.from) * 0.02);

  return {
    size: n,
    from: range.from,
    to: range.to,
    travelMs,
    countThrough: (t) => upperBound(ats, t),
    visibleAt(t, out) {
      const hi = upperBound(ats, t);
      const lo = upperBound(ats, t - travelMs);
      const cap = out.x.length;
      let c = 0;
      for (let i = lo; i < hi && c < cap; i++) {
        const p = (t - (ats[i] ?? 0)) / travelMs;
        const l = lane[i] ?? 0;
        const a = x0[l] ?? 0;
        out.x[c] = a + ((x1[l] ?? 0) - a) * p;
        out.y[c] = ly[l] ?? 0;
        out.opacity[c] = 1 - p * p;
        out.step[c] = step[i] ?? 1;
        out.id[c] = i;
        c++;
      }
      out.count = c;
      return c;
    },
    dayDots(start, end, out) {
      const lo = upperBound(ats, start - 1);
      const hi = upperBound(ats, end - 1);
      const cap = out.x.length;
      let c = 0;
      for (let i = lo; i < hi && c < cap; i++) {
        const l = lane[i] ?? 0;
        out.x[c] = ((x0[l] ?? 0) + (x1[l] ?? 0)) / 2;
        out.y[c] = ly[l] ?? 0;
        out.opacity[c] = 1;
        out.step[c] = step[i] ?? 1;
        out.id[c] = i;
        c++;
      }
      out.count = c;
      return c;
    },
  };
}

export interface DaySummary {
  dayStart: number;
  n: number;
  losses: number;
  /** Mean score over the day's events, or null when none. */
  meanScore: number | null;
}

/** Per-day buckets (24 h from `from`). `losses` = score >= lossThreshold. Pure and allocation-light. */
export function dailySummary(
  events: readonly ReplayEventDTO[],
  from: number,
  to: number,
  lossThreshold: number,
): DaySummary[] {
  const days = Math.max(1, Math.ceil((to - from) / DAY_MS));
  const n = new Array<number>(days).fill(0);
  const losses = new Array<number>(days).fill(0);
  const sum = new Array<number>(days).fill(0);
  for (const e of events) {
    if (e.at < from || e.at > to) continue;
    const d = Math.min(days - 1, Math.floor((e.at - from) / DAY_MS));
    n[d] = (n[d] ?? 0) + 1;
    sum[d] = (sum[d] ?? 0) + e.score;
    if (e.score >= lossThreshold) losses[d] = (losses[d] ?? 0) + 1;
  }
  return n.map((count, d) => ({
    dayStart: from + d * DAY_MS,
    n: count,
    losses: losses[d] ?? 0,
    meanScore: count === 0 ? null : (sum[d] ?? 0) / count,
  }));
}
