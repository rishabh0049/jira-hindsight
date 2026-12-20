/**
 * Shared vocabulary: stages, signals, features, edge ids and global constants.
 *
 * This file is a dependency-free LEAF (imports nothing). It is consumed by core, app, handlers
 * and the Custom UI bundle, so it must stay tiny, pure and side-effect free.
 * Single source of truth for plan PLAN.md §3 (global constants) and plan/04 §1 (vocabulary).
 */

// ───────────────────────────── Stages ─────────────────────────────

export const REAL_STAGE_IDS = ['define', 'build', 'review', 'verify', 'release', 'done'] as const;
export type RealStageId = (typeof REAL_STAGE_IDS)[number];
/** `agent` is virtual: it only ever appears as a handoff *target* (`<stage>>agent`). */
export type StageId = RealStageId | 'agent';

/** Forward ordering of real stages. `agent` has no order of its own. */
export const STAGE_ORDER: Readonly<Record<RealStageId, number>> = {
  define: 10,
  build: 20,
  review: 30,
  verify: 40,
  release: 50,
  done: 60,
};

export const STAGE_LABELS: Readonly<Record<StageId, string>> = {
  define: 'Define',
  build: 'Build',
  review: 'Review',
  verify: 'Verify',
  release: 'Release',
  done: 'Done',
  agent: 'AI agent',
};

export function isRealStage(v: unknown): v is RealStageId {
  return typeof v === 'string' && (REAL_STAGE_IDS as readonly string[]).includes(v);
}

export function isStage(v: unknown): v is StageId {
  return v === 'agent' || isRealStage(v);
}

// ───────────────────────────── Edges ─────────────────────────────

/** An edge is a (from → to) pair, id `"{from}>{to}"`, e.g. `define>build`, `build>agent`. */
export type EdgeId = `${RealStageId}>${StageId}`;

export function edgeId(from: RealStageId, to: StageId): EdgeId {
  return `${from}>${to}`;
}

/** Parses and validates an edge id. Returns null for anything that is not a legal *forward* edge. */
export function parseEdgeId(value: string): { from: RealStageId; to: StageId } | null {
  const parts = value.split('>');
  if (parts.length !== 2) return null;
  const [from, to] = parts;
  if (!isRealStage(from) || !isStage(to)) return null;
  if (to === 'agent') return from === 'done' ? null : { from, to };
  if (!isRealStage(to)) return null;
  return STAGE_ORDER[to] > STAGE_ORDER[from] ? { from, to } : null;
}

export function isEdgeId(value: unknown): value is EdgeId {
  return typeof value === 'string' && parseEdgeId(value) !== null;
}

export function edgeLabel(id: EdgeId): string {
  const p = parseEdgeId(id);
  return p ? `${STAGE_LABELS[p.from]} → ${STAGE_LABELS[p.to]}` : id;
}

// ───────────────────────────── Signals ─────────────────────────────

export const SIGNALS = ['bounce', 'reopen', 'clarify', 'scope', 'reassign', 'blocked'] as const;
export type Signal = (typeof SIGNALS)[number];

export const SIGNAL_LABELS: Readonly<Record<Signal, string>> = {
  bounce: 'Sent back',
  reopen: 'Reopened',
  clarify: 'Clarification asked',
  scope: 'Scope changed',
  reassign: 'Reassigned',
  blocked: 'Flagged blocked',
};

// ───────────────────────────── Features (learned-checklist candidates) ─────────────────────────────

export const FEATURE_IDS = [
  'description_ok',
  'acceptance_criteria',
  'estimate',
  'component',
  'fix_version',
  'labels',
  'issue_links',
  'attachment',
  'parent_link',
  'assignee_set',
] as const;
export type FeatureId = (typeof FEATURE_IDS)[number];

export const FEATURE_LABELS: Readonly<Record<FeatureId, string>> = {
  description_ok: 'Description (80+ characters)',
  acceptance_criteria: 'Acceptance criteria',
  estimate: 'Estimate',
  component: 'Component',
  fix_version: 'Fix version',
  labels: 'Labels',
  issue_links: 'Linked work items',
  attachment: 'Attachment',
  parent_link: 'Parent / epic link',
  assignee_set: 'Assignee',
};

/** Bit for a feature inside the `present` / `detect` u16 bitmasks (index in FEATURE_IDS). */
export const FEATURE_BIT: Readonly<Record<FeatureId, number>> = Object.freeze(
  Object.fromEntries(FEATURE_IDS.map((f, i) => [f, 1 << i])) as Record<FeatureId, number>,
);

