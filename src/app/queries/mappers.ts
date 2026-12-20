/** Core aggregates → public DTOs (numbers, enums, ids/keys and fixed labels only — invariant I-1). */
import type { AggregateSnapshot, EdgeAgg, ProofAgg, WeeklyPoint } from '../../core/aggregate/types';
import type {
  EdgeDetailDTO,
  EdgeSummaryDTO,
  OverviewDTO,
  ProofDTO,
  SnapshotMeta,
  WeeklyPointDTO,
} from '../../shared/defs';
import {
  edgeLabel,
  FEATURE_LABELS,
  REAL_STAGE_IDS,
  SIGNAL_LABELS,
  STAGE_LABELS,
  STAGE_ORDER,
} from '../../shared/vocab';

export function proofDto(p: ProofAgg | null): ProofDTO | null {
  if (p === null) return null;
  return {
    exposed: { n: p.exposed.n, k: p.exposed.k, rate: p.exposed.rate, ci: p.exposed.ci },
    unexposed: { n: p.unexposed.n, k: p.unexposed.k, rate: p.unexposed.rate, ci: p.unexposed.ci },
    riskDifference: p.riskDifference,
    riskDifferenceCi: p.riskDifferenceCi,
    kind: 'association',
  };
}

export function pointDto(p: WeeklyPoint): WeeklyPointDTO {
  return { weekStart: p.weekStart, n: p.n, k: p.k, rate: p.rate, partial: p.partial };
}

export function edgeSummary(e: EdgeAgg): EdgeSummaryDTO {
  return {
    id: e.id,
    from: e.from,
    to: e.to,
    n: e.n,
    k: e.k,
    rate: e.rate,
    ci: e.ci,
    meanScore: e.meanScore,
    volumePerWeek: e.volumePerWeek,
    rank: e.rank,
    lowVolume: e.lowVolume,
  };
}

export function stagesFor(edges: readonly EdgeAgg[]): OverviewDTO['stages'] {
  const out: OverviewDTO['stages'] = REAL_STAGE_IDS.map((id) => ({
    id: id,
    label: STAGE_LABELS[id],
    order: STAGE_ORDER[id],
  }));
  if (edges.some((e) => e.to === 'agent')) {
    out.push({ id: 'agent', label: STAGE_LABELS.agent, order: 70 });
  }
  return out;
}

export function leakiest(agg: AggregateSnapshot): OverviewDTO['kpis']['leakiest'] {
  const top = agg.edges.find((e) => e.rank === 1);
  return top === undefined
    ? undefined
    : { edgeId: top.id, label: edgeLabel(top.id), rate: top.rate };
}

export function edgeDetail(e: EdgeAgg, meta: SnapshotMeta, exampleKeys: string[]): EdgeDetailDTO {
  const c = e.checklist;
  return {
    ...meta,
    edgeId: e.id,
    label: edgeLabel(e.id),
    n: e.n,
    k: e.k,
    rate: e.rate,
    ci: e.ci,
    meanScore: e.meanScore,
    signals: e.signals.map((s) => ({
      signal: s.signal,
      label: SIGNAL_LABELS[s.signal],
      rate: s.rate,
    })),
    learned: c.items.map((i) => ({ ...i })),
    baseline: c.baseline,
    baselineFeatures: c.baselineFeatures.map((feature) => ({
      feature,
      label: FEATURE_LABELS[feature],
    })),
    rateCompliant:
      c.rateCompliant === null ? null : { rate: c.rateCompliant.rate, n: c.rateCompliant.n },
    trend:
      e.trend === null
        ? null
        : {
            recent: { rate: e.trend.recent.rate, n: e.trend.recent.n },
            prior: { rate: e.trend.prior.rate, n: e.trend.prior.n },
          },
    exampleKeys,
  };
}
