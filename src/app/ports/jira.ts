/**
 * Read-only Jira port. Hindsight NEVER writes to Jira (D-2).
 *
 * `as: 'app'` → sync/scheduler (no user); `as: 'user'` → interactive reads (Jira enforces the viewer's permissions).
 * Adapters validate payloads with zod, classify failures into JiraFailure, and enforce per-call AbortSignal timeouts.
 * Paths are built with Forge's ``route`...` `` template — never string concatenation.
 */
import type { Result } from '../../shared/result';
import type { RawComment, RawFieldMeta, RawHistory, RawIssue, RawStatus } from '../../core/raw';

export type JiraErrorKind =
  /** 429 with RateLimit-Reason jira-quota-*: stop all calls until the hourly reset. */
  | 'RATE_LIMIT_QUOTA'
  /** 429 jira-burst-based: back off (Retry-After + jitter) and retry. */
  | 'RATE_LIMIT_BURST'
  /** 5xx / network / abort-timeout: retry with backoff. */
  | 'TRANSIENT'
  /** 400/403/404 for a single item: skip it, count it, continue. */
  | 'PERMANENT_ITEM'
  /** 401/403/404 on discovery or project-level reads: fail the run with an actionable message. */
  | 'PROJECT_INACCESSIBLE'
  /** Response failed zod validation / unexpected shape (contract drift). Not retryable. */
  | 'CONTRACT';

export interface JiraFailure {
  kind: JiraErrorKind;
  status?: number;
  message: string;
  /** Seconds from `Retry-After` when present. */
  retryAfterSec?: number;
  /** `X-RateLimit-Reset` (ISO) converted to epoch ms, when present. */
  resetAtMs?: number;
}

/** Successful call metadata used by PointMeter/circuit breaker. */
export interface JiraMeta {
  /** `X-RateLimit-NearLimit: true` ⇒ slow down. */
  nearLimit: boolean;
  /** Estimated Jira points consumed (1 base + 1/object for issues; calibrated by spike S8). */
  pointsEst: number;
}

export type JiraResult<T> = Result<{ data: T; meta: JiraMeta }, JiraFailure>;

export interface JiraCallOptions {
  as: 'app' | 'user';
  /** Hard timeout; adapters abort the request when exceeded (10 s UI paths, 20 s sync). */
  timeoutMs: number;
}

export interface PermissionMap {
  browse: boolean;
  admin: boolean;
}

export interface JiraPort {
  /** JQL discovery: ids only, paged by opaque `nextPageToken`. Never persists the token. */
  searchIssueIds(
    q: { jql: string; pageToken?: string; maxResults?: number },
    o: JiraCallOptions,
  ): Promise<JiraResult<{ ids: string[]; nextPageToken?: string }>>;

  /** Fetch fields for up to 50 issue ids (`id in (…)`), including `comment` when requested. Missing/forbidden ids are simply absent. */
  searchIssues(
    q: { ids: readonly string[]; fields: readonly string[] },
    o: JiraCallOptions,
  ): Promise<JiraResult<{ issues: RawIssue[] }>>;

  /** Bulk changelog for ≤ 1000 ids; adapters follow `nextPageToken` internally. Result is keyed by issue id. */
  fetchChangelogs(
    ids: readonly string[],
    o: JiraCallOptions,
  ): Promise<JiraResult<Map<string, RawHistory[]>>>;

  /** Fallback when `fields=comment` is capped/unavailable. */
  fetchComments(issueId: string, o: JiraCallOptions): Promise<JiraResult<RawComment[]>>;

  getStatuses(o: JiraCallOptions): Promise<JiraResult<RawStatus[]>>;
  getFields(o: JiraCallOptions): Promise<JiraResult<RawFieldMeta[]>>;
  /** Statuses used by a project (for the settings mapping table). */
  getProjectStatuses(projectKey: string, o: JiraCallOptions): Promise<JiraResult<RawStatus[]>>;

  /** `GET /mypermissions?projectKey=…&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS` (asUser). */
  getMyPermissions(projectKey: string, o: JiraCallOptions): Promise<JiraResult<PermissionMap>>;

  /** Single issue by key with the given fields (asUser for Guard). `null` data ⇒ not found / not visible. */
  getIssue(
    issueKey: string,
    fields: readonly string[],
    o: JiraCallOptions,
  ): Promise<JiraResult<RawIssue | null>>;

  /** Resolve numeric ids → keys, returning ONLY issues the caller can browse (permission-filtered). */
  resolveKeys(
    ids: readonly string[],
    o: JiraCallOptions,
  ): Promise<JiraResult<{ id: string; key: string }[]>>;
}
