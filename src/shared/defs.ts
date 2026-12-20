/**
 * The typed UI ⇄ backend contract (plan/06 §1). Used with `makeInvoke<Defs>()` on the UI side and
 * `makeResolver<Defs>()` on the backend side. Every function returns `Result<T>`: the UI never sees a throw.
 *
 * DTOs here are the PUBLIC shape. They contain numbers, enums, ids/keys and fixed labels only —
 * never ticket free text, never person identifiers (invariant I-1 / D-9).
 * Dependency-free leaf: only imports from ./vocab and ./result.
 */
import type { AppError, Result } from './result';
import type { EdgeId, FeatureId, RealStageId, Signal, StageId } from './vocab';
import type { SettingsInput } from './schemas';

export type { SettingsInput };
export type Source = 'live' | 'sample';
export type Mode = Source;

export interface SnapshotMeta {
  seq: number;
  computedAt: number;
  source: Source;
}

export interface RateDTO {
  rate: number;
  ci: [number, number] | null;
  n: number;
}

// ───────────── Overview ─────────────

export interface EdgeSummaryDTO {
  id: EdgeId;
  from: RealStageId;
  to: StageId;
  n: number;
  k: number;
  rate: number;
  ci: [number, number] | null;
  meanScore: number;
  volumePerWeek: number;
  /** 1-based hotspot rank among non-low-volume edges (n × meanScore desc); 0 for low-volume edges. */
  rank: number;
  lowVolume: boolean;
}

export interface UnmappedStatusDTO {
  id: string;
  name: string;
  count?: number;
}

export interface OverviewDTO extends SnapshotMeta {
  coverage: { pct: number; analyzed: number; eligible: number };
  degraded: string[];
  stale: boolean;
  /** True when the snapshot was computed with different settings than the current ones. */
  settingsChanged: boolean;
  kpis: {
    overallRate: RateDTO;
    leakiest?: { edgeId: EdgeId; label: string; rate: number };
    handoffs: number;
    pending: number;
  };
  stages: { id: StageId; label: string; order: number }[];
  edges: EdgeSummaryDTO[];
  unmappedStatuses: UnmappedStatusDTO[];
  proof?: ProofDTO;
}

// ───────────── Edge detail ─────────────

export interface LearnedItemDTO {
  feature: FeatureId;
  label: string;
  rateMissing: number;
  ratePresent: number;
  nM: number;
  kM: number;
  nP: number;
  kP: number;
  rr: number;
  rd: number;
  p: number;
  evidence: string;
}

export interface EdgeDetailDTO extends SnapshotMeta {
  edgeId: EdgeId;
  label: string;
  n: number;
  k: number;
  rate: number;
  ci: [number, number] | null;
  meanScore: number;
  signals: { signal: Signal; label: string; rate: number }[];
  learned: LearnedItemDTO[];
  baseline: boolean;
  baselineFeatures: { feature: FeatureId; label: string }[];
  rateCompliant: { rate: number; n: number } | null;
  trend: { recent: { rate: number; n: number }; prior: { rate: number; n: number } } | null;
  /** Permission-filtered (asUser) — never includes issues the viewer cannot browse. ≤5. */
  exampleKeys: string[];
}

// ───────────── Trends & proof ─────────────

export interface WeeklyPointDTO {
  weekStart: number;
  n: number;
  k: number;
  rate: number;
  partial: boolean;
}

export interface ProofArmDTO {
  n: number;
  k: number;
  rate: number;
  ci: [number, number] | null;
}

export interface ProofDTO {
  exposed: ProofArmDTO;
  unexposed: ProofArmDTO;
  /** exposed.rate − unexposed.rate (negative ⇒ exposed arm lost context less often). */
  riskDifference: number;
  riskDifferenceCi: [number, number];
  /** Always 'association': observational, self-selection possible. */
  kind: 'association';
}

export interface TrendsDTO extends SnapshotMeta {
  weeks: number;
  overall: WeeklyPointDTO[];
  byEdge: { edgeId: EdgeId; label: string; points: WeeklyPointDTO[] }[];
  proof: ProofDTO | null;
}

// ───────────── Replay ─────────────

export interface ReplayEventDTO {
  at: number;
  edgeId: EdgeId;
  score: number;
}

export interface ReplayDTO extends SnapshotMeta {
  from: number;
  to: number;
  events: ReplayEventDTO[];
  total: number;
  truncated: boolean;
}

// ───────────── Guard / brief ─────────────

export type RiskTier = 'High' | 'Medium' | 'Low' | 'Baseline' | 'None';

export interface BriefItemDTO {
  feature: FeatureId;
  label: string;
  /** null ⇒ not detectable for this issue/project (e.g. no estimate field). */
  present: boolean | null;
  evidence: string;
}

export interface BriefEstimateDTO {
  missingRate: number | null;
  nMissing: number | null;
  completeRate: number | null;
  nComplete: number | null;
  edgeRate: number | null;
}

