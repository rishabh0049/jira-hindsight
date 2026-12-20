/**
 * Guard brief (plan/04 §8 "Brief"): "what is probably missing before this item moves on, and how often handoffs like
 * this lost context". No model — observed frequencies only; every number is traceable to counts in the digest.
 *
 * Tier decisions are taken on exact integer arithmetic (cross-multiplied fractions), never on float equality:
 *   High   ⇔ est ≥ 0.40  and  est ≥ 1.5 · edgeRate     Medium ⇔ est ≥ 0.20  and  est ≥ 1.2 · edgeRate
 */
import type { BriefCoreDTO, BriefEstimateDTO, BriefItemDTO, RiskTier } from '../../shared/defs';
import type { EdgeChecklist, GuardDigest, GuardEdgeDigest, LearnedItem } from '../aggregate/types';
import { baselineFeaturesFor } from '../aggregate/baseline';
import { compareFractions } from '../aggregate/util';
import {
  CONSTANTS,
  edgeId,
  FEATURE_LABELS,
  hasFeature,
  REAL_STAGE_IDS,
  SIGNAL_LABELS,
  STAGE_LABELS,
  STAGE_ORDER,
} from '../constants';
import type { EdgeId, FeatureId, RealStageId, StageId } from '../types';
import { handoffNote, NOTE_ALREADY_DONE, NOTE_NO_STAGE } from './note';

export interface BriefInput {
  /** Stage of the issue's current status (caller maps). */
  currentStage: RealStageId | null;
  /** Feature bitmasks of the issue's CURRENT state (caller computes). */
  present: number;
  detect: number;
  /** null ⇒ no snapshot ⇒ baseline-only brief. */
  digest: GuardDigest | null;
  agentEdgeEnabled: boolean;
  /** Default 'next'; 'agent' builds the "{stage}>agent" brief. */
  target?: 'next' | 'agent';
}

export const BASELINE_EVIDENCE =
  'Baseline checklist item — not yet learned from this team’s history';

const NEXT_CANDIDATES: readonly RealStageId[] = REAL_STAGE_IDS.filter((s) => s !== 'define');

/** Smallest stage order greater than the current one among {build, review, verify, release, done}. */
export function nextStageOf(current: RealStageId): RealStageId | null {
  const order = STAGE_ORDER[current];
  const found = NEXT_CANDIDATES.filter((s) => STAGE_ORDER[s] > order).sort(
    (a, b) => STAGE_ORDER[a] - STAGE_ORDER[b],
  );
  return found[0] ?? null;
}

const EMPTY_ESTIMATE: BriefEstimateDTO = {
  missingRate: null,
  nMissing: null,
  completeRate: null,
  nComplete: null,
  edgeRate: null,
};

function noneBrief(stage: RealStageId | null): BriefCoreDTO {
  return {
    stage,
    next: null,
    edgeId: null,
    tier: 'None',
    baseline: false,
    partial: false,
    estimate: { ...EMPTY_ESTIMATE },
    items: [],
    commonSignals: [],
    exampleKeys: [],
    note: stage === null ? NOTE_NO_STAGE : NOTE_ALREADY_DONE,
  };
}

interface Fraction {
  k: number;
  n: number;
}

/** Exact tier from an estimate fraction a/b and the edge fraction k/n (all non-negative integers, b, n > 0). */
export function tierFor(estimate: Fraction, edge: Fraction): RiskTier {
  const { k: a, n: b } = estimate;
  const { k, n } = edge;
  // est ≥ 0.40 ⇔ 5a ≥ 2b ;  est ≥ 1.5·k/n ⇔ 2·n·a ≥ 3·k·b
  if (5 * a >= 2 * b && 2 * n * a >= 3 * k * b) return 'High';
  // est ≥ 0.20 ⇔ 5a ≥ b ;  est ≥ 1.2·k/n ⇔ 5·n·a ≥ 6·k·b
  if (5 * a >= b && 5 * n * a >= 6 * k * b) return 'Medium';
  return 'Low';
}

function itemsFor(
  featureIds: readonly FeatureId[],
  learned: ReadonlyMap<FeatureId, LearnedItem>,
  present: number,
  detect: number,
): BriefItemDTO[] {
  const rows = featureIds.map((feature) => {
    const detectable = hasFeature(detect, feature);
    const item: BriefItemDTO = {
      feature,
      label: FEATURE_LABELS[feature],
      present: detectable ? hasFeature(present, feature) : null,
      evidence: learned.get(feature)?.evidence ?? BASELINE_EVIDENCE,
    };
    return item;
  });
  // missing first, then present, then undetectable; stable within each group (checklist order)
  const rank = (i: BriefItemDTO): number => (i.present === false ? 0 : i.present === true ? 1 : 2);
  return rows
    .map((row, idx) => ({ row, idx }))
    .sort((a, b) => rank(a.row) - rank(b.row) || a.idx - b.idx)
    .map((x) => x.row);
}

function buildNote(
  from: RealStageId,
  to: StageId,
  items: readonly BriefItemDTO[],
  tier: RiskTier,
  baseline: boolean,
): string {
  return handoffNote({
    fromLabel: STAGE_LABELS[from],
    toLabel: STAGE_LABELS[to],
    missing: items.filter((i) => i.present === false).map((i) => i.label),
    present: items.filter((i) => i.present === true).map((i) => i.label),
    tier,
    baseline,
  });
}