export function hasFeature(mask: number, feature: FeatureId): boolean {
  return (mask & FEATURE_BIT[feature]) !== 0;
}

/** Description length at/above which `description_ok` is considered present. */
export const DESCRIPTION_OK_MIN_LEN = 80;

// ───────────────────────────── Global constants (PLAN.md §3) ─────────────────────────────

export const CONSTANTS = {
  /** Post-handoff observation window (hours). */
  WINDOW_HOURS: 72,
  WINDOW_HOURS_RANGE: [1, 336] as const,
  /** Score >= threshold ⇒ loss event. */
  LOSS_THRESHOLD: 25,
  LOSS_THRESHOLD_RANGE: [5, 60] as const,
  LOOKBACK_DAYS: 90,
  LOOKBACK_DAYS_RANGE: [14, 365] as const,
  /** Min instances per group for lift analysis / min n per arm for comparisons. */
  MIN_SUPPORT: 15,
  /** Benjamini–Hochberg FDR level. */
  FDR_Q: 0.1,
  /** Minimum risk difference for a learned item to be kept. */
  MIN_RISK_DIFFERENCE: 0.1,
  /** Same actor moving ≥N issues within S seconds ⇒ bulk (excluded). */
  BULK_MOVE_N: 20,
  BULK_MOVE_SEC: 60,
  MAX_ISSUES_PER_PROJECT: 25_000,
  CHUNK_SIZE: 50,
  /** Jira points budget per run; pause & resume next hour when exhausted. */
  SYNC_POINT_BUDGET: 15_000,
  SHARDS: 32,
  /** Feature prevalence outside [min,max] ⇒ degenerate (excluded from learning). */
  FEATURE_PREVALENCE_MIN: 0.05,
  FEATURE_PREVALENCE_MAX: 0.95,
  /** Loss-event: closed && !bulk && score >= LOSS_THRESHOLD. */
  MAX_QUESTIONS: 5,
  MAX_HISTORIES: 1000,
  MAX_ENABLED_PROJECTS: 50,
  MAX_RUN_ERRORS: 200,
  MAX_EXAMPLES_STORED: 10,
  MAX_EXAMPLES_SHOWN: 5,
  MAX_REPLAY_EVENTS: 2000,
  /** Weekly trend horizon cap. */
  MAX_TREND_WEEKS: 26,
} as const;

/** Signal weights; max sum = 1.00. clarify/reassign have extra increments (see core/handoff/score.ts). */
export const SIGNAL_WEIGHTS = {
  bounce: 0.35,
  reopen: 0.35,
  clarifyBase: 0.15,
  clarifyPerExtraQuestion: 0.05,
  clarifyCap: 0.25,
  scope: 0.15,
  reassignOne: 0.1,
  reassignMany: 0.15,
  blocked: 0.1,
} as const;

/** Resolutions that mean "work was not really finished": transitions to done with these are excluded. */
export const DEFAULT_EXCLUDED_RESOLUTIONS: readonly string[] = [
  "Won't Do",
  'Duplicate',
  'Cannot Reproduce',
  'Rejected',
  'Declined',
  'Obsolete',
];

export const DEFAULT_ISSUE_TYPES: readonly string[] = ['Story', 'Task', 'Bug', 'Improvement'];

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export const WEEK_MS = 7 * DAY_MS;

// ───────────────────────────── Validation regexes ─────────────────────────────

export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,9}$/;
export const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{1,9}-\d{1,9}$/;
export const STATUS_ID_RE = /^\d{1,18}$/;
export const ACCOUNT_ID_RE = /^[0-9a-zA-Z:-]{5,128}$/;

// ───────────────────────────── Error codes ─────────────────────────────

export const ERROR_CODES = [
  'UNAUTHORIZED',
  'FORBIDDEN',
  'VALIDATION',
  'NOT_FOUND',
  'NOT_SYNCED',
  'CONFLICT',
  'ALREADY_RUNNING',
  'RATE_LIMITED',
  'UPSTREAM',
  'STORAGE_LIMIT',
  'STALE_SNAPSHOT_RETRY',
  'CORRUPT_BLOCK',
  'PROJECT_INACCESSIBLE',
  'CONCURRENT_PUBLISH',
  'PARTIAL',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