/** What core's `buildBrief` produces (no issue key / snapshot — the app layer adds those). */
export interface BriefCoreDTO {
  stage: StageId | null;
  next: StageId | null;
  edgeId: EdgeId | null;
  tier: RiskTier;
  baseline: boolean;
  partial: boolean;
  estimate: BriefEstimateDTO;
  items: BriefItemDTO[];
  commonSignals: { signal: Signal; label: string; rate: number }[];
  exampleKeys: string[];
  /** Deterministic template built from structured facts only. Never contains ticket text. */
  note: string;
}

export interface BriefDTO extends BriefCoreDTO {
  issueKey: string;
  /** Secondary brief for "If you assign this to an AI agent" (no nested agentEdge). */
  agentEdge?: BriefCoreDTO;
  snapshot: SnapshotMeta | null;
}

// ───────────── Settings, runs, bootstrap ─────────────

export interface StatusMappingDTO {
  id: string;
  name: string;
  category: 'new' | 'indeterminate' | 'done';
  stage: RealStageId;
  /** true ⇒ resolved only by category fallback (shown in "unmapped"). */
  unmapped: boolean;
  overridden: boolean;
}

export interface SettingsDTO extends SettingsInput {
  version: number;
  enabled: boolean;
  statuses: StatusMappingDTO[];
  /** Estimated KVS storage in bytes for this project (Settings → "Estimated storage use"). */
  estimatedStorageBytes: number | null;
}

export type RunStatus =
  | 'queued'
  | 'discovering'
  | 'processing'
  | 'paused_rate_limit'
  | 'finalizing'
  | 'completed'
  | 'completed_with_errors'
  | 'failed';

export interface RunDTO {
  runId: string;
  type: 'full' | 'incremental';
  status: RunStatus;
  startedAt: number;
  updatedAt: number;
  issueTotal: number;
  chunkTotal: number;
  chunkDone: number;
  chunkDead: number;
  pointsUsed: number;
  pointBudget: number;
  resumeAt?: number;
  degraded: string[];
  errors: { code: string; count: number }[];
  finalSeq?: number;
}

export interface RunSummaryDTO {
  runId: string;
  status: RunStatus;
  type: 'full' | 'incremental';
  at: number;
  durationMs: number | null;
  coveragePct: number | null;
  pointsUsed: number;
  errorCount: number;
}

export interface ManifestDTO extends SnapshotMeta {
  coverage: { pct: number; analyzed: number; eligible: number };
  degraded: string[];
  stale: boolean;
}

export interface BootstrapDTO {
  projectKey: string;
  perms: { browse: boolean; admin: boolean };
  settings: SettingsDTO;
  manifest: ManifestDTO | null;
  run: RunDTO | null;
  rovo: { available: boolean };
}

// ───────────── The contract ─────────────

// Must stay a `type` alias: bridge/resolver generics constrain it to an index-signature-compatible shape.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type Defs = {
  getBootstrap: (a: { projectKey: string }) => Result<BootstrapDTO>;
  getOverview: (a: {
    projectKey: string;
    ifSeq?: number;
    mode: Mode;
  }) => Result<OverviewDTO | { notModified: true }>;
  getEdgeDetail: (a: { projectKey: string; edgeId: string; mode: Mode }) => Result<EdgeDetailDTO>;
  getTrends: (a: {
    projectKey: string;
    mode: Mode;
    edgeId?: string;
    weeks?: number;
  }) => Result<TrendsDTO>;
  getReplay: (a: { projectKey: string; mode: Mode; days?: number }) => Result<ReplayDTO>;
  getGuardBrief: (a: { issueKey: string }) => Result<BriefDTO>;
  /** Non-blocking, idempotent per issue. */
  markGuardSeen: (a: { issueKey: string; edgeId: string }) => Result<{ ok: true }>;
  /** Admin only. */
  startSync: (a: { projectKey: string }) => Result<{ runId: string }>;
  getSyncStatus: (a: { projectKey: string }) => Result<RunDTO | null>;
  getRunHistory: (a: { projectKey: string }) => Result<RunSummaryDTO[]>;
  /** Admin only. `CONFLICT` on stale version. */
  saveSettings: (a: {
    projectKey: string;
    expectedVersion: number;
    settings: SettingsInput;
  }) => Result<SettingsDTO>;
  /** Admin only. */
  enableProject: (a: { projectKey: string }) => Result<SettingsDTO>;
  /** Admin only. Requires literal 'DELETE'. */
  purgeData: (a: { projectKey: string; confirm: 'DELETE' }) => Result<{ deleted: number }>;
};

export type DefName = keyof Defs;
export type DefArg<K extends DefName> = Parameters<Defs[K]>[0];
export type DefData<K extends DefName> = Defs[K] extends (a: never) => Result<infer T> ? T : never;

/** Wire shape of an error as the UI sees it. */
export type UiError = AppError;
