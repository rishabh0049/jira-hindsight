/**
 * Core domain model (plan/04 §1). PURE types — no I/O, no clock, no randomness.
 *
 * Ownership: this is the shared contract between normalisation → detection → scoring → aggregation → app.
 * Changes must be ADDITIVE and typecheck everywhere. Never put free text on these types (privacy invariant D-9/I-1):
 * the only strings allowed are ids, `key`, issue-type name, a resolution token, and status ids.
 */
import { edgeId } from '../shared/vocab';
import type { EdgeId, FeatureId, RealStageId, Signal, StageId } from '../shared/vocab';

export type { EdgeId, FeatureId, RealStageId, Signal, StageId };

export type Ms = number;
export type Brand<T, B extends string> = T & { readonly __brand: B };
/** Jira numeric issue id, as a string. */
export type IssueId = Brand<string, 'IssueId'>;
export type ProjectKey = Brand<string, 'ProjectKey'>;
/** HMAC(accountId, installSalt) truncated to 8 bytes hex. In-memory / 7-day chunk TTL only; NEVER in published blocks. */
export type ActorTok = Brand<string, 'ActorTok'>;

export const asIssueId = (v: string): IssueId => v as IssueId;
export const asProjectKey = (v: string): ProjectKey => v as ProjectKey;
export const asActorTok = (v: string): ActorTok => v as ActorTok;

// ───────────────────────── Statuses, settings, stage mapping ─────────────────────────

export type StatusCategory = 'new' | 'indeterminate' | 'done';

export interface StatusInfo {
  id: string;
  name: string;
  category: StatusCategory;
}

export interface ProjectSettings {
  /** Optimistic-concurrency version; incremented on every save. */
  version: number;
  enabled: boolean;
  /** statusId → stage. Wins over default rules. */
  statusOverrides: Readonly<Record<string, RealStageId>>;
  windowHours: number;
  lossThreshold: number;
  lookbackDays: number;
  /** Issue type names included in analysis. */
  issueTypes: readonly string[];
  /** Jira accountIds of AI agents (admin-maintained; supplements `accountType === 'app'`). */
  agentAccountIds: readonly string[];
  /** Extra "clarification" lexicon terms (already validated: letters/digits/space/'/-). */
  extraLexicon: readonly string[];
  /** Resolutions (case-insensitive) that make a transition to `done` NOT a handoff. */
  excludedResolutions: readonly string[];
  sampleMode: boolean;
}

/** Result of mapping a Jira status id to a stage. `null` ⇒ id unknown to the catalogue and no fallback possible. */
export type StageResolver = (statusId: string) => RealStageId | null;

// ───────────────────────── Normalised issue (output of changelog/normalize.ts) ─────────────────────────

export interface StatusEvent {
  at: Ms;
  /** Numeric history id (tie-break after `at`). */
  hid: number;
  actor: ActorTok;
  fromId: string;
  toId: string;
  /** Resolution name in effect right after this transition (null/undefined ⇒ none). Token only. */
  resolutionAfter?: string | null;
}

export interface AssigneeEvent {
  at: Ms;
  hid: number;
  actor: ActorTok;
  /** New assignee token, or null when unassigned. */
  toId: ActorTok | null;
  toIsAgent: boolean;
}

export interface ScopeEvent {
  at: Ms;
  hid: number;
  kind: 'description' | 'ac' | 'summary';
  fromLen: number;
  toLen: number;
}

export interface FlagEvent {
  at: Ms;
  hid: number;
  set: boolean;
}

export interface CommentSig {
  at: Ms;
  author: ActorTok;
  authorType: 'atlassian' | 'app' | 'customer' | 'unknown';
  /** Counted questions (0..MAX_QUESTIONS) — the text itself is discarded. */
  questions: number;
  isAgentAuthor: boolean;
}

// ----- Feature timelines (plan/04 §4). `undefined` in NormIssue.features ⇒ not detectable. -----

/** Length timeline (description or AC field). `hasAC` is the "looks like acceptance criteria" regex flag. */
export interface LenEvent {
  at: Ms;
  hid: number;
  fromLen: number;
  toLen: number;
  fromHasAC: boolean;
  toHasAC: boolean;
}
export interface LenTimeline {
  kind: 'len';
  current: { len: number; hasAC: boolean };
  events: LenEvent[];
}

/** Acceptance criteria = AC custom field (if the project has one) OR description-has-AC. */
export interface AcTimeline {
  kind: 'ac';
  /** AC custom field timeline when such a field exists on this site/project. */
  field?: LenTimeline;
  description: LenTimeline;
}

/** Count timeline for multi-value fields: delta = (#added − #removed) at the event. */
export interface CountEvent {
  at: Ms;
  hid: number;
  delta: number;
}
export interface CountTimeline {
  kind: 'count';
  current: number;
  events: CountEvent[];
}

