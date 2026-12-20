import type { AggregateSnapshot } from '../../core/aggregate/types';
import type { OverviewDTO } from '../../shared/defs';
import { failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { OverviewArgSchema } from '../../shared/schemas';
import { loadSettings, settingsHash } from '../settings/service';
import { authorize, guarded, parseArgs, projectKeyOf, STALE_MS } from './common';
import type { Caller, QueryDeps } from './common';
import { edgeSummary, leakiest, proofDto, stagesFor } from './mappers';
import { loadView } from './snapshot';
import type { SnapshotView } from './snapshot';

const FN = 'getOverview';

function toOverview(
  view: SnapshotView,
  agg: AggregateSnapshot,
  flags: { stale: boolean; settingsChanged: boolean },
): OverviewDTO {
  const m = view.manifest;
  const proof = proofDto(agg.proof);
  const top = leakiest(agg);
  return {
    seq: view.seq,
    computedAt: view.computedAt,
    source: view.source,
    coverage: m
      ? { pct: m.coverage.pct, analyzed: m.coverage.analyzed, eligible: m.coverage.eligible }
      : {
          pct: 100,
          analyzed: agg.overall.n + agg.overall.pending,
          eligible: agg.overall.n + agg.overall.pending,
        },
    degraded: m ? [...m.degraded] : [],
    stale: flags.stale,
    settingsChanged: flags.settingsChanged,
    kpis: {
      overallRate: { rate: agg.overall.rate, ci: agg.overall.ci, n: agg.overall.n },
      ...(top === undefined ? {} : { leakiest: top }),
      handoffs: agg.overall.handoffs,
      pending: agg.overall.pending,
    },
    stages: stagesFor(agg.edges),
    edges: agg.edges.map(edgeSummary),
    unmappedStatuses: m ? m.unmappedStatuses.map((s) => ({ id: s.id, name: s.name })) : [],
    ...(proof === null ? {} : { proof }),
  };
}

export async function getOverview(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<OverviewDTO | { notModified: true }>> {
  return guarded<OverviewDTO | { notModified: true }>(deps, FN, async () => {
    const access = await authorize(deps, FN, caller, projectKeyOf(raw), 'browse');
    if (!access.success) return access;
    const args = parseArgs(deps, FN, OverviewArgSchema, raw);
    if (!args.success) return args;
    const { projectKey } = access.data;

    const view = await loadView(deps, projectKey, args.data.mode, { agg: true });
    if (!view.success) return view;
    const agg = view.data.agg;
    if (agg === undefined) return failWith('INTERNAL', 'Snapshot is incomplete.');

    let stale = false;
    let settingsChanged = false;
    if (view.data.manifest !== undefined) {
      stale = deps.clock.now() - view.data.manifest.computedAt > STALE_MS;
      const settings = await loadSettings(deps, projectKey);
      if (!settings.success) return settings;
      settingsChanged = view.data.manifest.settingsHash !== settingsHash(settings.data, deps);
    }
    if (
      args.data.mode === 'live' &&
      args.data.ifSeq === view.data.seq &&
      !stale &&
      !settingsChanged
    ) {
      return ok({ notModified: true as const });
    }
    return ok(toOverview(view.data, agg, { stale, settingsChanged }));
  });
}
