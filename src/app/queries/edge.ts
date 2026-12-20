import type { EdgeAgg } from '../../core/aggregate/types';
import { CONSTANTS, edgeLabel, SIGNAL_LABELS } from '../../shared/vocab';
import type { EdgeId, FeatureId, Signal } from '../../shared/vocab';
import type { EdgeDetailDTO, SnapshotMeta } from '../../shared/defs';
import { failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { EdgeDetailArgSchema, ProjectArgSchema } from '../../shared/schemas';
import { authorize, guarded, parseArgs, projectKeyOf, STALE_MS } from './common';
import type { Caller, QueryDeps } from './common';
import { edgeDetail } from './mappers';
import { keysFor, loadView, metaOf, resolveKeyMap } from './snapshot';

export async function getEdgeDetail(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<EdgeDetailDTO>> {
  const fn = 'getEdgeDetail';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOf(raw), 'browse');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, EdgeDetailArgSchema, raw);
    if (!args.success) return args;

    const view = await loadView(deps, access.data.projectKey, args.data.mode, { agg: true });
    if (!view.success) return view;
    const edge = view.data.agg?.edges.find((e) => e.id === args.data.edgeId);
    if (edge === undefined) {
      deps.logger.info(`[queries.${fn}] no data for edge`, { project: access.data.projectKey });
      return failWith('NOT_FOUND', 'There is no data for this handoff yet.');
    }
    // Examples are stored as numeric ids; keys are resolved through the VIEWER's permissions (SEC-05).
    const exampleKeys =
      view.data.source === 'live'
        ? keysFor(
            await resolveKeyMap(deps, fn, edge.exampleIssueIds),
            edge.exampleIssueIds,
            CONSTANTS.MAX_EXAMPLES_SHOWN,
          )
        : [];
    return ok(edgeDetail(edge, metaOf(view.data), exampleKeys));
  });
}

// ───────────── find-leaky-handoffs (Rovo/MCP) ─────────────

export interface LeakyEdgeDTO {
  edgeId: EdgeId;
  label: string;
  rank: number;
  n: number;
  k: number;
  rate: number;
  ci: [number, number] | null;
  meanScore: number;
  lowVolume: boolean;
  topSignal: { signal: Signal; label: string; rate: number } | null;
  topLearned: {
    feature: FeatureId;
    label: string;
    rateMissing: number;
    ratePresent: number;
    nM: number;
    nP: number;
  } | null;
}

export interface LeakyDTO extends SnapshotMeta {
  stale: boolean;
  edges: LeakyEdgeDTO[];
}

function leakyItem(e: EdgeAgg): LeakyEdgeDTO {
  const sig = [...e.signals].sort((a, b) => b.rate - a.rate)[0];
  const learned = e.checklist.items[0];
  return {
    edgeId: e.id,
    label: edgeLabel(e.id),
    rank: e.rank,
    n: e.n,
    k: e.k,
    rate: e.rate,
    ci: e.ci,
    meanScore: e.meanScore,
    lowVolume: e.lowVolume,
    topSignal:
      sig === undefined || sig.count === 0
        ? null
        : { signal: sig.signal, label: SIGNAL_LABELS[sig.signal], rate: sig.rate },
    topLearned:
      learned === undefined
        ? null
        : {
            feature: learned.feature,
            label: learned.label,
            rateMissing: learned.rateMissing,
            ratePresent: learned.ratePresent,
            nM: learned.nM,
            nP: learned.nP,
          },
  };
}

/** Top-`limit` leakiest edges (hotspot order: ranked edges first, then low-volume edges). Live data only. */
export async function getLeakyHandoffs(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
  limit: number,
): Promise<Result<LeakyDTO>> {
  const fn = 'getLeakyHandoffs';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOf(raw), 'browse');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, ProjectArgSchema, raw);
    if (!args.success) return args;
    const view = await loadView(deps, access.data.projectKey, 'live', { agg: true });
    if (!view.success) return view;
    const edges = (view.data.agg?.edges ?? []).slice(0, Math.max(1, limit)).map(leakyItem);
    const stale = deps.clock.now() - view.data.computedAt > STALE_MS;
    return ok({ ...metaOf(view.data), stale, edges });
  });
}
