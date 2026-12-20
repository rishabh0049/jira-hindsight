/**
 * Test builders for `Instance` (core aggregation / guard / sample tests).
 * Deterministic: ids come from a per-factory counter, never from a clock or Math.random.
 */
import * as fc from 'fast-check';
import { CONSTANTS, DAY_MS, FEATURE_BIT, FEATURE_IDS, HOUR_MS, SIGNALS } from '@/core/constants';
import type { EdgeId, FeatureId, Instance, Ms, RealStageId, Signal, StageId } from '@/core/types';
import { asIssueId, instanceKey } from '@/core/types';

/** 2026-12-16 12:00:00 UTC (a Wednesday). */
export const NOW: Ms = Date.UTC(2026, 11, 16, 12, 0, 0);
export const WINDOW_MS: Ms = 72 * HOUR_MS;
export const LOSS_THRESHOLD = 25;
export const LOOKBACK_DAYS = 90;
export const ALL_FEATURES_MASK = (1 << FEATURE_IDS.length) - 1;

export function featureMask(features: readonly FeatureId[]): number {
  return features.reduce((m, f) => m | FEATURE_BIT[f], 0);
}

export function parseEdge(edge: EdgeId): { from: RealStageId; to: StageId } {
  const [from, to] = edge.split('>');
  return { from: from as RealStageId, to: to as StageId };
}

/** Loss / quiet score fixtures: the default threshold is 25. */
export const LOSS_SCORE = 35;
export const QUIET_SCORE = 0;

export interface InstanceInput {
  issueId?: string;
  at?: Ms;
  edge?: EdgeId;
  closed?: boolean;
  bulk?: boolean;
  exposed?: boolean;
  signals?: readonly Signal[];
  questions?: number;
  reassignCount?: number;
  score?: number;
  present?: number;
  detect?: number;
  bk?: string;
}

/** Stateful (per-factory) id counter keeps every instance on a fresh issue unless the test pins `issueId`. */
export function instanceFactory(startId = 1): {
  inst: (o?: InstanceInput) => Instance;
  nextId: () => string;
} {
  let next = startId;
  const nextId = (): string => String(next++);
  const inst = (o: InstanceInput = {}): Instance => {
    const { from, to } = parseEdge(o.edge ?? 'define>build');
    const base: Instance = {
      issueId: asIssueId(o.issueId ?? nextId()),
      at: o.at ?? NOW - 10 * DAY_MS,
      from,
      to,
      closed: o.closed ?? true,
      bulk: o.bulk ?? false,
      exposed: o.exposed ?? false,
      signals: o.signals ?? [],
      questions: o.questions ?? 0,
      reassignCount: o.reassignCount ?? 0,
      score: o.score ?? QUIET_SCORE,
      present: o.present ?? 0,
      detect: o.detect ?? ALL_FEATURES_MASK,
    };
    return o.bk === undefined ? base : { ...base, bk: o.bk };
  };
  return { inst, nextId };
}

export interface GroupSpec {
  nP: number;
  kP: number;
  nM: number;
  kM: number;
}

/**
 * Builds the two groups of a single-feature contingency table on one edge. Other features are ALL present
 * (so only `feature` varies), instances are spread one per hour back from `NOW − 1 d`.
 */
export function featureGroups(
  factory: ReturnType<typeof instanceFactory>,
  edge: EdgeId,
  feature: FeatureId,
  g: GroupSpec,
  opts: { exposed?: boolean; offsetHours?: number } = {},
): Instance[] {
  const others = ALL_FEATURES_MASK & ~FEATURE_BIT[feature];
  const out: Instance[] = [];
  const mk = (n: number, k: number, present: boolean): void => {
    for (let i = 0; i < n; i++) {
      out.push(
        factory.inst({
          edge,
          at: NOW - DAY_MS - (out.length + (opts.offsetHours ?? 0)) * HOUR_MS,
          score: i < k ? LOSS_SCORE : QUIET_SCORE,
          present: present ? ALL_FEATURES_MASK : others,
          exposed: opts.exposed ?? false,
        }),
      );
    }
  };
  mk(g.nP, g.kP, true);
  mk(g.nM, g.kM, false);
  return out;
}

/**
 * A contingency "cell": `n` closed instances on `edge`, the first `k` losses, where exactly the features in `missing`
 * are (detectably) missing and every other feature is present. Several cells cross-tabulate several features.
 */
export function cellInstances(
  factory: ReturnType<typeof instanceFactory>,
  edge: EdgeId,
  missing: readonly FeatureId[],
  n: number,
  k: number,
  o: { detect?: number; exposed?: boolean; at?: Ms } = {},
): Instance[] {
  const detect = o.detect ?? ALL_FEATURES_MASK;
  const present = detect & ~featureMask(missing);
  const out: Instance[] = [];
  for (let i = 0; i < n; i++) {
    out.push(
      factory.inst({
        edge,
        at: (o.at ?? NOW - DAY_MS) - i * 60_000,
        score: i < k ? LOSS_SCORE : QUIET_SCORE,
        present,
        detect,
        exposed: o.exposed ?? false,
      }),
    );
  }
  return out;
}

