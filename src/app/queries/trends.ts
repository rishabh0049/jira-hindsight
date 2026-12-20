import type { ReplayDTO, TrendsDTO } from '../../shared/defs';
import { failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { ReplayArgSchema, TrendsArgSchema } from '../../shared/schemas';
import { CONSTANTS, DAY_MS, edgeLabel } from '../../shared/vocab';
import { authorize, guarded, parseArgs, projectKeyOf } from './common';
import type { Caller, QueryDeps } from './common';
import { pointDto, proofDto } from './mappers';
import { loadView, metaOf } from './snapshot';

export const DEFAULT_TREND_WEEKS = 12;
export const DEFAULT_REPLAY_DAYS = 30;
const MAX_TREND_EDGES = 6;

export async function getTrends(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<TrendsDTO>> {
  const fn = 'getTrends';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOf(raw), 'browse');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, TrendsArgSchema, raw);
    if (!args.success) return args;
    const view = await loadView(deps, access.data.projectKey, args.data.mode, { agg: true });
    if (!view.success) return view;
    const agg = view.data.agg;
    if (agg === undefined) return failWith('INTERNAL', 'Snapshot is incomplete.');

    const weeks = args.data.weeks ?? DEFAULT_TREND_WEEKS;
    const edgeFilter = args.data.edgeId;
    const series = agg.trends.byEdge;
    if (edgeFilter !== undefined && !Object.hasOwn(series, edgeFilter)) {
      return failWith('NOT_FOUND', 'There is no trend data for this handoff yet.');
    }
    const edgeIds = (
      edgeFilter === undefined
        ? agg.edges.map((e) => e.id).filter((id) => Object.hasOwn(series, id))
        : [edgeFilter]
    ).slice(0, MAX_TREND_EDGES);
    return ok({
      ...metaOf(view.data),
      weeks,
      overall: agg.trends.overall.slice(-weeks).map(pointDto),
      byEdge: edgeIds.map((id) => ({
        edgeId: id,
        label: edgeLabel(id),
        points: (series[id] ?? []).slice(-weeks).map(pointDto),
      })),
      proof: proofDto(agg.proof),
    });
  });
}

export async function getReplay(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<ReplayDTO>> {
  const fn = 'getReplay';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOf(raw), 'browse');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, ReplayArgSchema, raw);
    if (!args.success) return args;
    const view = await loadView(deps, access.data.projectKey, args.data.mode, { replay: true });
    if (!view.success) return view;
    const replay = view.data.replay;
    if (replay === undefined) return failWith('INTERNAL', 'Snapshot is incomplete.');

    const to = deps.clock.now();
    const from = to - (args.data.days ?? DEFAULT_REPLAY_DAYS) * DAY_MS;
    const inWindow = replay.events.filter((e) => e.at >= from && e.at <= to);
    const events = inWindow.slice(-CONSTANTS.MAX_REPLAY_EVENTS);
    const digestTruncated =
      replay.total > replay.events.length && (replay.events[0]?.at ?? Infinity) > from;
    return ok({
      ...metaOf(view.data),
      from,
      to,
      events: events.map((e) => ({ at: e.at, edgeId: e.edge, score: e.score })),
      total: inWindow.length,
      truncated: inWindow.length > events.length || digestTruncated,
    });
  });
}