export function buildBrief(input: BriefInput): { brief: BriefCoreDTO; exampleIssueIds: string[] } {
  const stage = input.currentStage;
  if (stage === null || stage === 'done') return { brief: noneBrief(stage), exampleIssueIds: [] };

  const target = input.target ?? 'next';
  const to: StageId | null = target === 'agent' ? 'agent' : nextStageOf(stage);
  if (to === null) return { brief: noneBrief(stage), exampleIssueIds: [] };
  const edge: EdgeId = edgeId(stage, to);

  // The agent edge only carries learned claims when it is enabled for the project (settings or enough history).
  const useDigest = input.digest !== null && (target === 'next' || input.agentEdgeEnabled);
  const digestEdge: GuardEdgeDigest | undefined = useDigest ? input.digest?.edges[edge] : undefined;
  const partial = input.digest === null;
  const enoughHistory = digestEdge !== undefined && digestEdge.n >= CONSTANTS.MIN_SUPPORT;

  if (digestEdge === undefined || !enoughHistory || digestEdge.checklist.baseline) {
    return baselineBrief({ stage, to, edge, input, digestEdge, enoughHistory, partial });
  }
  return learnedBrief({ stage, to, edge, input, digestEdge });
}

interface Ctx {
  stage: RealStageId;
  to: StageId;
  edge: EdgeId;
  input: BriefInput;
}

function baselineBrief(
  ctx: Ctx & {
    digestEdge: GuardEdgeDigest | undefined;
    enoughHistory: boolean;
    partial: boolean;
  },
): { brief: BriefCoreDTO; exampleIssueIds: string[] } {
  const { stage, to, edge, input, digestEdge, enoughHistory, partial } = ctx;
  const checklist: EdgeChecklist | undefined = digestEdge?.checklist;
  const features =
    checklist !== undefined && checklist.baselineFeatures.length > 0
      ? checklist.baselineFeatures
      : baselineFeaturesFor(to);
  const items = itemsFor(features, new Map(), input.present, input.detect);
  const brief: BriefCoreDTO = {
    stage,
    next: to,
    edgeId: edge,
    tier: 'Baseline',
    baseline: true,
    partial,
    estimate: {
      ...EMPTY_ESTIMATE,
      // Context only, and only when there is enough history for the rate to mean something.
      edgeRate: digestEdge !== undefined && enoughHistory ? digestEdge.rate : null,
    },
    items,
    commonSignals:
      digestEdge !== undefined && enoughHistory
        ? digestEdge.signals.map((s) => ({
            signal: s.signal,
            label: SIGNAL_LABELS[s.signal],
            rate: s.rate,
          }))
        : [],
    exampleKeys: [],
    note: buildNote(stage, to, items, 'Baseline', true),
  };
  return {
    brief,
    exampleIssueIds:
      digestEdge !== undefined && enoughHistory ? [...digestEdge.exampleIssueIds] : [],
  };
}

function learnedBrief(ctx: Ctx & { digestEdge: GuardEdgeDigest }): {
  brief: BriefCoreDTO;
  exampleIssueIds: string[];
} {
  const { stage, to, edge, input, digestEdge } = ctx;
  const learnedItems = digestEdge.checklist.items;
  const byFeature = new Map<FeatureId, LearnedItem>(learnedItems.map((it) => [it.feature, it]));
  const items = itemsFor(
    learnedItems.map((it) => it.feature),
    byFeature,
    input.present,
    input.detect,
  );

  const missingItems = learnedItems.filter(
    (it) => hasFeature(input.detect, it.feature) && !hasFeature(input.present, it.feature),
  );

  const estimate: BriefEstimateDTO = { ...EMPTY_ESTIMATE, edgeRate: digestEdge.rate };
  let estimateFraction: Fraction | null = null;
  if (missingItems.length > 0) {
    // max over missing items of rateMissing; ties keep the better-ranked (earlier) item. Exact integer compare.
    let top = missingItems[0];
    for (const it of missingItems) {
      if (top !== undefined && compareFractions(it.kM, it.nM, top.kM, top.nM) > 0) top = it;
    }
    if (top !== undefined) {
      estimate.missingRate = top.rateMissing;
      estimate.nMissing = top.nM;
      estimateFraction = { k: top.kM, n: top.nM };
    }
  } else {
    const compliant = digestEdge.checklist.rateCompliant;
    if (compliant !== null) {
      estimate.completeRate = compliant.rate;
      estimate.nComplete = compliant.n;
      estimateFraction = { k: compliant.k, n: compliant.n };
    }
  }

  // No estimate (nothing missing and too few complete handoffs): fall back to the edge rate itself ⇒ 'Low'
  // (est == edge rate can never reach 1.2× / 1.5× the edge rate). Numbers shown stay null: nothing is invented.
  const tier = tierFor(estimateFraction ?? { k: digestEdge.k, n: digestEdge.n }, {
    k: digestEdge.k,
    n: digestEdge.n,
  });

  const brief: BriefCoreDTO = {
    stage,
    next: to,
    edgeId: edge,
    tier,
    baseline: false,
    partial: false,
    estimate,
    items,
    commonSignals: digestEdge.signals.map((s) => ({
      signal: s.signal,
      label: SIGNAL_LABELS[s.signal],
      rate: s.rate,
    })),
    exampleKeys: [],
    note: buildNote(stage, to, items, tier, false),
  };
  return { brief, exampleIssueIds: [...digestEdge.exampleIssueIds] };
}
