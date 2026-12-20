/**
 * Output types of aggregation (plan/04 §8) — what the finalizer computes from ALL instances and what gets
 * stored as the `agg`, `gd` (guard digest) and `rp` (replay digest) snapshot blocks.
 *
 * Only numbers, enums, ids and fixed labels. Example issues are stored as numeric issue ids and resolved to
 * keys at READ time via an `asUser` Jira search (so hidden issues can never leak).
 */
import type { LearnedItemDTO } from '../../shared/defs';
import type { EdgeId, FeatureId, RealStageId, Signal, StageId } from '../../shared/vocab';
import type { Ms } from '../types';

export type LearnedItem = LearnedItemDTO;

export interface Rate {
  n: number;
  k: number;
  rate: number;
}

export interface RateCi extends Rate {
  ci: [number, number] | null;
}

export interface SignalStat {
  signal: Signal;
  /** Instances in the eligible set that carried this signal. */
  count: number;
  /** count / n of the edge. */
  rate: number;
}

export interface DegenerateFeature {
  feature: FeatureId;
  reason: 'prevalence' | 'support' | 'undetectable';
}

export interface EdgeChecklist {
  /** true ⇒ static baseline list ("Baseline (not learned yet)"), not learned from this site's data. */
  baseline: boolean;
  /** BH-significant items with RD ≥ MIN_RISK_DIFFERENCE, ranked by RD desc, RR desc, feature id. Empty when baseline. */
  items: LearnedItem[];
  /** Features the baseline checklist asks for (only meaningful when `baseline`). */
  baselineFeatures: FeatureId[];
  /** Loss rate among instances where ALL learned items were present (null if none/insufficient). */
  rateCompliant: Rate | null;
  /** Number of features that entered the hypothesis family. */
  tested: number;
  degenerate: DegenerateFeature[];
}

export interface TrendCompare {
  recent: Rate;
  prior: Rate;
}

export interface EdgeAgg extends RateCi {
  id: EdgeId;
  from: RealStageId;
  to: StageId;
  meanScore: number;
  signals: SignalStat[];
  /** Open (not yet closed) non-bulk instances on this edge — excluded from every rate. */
  pending: number;
  volumePerWeek: number;
  /** Last 30 d vs previous 60 d; null when either arm has n < MIN_SUPPORT. */
  trend: TrendCompare | null;
  /** 1-based hotspot rank (n × meanScore desc; tie → rate desc → id asc) among non-low-volume edges; 0 for low-volume. */
  rank: number;
  lowVolume: boolean;
  checklist: EdgeChecklist;
  /** ≤ MAX_EXAMPLES_STORED most recent loss instances (numeric Jira issue ids). */
  exampleIssueIds: string[];
}

export interface OverallAgg extends RateCi {
  meanScore: number;
  pending: number;
  /** Count of eligible (closed, non-bulk, in-lookback) handoffs == n. Kept for DTO clarity. */
  handoffs: number;
}

export interface WeeklyPoint extends Rate {
  /** Monday 00:00 UTC of the bucket, epoch ms. */
  weekStart: Ms;
  /** Window of some instances in this week has not closed yet ⇒ draw hatched, exclude from comparisons. */
  partial: boolean;
}

export interface TrendsAgg {
  overall: WeeklyPoint[];
  byEdge: Record<string, WeeklyPoint[]>;
}

export type ProofArm = RateCi;

export interface ProofAgg {
  /** First time the Guard was ever shown in this project (epoch ms). Instances before it are not compared. */
  installAt: Ms;
  exposed: ProofArm;
  unexposed: ProofArm;
  riskDifference: number;
  riskDifferenceCi: [number, number];
  kind: 'association';
}

export interface AggregateSnapshot {
  v: 1;
  computedAt: Ms;
  windowHours: number;
  lossThreshold: number;
  lookbackDays: number;
  overall: OverallAgg;
  /** Sorted by rank (ranked edges first), then low-volume edges by id. */
  edges: EdgeAgg[];
  trends: TrendsAgg;
  proof: ProofAgg | null;
}

// ───────────────────────── Guard digest (`gd:{PK}:{seq}`, ≤12 KB) ─────────────────────────

export interface GuardEdgeDigest {
  edgeId: EdgeId;
  n: number;
  k: number;
  rate: number;
  checklist: EdgeChecklist;
  /** Top-3 signals by rate. */
  signals: SignalStat[];
  exampleIssueIds: string[];
}

export interface GuardDigest {
  v: 1;
  computedAt: Ms;
  edges: Partial<Record<EdgeId, GuardEdgeDigest>>;
}

// ───────────────────────── Replay digest (`rp:{PK}:{seq}`, ≤60 KB) ─────────────────────────

export interface ReplayEvent {
  at: Ms;
  edge: EdgeId;
  score: number;
}

export interface ReplayDigest {
  v: 1;
  computedAt: Ms;
  /** ≤ MAX_REPLAY_EVENTS most recent non-bulk handoffs, ascending by `at`. */
  events: ReplayEvent[];
  /** Total non-bulk handoffs in lookback before truncation. */
  total: number;
}