/** Set/unset timeline (assignee, estimate, parent). */
export interface PresenceEvent {
  at: Ms;
  hid: number;
  fromSet: boolean;
  toSet: boolean;
}
export interface PresenceTimeline {
  kind: 'presence';
  current: boolean;
  events: PresenceEvent[];
}

export type FeatureTimeline = LenTimeline | AcTimeline | CountTimeline | PresenceTimeline;

export interface NormIssue {
  id: IssueId;
  /** Business identifier, e.g. "PROJ-123". Not personal data. */
  key: string;
  typeName: string;
  createdAt: Ms;
  /** Issue moved between projects: pre-move handoffs are excluded. */
  moved: boolean;
  /** More than MAX_HISTORIES histories: only the newest were processed. */
  truncated: boolean;
  statusEvents: StatusEvent[];
  assigneeEvents: AssigneeEvent[];
  scopeEvents: ScopeEvent[];
  flagEvents: FlagEvent[];
  comments: CommentSig[];
  features: Partial<Record<FeatureId, FeatureTimeline>>;
  currentStatusId: string;
  initialStatusId: string;
}

// ───────────────────────── Handoff instances ─────────────────────────

/**
 * One handoff (a forward stage move, or an assignment to an AI agent) and its observed outcome.
 * `from` is always a real stage; `to` may be `agent`.
 */
export interface Instance {
  issueId: IssueId;
  at: Ms;
  from: RealStageId;
  to: StageId;
  /** Observation window has closed (so it participates in rates). */
  closed: boolean;
  /** Part of a bulk board cleanup (sticky; excluded from rates/learning/replay). */
  bulk: boolean;
  /** The Guard panel had been shown for this issue before the handoff. */
  exposed: boolean;
  signals: readonly Signal[];
  /** Σ questions (capped) used for the clarify weight. */
  questions: number;
  reassignCount: number;
  /** Integer 0..100. */
  score: number;
  /** Bitmask over FEATURE_IDS: features present at handoff time. */
  present: number;
  /** Bitmask over FEATURE_IDS: features detectable for this issue. */
  detect: number;
  /** Bulk token (chunk-only; stripped before publication). */
  bk?: string;
}

/** Stable identity of an instance across incremental reprocessing (sticky flags are matched on this). */
export function instanceKey(i: Pick<Instance, 'issueId' | 'at' | 'from' | 'to'>): string {
  return `${i.issueId}:${i.at}:${i.from}:${i.to}`;
}

export function edgeOf(i: Pick<Instance, 'from' | 'to'>): EdgeId {
  return edgeId(i.from, i.to);
}

/** A loss event: observation window closed, not a bulk cleanup, score at/above the threshold. */
export function isLossInstance(
  i: Pick<Instance, 'closed' | 'bulk' | 'score'>,
  lossThreshold: number,
): boolean {
  return i.closed && !i.bulk && i.score >= lossThreshold;
}

/** Eligible for rates / learning: closed, not bulk, inside the lookback horizon. */
export function isEligibleInstance(
  i: Pick<Instance, 'closed' | 'bulk' | 'at'>,
  lookbackStart: Ms,
): boolean {
  return i.closed && !i.bulk && i.at >= lookbackStart;
}

// ───────────────────────── Contexts passed into pure functions ─────────────────────────

/** Field catalogue facts needed to read changelogs/fields (from GET /field). */
export interface FieldMap {
  /** Custom field id holding acceptance criteria, if any. */
  acFieldId?: string;
  /** Story-point / estimate field ids (any present & non-null ⇒ estimate set). */
  estimateFieldIds: readonly string[];
  /** Id of the "Flagged" field (usually customfield_10021). */
  flaggedFieldId?: string;
  /** Epic-link legacy field id, if any. */
  epicLinkFieldId?: string;
}

export interface NormalizeContext {
  fields: FieldMap;
  /** accountIds configured as agents (supplements accountType === 'app'). */
  agentAccountIds: ReadonlySet<string>;
  /** accountId → transient token. Injected (HMAC with install salt) so core stays free of crypto. */
  tokenize: (accountId: string) => ActorTok;
  extraLexicon: readonly string[];
  /** Project the sync is analysing (used to detect moved issues). */
  projectKey: string;
}

export interface DetectContext {
  stageOf: StageResolver;
  /** Lower-cased excluded resolution names. */
  excludedResolutions: ReadonlySet<string>;
  /** Observation window in ms (`windowHours × HOUR_MS`). */
  windowMs: Ms;
  now: Ms;
  /** Bulk token function: HMAC(actor, floor(at / (BULK_MOVE_SEC·1000))). Injected. */
  bulkToken: (actor: ActorTok, at: Ms) => string;
  /** Lookback horizon start (instances older than this are dropped by the caller; detect keeps them for window truncation). */
  lookbackStart: Ms;
  /**
   * Feature reconstruction (implemented in core/changelog/reconstruct.ts as `featureMasksAt`). Injected so the
   * handoff module is testable in isolation; the app layer wires the real function.
   */
  masksAt: (issue: NormIssue, at: Ms) => { present: number; detect: number };
}