/** `n` closed instances on an edge, the first `k` of which are losses. */
export function edgeBatch(
  factory: ReturnType<typeof instanceFactory>,
  edge: EdgeId,
  n: number,
  k: number,
  o: InstanceInput = {},
): Instance[] {
  const out: Instance[] = [];
  for (let i = 0; i < n; i++) {
    out.push(
      factory.inst({
        ...o,
        edge,
        at: (o.at ?? NOW - DAY_MS) - i * 60_000,
        score: i < k ? (o.score ?? LOSS_SCORE) : QUIET_SCORE,
      }),
    );
  }
  return out;
}

// ───────────────────────── fast-check arbitraries ─────────────────────────

const STAGE_PAIRS: readonly EdgeId[] = [
  'define>build',
  'build>review',
  'review>verify',
  'verify>release',
  'build>agent',
  'define>verify',
  'release>done',
];

export const arbEdge: fc.Arbitrary<EdgeId> = fc.constantFrom(...STAGE_PAIRS);

export const arbSignals: fc.Arbitrary<Signal[]> = fc.uniqueArray(fc.constantFrom(...SIGNALS), {
  maxLength: SIGNALS.length,
});

/**
 * Coarse grid of ages (incl. points either side of the 72 h window and the 90 d lookback) so that independently drawn
 * instances COLLIDE on (issue, at, edge) often enough to exercise sticky-flag and duplicate handling.
 */
const AGE_GRID: readonly number[] = [
  HOUR_MS,
  71 * HOUR_MS,
  72 * HOUR_MS,
  73 * HOUR_MS,
  5 * DAY_MS,
  12 * DAY_MS,
  30 * DAY_MS,
  60 * DAY_MS,
  89 * DAY_MS,
  91 * DAY_MS,
];

/**
 * Random valid-ish instance on `AGE_GRID` before NOW, issue ids drawn from a small pool so that several
 * instances can share an issue (exercises merge/closePending per-issue logic).
 */
export function arbInstance(issuePool = 40): fc.Arbitrary<Instance> {
  return fc
    .record({
      issue: fc.integer({ min: 1, max: issuePool }),
      ageMs: fc.constantFrom(...AGE_GRID),
      edge: arbEdge,
      closed: fc.boolean(),
      bulk: fc.integer({ min: 0, max: 9 }).map((x) => x === 0),
      exposed: fc.boolean(),
      signals: arbSignals,
      score: fc.integer({ min: 0, max: 100 }),
      present: fc.integer({ min: 0, max: ALL_FEATURES_MASK }),
      detect: fc.integer({ min: 0, max: ALL_FEATURES_MASK }),
    })
    .map((r) => {
      const { from, to } = parseEdge(r.edge);
      return {
        issueId: asIssueId(String(r.issue)),
        at: NOW - r.ageMs,
        from,
        to,
        closed: r.closed,
        bulk: r.bulk,
        exposed: r.exposed,
        signals: r.signals,
        questions: r.signals.includes('clarify') ? 1 : 0,
        reassignCount: r.signals.includes('reassign') ? 1 : 0,
        score: r.score,
        present: r.present & r.detect,
        detect: r.detect,
      } satisfies Instance;
    });
}

/** Instances with unique instance keys (the invariant real data satisfies). */
export function arbInstances(maxLength = 80, issuePool = 40): fc.Arbitrary<Instance[]> {
  return fc.array(arbInstance(issuePool), { maxLength }).map((list) => {
    const seen = new Set<string>();
    return list.filter((i) => {
      const key = `${i.issueId}:${i.at}:${i.from}:${i.to}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });
}

/**
 * A previous snapshot and a re-processing batch. About half of the batch re-emits previous rows under the SAME key
 * with mutated flags/outcome (so sticky-flag and replace logic is exercised constantly), plus brand-new rows.
 */
export const arbMergeScenario = fc
  .tuple(
    arbInstances(60, 12),
    arbInstances(25, 12),
    fc.array(
      fc.record({
        reemit: fc.boolean(),
        bulk: fc.boolean(),
        exposed: fc.boolean(),
        closed: fc.boolean(),
        score: fc.integer({ min: 0, max: 100 }),
      }),
      { minLength: 60, maxLength: 60 },
    ),
    fc.array(fc.integer({ min: 1, max: 12 }), { maxLength: 12 }),
  )
  .map(([previous, fresh, muts, extra]) => {
    const reemitted = previous
      .map((p, idx) => ({ p, m: muts[idx] }))
      .filter(({ m }) => m?.reemit === true)
      .map(({ p, m }) => ({
        ...p,
        bulk: m?.bulk ?? p.bulk,
        exposed: m?.exposed ?? p.exposed,
        closed: m?.closed ?? p.closed,
        score: m?.score ?? p.score,
      }));
    const seen = new Set<string>();
    const incoming = [...reemitted, ...fresh].filter((i) => {
      const key = instanceKey(i);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return {
      previous,
      incoming,
      reprocessed: new Set<string>([
        ...new Set(incoming.map((i) => i.issueId as string)),
        ...extra.map(String),
      ]),
    };
  });

export const MIN_SUPPORT = CONSTANTS.MIN_SUPPORT;
