/**
 * `JiraPort` over Forge's `requestJira` (read-only: Hindsight NEVER writes to Jira, D-2).
 *
 * Safety properties (each unit-tested):
 *  - Paths are built with Forge's ``route`...` `` tag from VALIDATED parameters only: issue ids `^\d{1,19}$`, issue keys
 *    and project keys by the shared regexes, field names by a strict identifier regex. JQL is assembled from digits
 *    only, so `1) OR (project = X` style injection is rejected before any request is made.
 *  - Every call has an `AbortSignal.timeout(timeoutMs)` AND a race against that signal (a hung SDK promise cannot
 *    outlive the timeout); aborts classify as TRANSIENT.
 *  - Responses are validated with zod (tolerant `looseObject`, see jiraSchemas.ts); drift ⇒ CONTRACT (not retryable).
 *  - Failures are classified once, in jiraErrors.ts. Response bodies are never read on failure and never logged.
 *  - Pagination loops have hard page caps and detect a repeated `nextPageToken` (no infinite loops).
 */
import type {
  JiraCallOptions,
  JiraFailure,
  JiraMeta,
  JiraPort,
  JiraResult,
  LoggerPort,
  PermissionMap,
} from '../../app/ports';
import type { RawComment, RawHistory, RawIssue, RawStatus } from '../../core/raw';
import { ISSUE_KEY_RE, PROJECT_KEY_RE } from '../../shared/vocab';
import { fail, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { z } from 'zod';
import {
  changelogBulkResponseSchema,
  commentsPageSchema,
  fieldListSchema,
  myPermissionsSchema,
  projectStatusesSchema,
  rawIssueSchema,
  resolveKeysResponseSchema,
  searchIdsResponseSchema,
  searchIssuesResponseSchema,
  statusListSchema,
} from './jiraSchemas';
import { classifyHttpFailure, classifyThrown, failure, parseNearLimit } from './jiraErrors';
import type { CallScope } from './jiraErrors';
import { estimatePoints, POINT_COSTS } from './jiraPoints';
import type { PointCost } from './jiraPoints';

// ───────────────────────────── SDK seam (structural; the real `@forge/api` fits) ─────────────────────────────

export interface JiraRouteLike {
  readonly value: string;
}
export interface JiraRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}
export interface JiraResponseLike {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}
export interface JiraRequester {
  requestJira(route: JiraRouteLike, init?: JiraRequestInit): Promise<JiraResponseLike>;
}
export interface JiraSdk {
  /** Forge's `route` tagged template. */
  route(template: TemplateStringsArray, ...parameters: (string | number)[]): JiraRouteLike;
  asApp(): JiraRequester;
  asUser(): JiraRequester;
}

export interface JiraClientLimits {
  /** Max pages followed per paginated operation per id-chunk (default 100). */
  maxPages: number;
  /** Max pages of comments per issue (default 50 ⇒ 5,000 comments). */
  maxCommentPages: number;
}

export interface JiraClientDeps {
  sdk: JiraSdk;
  logger?: LoggerPort;
  /** Epoch-ms source (defaults to `Date.now`); used only for `Retry-After` HTTP-date parsing. */
  now?: () => number;
  /** Builds the per-call timeout signal (defaults to `AbortSignal.timeout`); injectable for deterministic tests. */
  timeoutSignal?: (ms: number) => AbortSignal;
  limits?: Partial<JiraClientLimits>;
}

// ───────────────────────────── Constants & pure helpers ─────────────────────────────

export const DEFAULT_TIMEOUT_MS = 20_000;
export const MAX_TIMEOUT_MS = 900_000;
export const SEARCH_ID_CHUNK = 50;
export const CHANGELOG_ID_CHUNK = 1000;
export const COMMENTS_PAGE_SIZE = 100;
export const DISCOVERY_DEFAULT_PAGE = 1000;
export const DISCOVERY_MAX_PAGE = 5000;
export const MAX_JQL_CHARS = 8000;
export const MAX_FIELDS = 50;
export const DEFAULT_LIMITS: JiraClientLimits = { maxPages: 100, maxCommentPages: 50 };

export const ISSUE_ID_RE = /^\d{1,19}$/;
const FIELD_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function invalidInput(op: string, what: string): JiraFailure {
  return failure('PERMANENT_ITEM', `${op}: invalid ${what}`);
}

/** Numeric-string order (shorter first, then lexicographic) — deterministic and BigInt-free. */
export function compareIssueIds(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** Validates, de-duplicates and orders ids. Rejects anything that is not 1–19 digits (JQL-injection safe). */
export function normaliseIssueIds(
  op: string,
  ids: readonly string[],
): Result<string[], JiraFailure> {
  const out = new Set<string>();
  for (const id of ids) {
    if (typeof id !== 'string' || !ISSUE_ID_RE.test(id)) return fail(invalidInput(op, 'issue id'));
    out.add(id);
  }
  return ok([...out].sort(compareIssueIds));
}

/** `id in (1,2,3)` from already-validated digits. */
export function buildIdInJql(ids: readonly string[]): string {
  return `id in (${ids.join(',')})`;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function validateFields(op: string, fields: readonly string[]): Result<string[], JiraFailure> {
  if (fields.length > MAX_FIELDS) return fail(invalidInput(op, 'field list (too many)'));
  const out = new Set<string>();
  for (const f of fields) {
    if (typeof f !== 'string' || !FIELD_NAME_RE.test(f))
      return fail(invalidInput(op, 'field name'));
    out.add(f);
  }
  return ok(out.size === 0 ? ['id'] : [...out]);
}

/** True for C0 control characters (tab/CR/LF are tolerated unless `strict`). */
export function hasControlChars(value: string, strict = false): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c < 0x20 && (strict || (c !== 0x09 && c !== 0x0a && c !== 0x0d))) return true;
  }
  return false;
}

function validateJql(op: string, jql: string): Result<string, JiraFailure> {
  const trimmed = typeof jql === 'string' ? jql.trim() : '';

  if (trimmed === '' || trimmed.length > MAX_JQL_CHARS || hasControlChars(trimmed)) {
    return fail(invalidInput(op, 'JQL'));
  }
  return ok(trimmed);
}

function normaliseTimeout(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.ceil(ms), MAX_TIMEOUT_MS);
}

class JiraTimeoutError extends Error {
  constructor() {
    super('Jira call timed out');
    this.name = 'TimeoutError';
  }
}

/** Rejects as soon as `signal` aborts, even if the underlying promise never settles. */
function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new JiraTimeoutError());
    };
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err instanceof Error ? err : new Error('Jira call failed'));
      },
    );
  });
}

interface CallSpec {
  op: string;
  scope: CallScope;
  o: JiraCallOptions;
  /** Built lazily so that `route` throwing (path-manipulation guard) is handled. */
  route: () => JiraRouteLike;
  method: 'GET' | 'POST';
  jsonBody?: unknown;
}

interface Exchange {
  body: unknown;
  nearLimit: boolean;
}

/** Accumulates `JiraMeta` over several underlying calls. */
class Meter {
  nearLimit = false;
  pointsEst = 0;
  add(nearLimit: boolean, cost: PointCost, objects: number): void {
    this.nearLimit ||= nearLimit;
    this.pointsEst += estimatePoints(cost, objects);
  }
  meta(): JiraMeta {
    return { nearLimit: this.nearLimit, pointsEst: this.pointsEst };
  }
}

function done<T>(data: T, meter: Meter): JiraResult<T> {
  return ok({ data, meta: meter.meta() });
}

interface SearchPage<Row> {
  issues: Row[];
  nextPageToken?: string | null | undefined;
  isLast?: boolean | null | undefined;
}

function nextCursor(page: {
  nextPageToken?: string | null | undefined;
  isLast?: boolean | null | undefined;
}): string | undefined {
  if (page.isLast === true) return undefined;
  const t = page.nextPageToken;
  return typeof t === 'string' && t !== '' ? t : undefined;
}

// ───────────────────────────── The adapter ─────────────────────────────

export function createJiraClient(deps: JiraClientDeps): JiraPort {
  const { sdk, logger } = deps;
  const now = deps.now ?? ((): number => Date.now());
  const timeoutSignal =
    deps.timeoutSignal ?? ((ms: number): AbortSignal => AbortSignal.timeout(ms));
  const limits: JiraClientLimits = { ...DEFAULT_LIMITS, ...deps.limits };

  async function exchange(spec: CallSpec): Promise<Result<Exchange, JiraFailure>> {
    let route: JiraRouteLike;
    try {
      route = spec.route();
    } catch {
      return fail(invalidInput(spec.op, 'request parameters'));
    }
    const signal = timeoutSignal(normaliseTimeout(spec.o.timeoutMs));
    const init: JiraRequestInit = {
      method: spec.method,
      headers:
        spec.method === 'POST'
          ? { Accept: 'application/json', 'Content-Type': 'application/json' }
          : { Accept: 'application/json' },
      ...(spec.jsonBody !== undefined ? { body: JSON.stringify(spec.jsonBody) } : {}),
      signal,
    };
    const run = async (): Promise<{ res: JiraResponseLike; body: unknown; jsonOk: boolean }> => {
      const requester = spec.o.as === 'user' ? sdk.asUser() : sdk.asApp();
      const res = await requester.requestJira(route, init);
      if (!res.ok) return { res, body: undefined, jsonOk: true };
      try {
        return { res, body: await res.json(), jsonOk: true };
      } catch {
        return { res, body: undefined, jsonOk: false };
      }
    };
    let out: { res: JiraResponseLike; body: unknown; jsonOk: boolean };
    try {
      out = await raceAbort(run(), signal);
    } catch (err) {
      return fail(classifyThrown(spec.op, err, signal.aborted));
    }
    const { res } = out;
    if (!res.ok) {
      return fail(
        classifyHttpFailure({
          op: spec.op,
          scope: spec.scope,
          status: res.status,
          rateLimitReason: res.headers.get('RateLimit-Reason'),
          retryAfter: res.headers.get('Retry-After'),
          rateLimitReset: res.headers.get('X-RateLimit-Reset'),
          nowMs: now(),
        }),
      );
    }
    if (!out.jsonOk) {
      return fail(
        failure('TRANSIENT', `Jira response for ${spec.op} was not valid JSON`, {
          status: res.status,
        }),
      );
    }
    return ok({
      body: out.body,
      nearLimit: parseNearLimit(res.headers.get('X-RateLimit-NearLimit')),
    });
  }

  function parse<S extends z.ZodType>(
    schema: S,
    body: unknown,
    op: string,
  ): Result<z.output<S>, JiraFailure> {
    const r = schema.safeParse(body);
    if (r.success) return ok(r.data);
    const issue = r.error.issues[0];
    logger?.warn('[jira.parse] response failed schema validation', {
      op,
      path: issue ? issue.path.map(String).join('.') : undefined,
      code: issue?.code,
    });
    return fail(failure('CONTRACT', `Jira response for ${op} did not match the expected shape`));
  }

  async function call<S extends z.ZodType>(
    spec: CallSpec,
    schema: S,
  ): Promise<Result<{ parsed: z.output<S>; nearLimit: boolean }, JiraFailure>> {
    const ex = await exchange(spec);
    if (!ex.success) return ex;
    const p = parse(schema, ex.data.body, spec.op);
    return p.success ? ok({ parsed: p.data, nearLimit: ex.data.nearLimit }) : p;
  }

  const search = (
    op: string,
    scope: CallScope,
    o: JiraCallOptions,
    body: Record<string, unknown>,
  ): CallSpec => ({
    op,
    scope,
    o,
    method: 'POST',
    route: () => sdk.route`/rest/api/3/search/jql`,
    jsonBody: body,
  });

  /** Follows `nextPageToken` for one `id in (…)` chunk (Jira may return fewer rows than asked per page). */
  async function searchChunk<Row>(
    op: string,
    schema: z.ZodType<SearchPage<Row>>,
    chunkIds: readonly string[],
    fields: readonly string[],
    o: JiraCallOptions,
    meter: Meter,
  ): Promise<Result<Row[], JiraFailure>> {
    const jql = buildIdInJql(chunkIds);
    const rows: Row[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < limits.maxPages; page += 1) {
      const r = await call(
        search(op, 'bulk', o, {
          jql,
          fields,
          maxResults: SEARCH_ID_CHUNK,
          ...(cursor !== undefined ? { nextPageToken: cursor } : {}),
        }),
        schema,
      );
      if (!r.success) return r;
      rows.push(...r.data.parsed.issues);
      meter.add(r.data.nearLimit, POINT_COSTS.search, r.data.parsed.issues.length);
      cursor = nextCursor(r.data.parsed);
      if (cursor === undefined) return ok(rows);
      if (seenCursors.has(cursor))
        return fail(failure('CONTRACT', `${op}: pagination cursor repeated`));
      seenCursors.add(cursor);
    }
    return fail(failure('CONTRACT', `${op}: pagination cap (${limits.maxPages} pages) exceeded`));
  }

  // ───────────── JiraPort ─────────────

  async function searchIssueIds(
    q: { jql: string; pageToken?: string; maxResults?: number },
    o: JiraCallOptions,
  ): Promise<JiraResult<{ ids: string[]; nextPageToken?: string }>> {
    const op = 'searchIssueIds';
    const jql = validateJql(op, q.jql);
    if (!jql.success) return jql;
    const cursor = q.pageToken;
    if (
      cursor !== undefined &&
      (cursor === '' || cursor.length > 4096 || hasControlChars(cursor, true))
    ) {
      return fail(invalidInput(op, 'page cursor'));
    }
    const requested = q.maxResults ?? DISCOVERY_DEFAULT_PAGE;
    const maxResults = Math.min(
      Math.max(1, Math.floor(Number.isFinite(requested) ? requested : DISCOVERY_DEFAULT_PAGE)),
      DISCOVERY_MAX_PAGE,
    );
    const r = await call(
      search(op, 'discovery', o, {
        jql: jql.data,
        fields: ['id'],
        maxResults,
        ...(cursor !== undefined ? { nextPageToken: cursor } : {}),
      }),
      searchIdsResponseSchema,
    );
    if (!r.success) return r;
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const issue of r.data.parsed.issues) {
      if (!seen.has(issue.id)) {
        seen.add(issue.id);
        ids.push(issue.id);
      }
    }
    const next = nextCursor(r.data.parsed);
    const meter = new Meter();
    meter.add(r.data.nearLimit, POINT_COSTS.search, ids.length);
    return done({ ids, ...(next !== undefined ? { nextPageToken: next } : {}) }, meter);
  }

  async function searchIssues(
    q: { ids: readonly string[]; fields: readonly string[] },
    o: JiraCallOptions,
  ): Promise<JiraResult<{ issues: RawIssue[] }>> {
    const op = 'searchIssues';
    const ids = normaliseIssueIds(op, q.ids);
    if (!ids.success) return ids;
    const fields = validateFields(op, q.fields);
    if (!fields.success) return fields;
    const meter = new Meter();
    const byId = new Map<string, RawIssue>();
    for (const part of chunk(ids.data, SEARCH_ID_CHUNK)) {
      const r = await searchChunk(op, searchIssuesResponseSchema, part, fields.data, o, meter);
      if (!r.success) return r;
      for (const issue of r.data) {
        byId.set(issue.id, { id: issue.id, key: issue.key, fields: issue.fields ?? {} });
      }
    }
    const issues = [...byId.values()].sort((a, b) => compareIssueIds(a.id, b.id));
    return done({ issues }, meter);
  }

  async function fetchChangelogs(
    idsIn: readonly string[],
    o: JiraCallOptions,
  ): Promise<JiraResult<Map<string, RawHistory[]>>> {
    const op = 'fetchChangelogs';
    const ids = normaliseIssueIds(op, idsIn);
    if (!ids.success) return ids;
    const meter = new Meter();
    const out = new Map<string, RawHistory[]>();
    const seenHistory = new Map<string, Set<string>>();
    for (const part of chunk(ids.data, CHANGELOG_ID_CHUNK)) {
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      let finished = false;
      for (let page = 0; page < limits.maxPages && !finished; page += 1) {
        const r = await call(
          {
            op,
            scope: 'bulk',
            o,
            method: 'POST',
            route: () => sdk.route`/rest/api/3/changelog/bulkfetch`,
            jsonBody: {
              issueIdsOrKeys: part,
              ...(cursor !== undefined ? { nextPageToken: cursor } : {}),
            },
          },
          changelogBulkResponseSchema,
        );
        if (!r.success) return r;
        const { parsed, nearLimit } = r.data;
        meter.add(nearLimit, POINT_COSTS.changelogBulk, parsed.issueChangeLogs.length);
        for (const entry of parsed.issueChangeLogs) {
          const list = out.get(entry.issueId) ?? [];
          const seen = seenHistory.get(entry.issueId) ?? new Set<string>();
          for (const h of entry.changeHistories ?? []) {
            if (seen.has(h.id)) continue; // a history repeated across pages
            seen.add(h.id);
            list.push(h);
          }
          out.set(entry.issueId, list);
          seenHistory.set(entry.issueId, seen);
        }
        cursor = nextCursor(parsed);
        if (cursor === undefined) {
          finished = true;
        } else if (seenCursors.has(cursor)) {
          return fail(failure('CONTRACT', `${op}: pagination cursor repeated`));
        } else {
          seenCursors.add(cursor);
        }
      }
      if (!finished) {
        return fail(
          failure('CONTRACT', `${op}: pagination cap (${limits.maxPages} pages) exceeded`),
        );
      }
    }
    return done(out, meter);
  }

  async function fetchComments(
    issueId: string,
    o: JiraCallOptions,
  ): Promise<JiraResult<RawComment[]>> {
    const op = 'fetchComments';
    if (typeof issueId !== 'string' || !ISSUE_ID_RE.test(issueId))
      return fail(invalidInput(op, 'issue id'));
    const meter = new Meter();
    const comments: RawComment[] = [];
    let startAt = 0;
    for (let page = 0; page < limits.maxCommentPages; page += 1) {
      const at = startAt;
      const r = await call(
        {
          op,
          scope: 'item',
          o,
          method: 'GET',
          route: () =>
            sdk.route`/rest/api/3/issue/${issueId}/comment?orderBy=created&maxResults=${COMMENTS_PAGE_SIZE}&startAt=${at}`,
        },
        commentsPageSchema,
      );
      if (!r.success) return r;
      const { parsed, nearLimit } = r.data;
      meter.add(nearLimit, POINT_COSTS.comments, parsed.comments.length);
      comments.push(...parsed.comments);
      startAt += parsed.comments.length;
      const total = parsed.total;
      const exhausted =
        parsed.comments.length === 0 ||
        (typeof total === 'number'
          ? startAt >= total
          : parsed.comments.length < COMMENTS_PAGE_SIZE);
      if (exhausted) return done(comments, meter);
    }
    return fail(
      failure('CONTRACT', `${op}: pagination cap (${limits.maxCommentPages} pages) exceeded`),
    );
  }

  async function metadata<S extends z.ZodType, T>(
    op: string,
    o: JiraCallOptions,
    route: () => JiraRouteLike,
    schema: S,
    map: (parsed: z.output<S>) => T,
  ): Promise<JiraResult<T>> {
    const r = await call({ op, scope: 'project', o, method: 'GET', route }, schema);
    if (!r.success) return r;
    const meter = new Meter();
    meter.add(r.data.nearLimit, POINT_COSTS.metadata, 0);
    return done(map(r.data.parsed), meter);
  }

  const toStatus = (s: {
    id: string;
    name: string;
    statusCategory?: { key?: string | null } | null;
  }): RawStatus => ({
    id: s.id,
    name: s.name,
    ...(s.statusCategory !== undefined ? { statusCategory: s.statusCategory } : {}),
  });

  function getStatuses(o: JiraCallOptions): Promise<JiraResult<RawStatus[]>> {
    return metadata(
      'getStatuses',
      o,
      () => sdk.route`/rest/api/3/status`,
      statusListSchema,
      (l) => l.map(toStatus),
    );
  }

  function getFields(o: JiraCallOptions) {
    return metadata(
      'getFields',
      o,
      () => sdk.route`/rest/api/3/field`,
      fieldListSchema,
      (l) => l,
    );
  }

  async function getProjectStatuses(
    projectKey: string,
    o: JiraCallOptions,
  ): Promise<JiraResult<RawStatus[]>> {
    const op = 'getProjectStatuses';
    if (typeof projectKey !== 'string' || !PROJECT_KEY_RE.test(projectKey)) {
      return fail(invalidInput(op, 'project key'));
    }
    return metadata(
      op,
      o,
      () => sdk.route`/rest/api/3/project/${projectKey}/statuses`,
      projectStatusesSchema,
      (types) => {
        const byId = new Map<string, RawStatus>();
        for (const t of types)
          for (const s of t.statuses) if (!byId.has(s.id)) byId.set(s.id, toStatus(s));
        return [...byId.values()].sort(
          (a, b) => compareIssueIds(a.id, b.id) || (a.name < b.name ? -1 : 1),
        );
      },
    );
  }

  async function getMyPermissions(
    projectKey: string,
    o: JiraCallOptions,
  ): Promise<JiraResult<PermissionMap>> {
    const op = 'getMyPermissions';
    if (typeof projectKey !== 'string' || !PROJECT_KEY_RE.test(projectKey)) {
      return fail(invalidInput(op, 'project key'));
    }
    return metadata(
      op,
      o,
      () =>
        sdk.route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS`,
      myPermissionsSchema,
      (p): PermissionMap => ({
        browse: p.permissions.BROWSE_PROJECTS?.havePermission === true,
        admin: p.permissions.ADMINISTER_PROJECTS?.havePermission === true,
      }),
    );
  }

  async function getIssue(
    issueKey: string,
    fieldsIn: readonly string[],
    o: JiraCallOptions,
  ): Promise<JiraResult<RawIssue | null>> {
    const op = 'getIssue';
    if (typeof issueKey !== 'string' || !ISSUE_KEY_RE.test(issueKey))
      return fail(invalidInput(op, 'issue key'));
    const fields = validateFields(op, fieldsIn);
    if (!fields.success) return fail(fields.error);
    const fieldList = fields.data.join(',');
    const r = await call(
      {
        op,
        scope: 'item',
        o,
        method: 'GET',
        route: () => sdk.route`/rest/api/3/issue/${issueKey}?fields=${fieldList}`,
      },
      rawIssueSchema,
    );
    const meter = new Meter();
    if (!r.success) {
      // Jira answers 404 (and sometimes 403) for issues that do not exist OR the caller cannot see.
      if (r.error.kind === 'PERMANENT_ITEM' && (r.error.status === 404 || r.error.status === 403)) {
        meter.add(false, POINT_COSTS.metadata, 0);
        return done(null, meter);
      }
      return r;
    }
    const issue = r.data.parsed;
    meter.add(r.data.nearLimit, POINT_COSTS.issue, 1);
    return done({ id: issue.id, key: issue.key, fields: issue.fields ?? {} }, meter);
  }

  async function resolveKeys(
    idsIn: readonly string[],
    o: JiraCallOptions,
  ): Promise<JiraResult<{ id: string; key: string }[]>> {
    const op = 'resolveKeys';
    const ids = normaliseIssueIds(op, idsIn);
    if (!ids.success) return ids;
    const meter = new Meter();
    const byId = new Map<string, { id: string; key: string }>();
    for (const part of chunk(ids.data, SEARCH_ID_CHUNK)) {
      // `fields` defaults to (and `["id"]` means) ids only, so `key` is requested explicitly: the OpenAPI describes
      // `id` or `key` as the cheapest field lists. SPIKE S2: confirm on a live site that the bean then carries `key`.
      const r = await searchChunk(op, resolveKeysResponseSchema, part, ['id', 'key'], o, meter);
      if (!r.success) return r;
      for (const row of r.data) byId.set(row.id, { id: row.id, key: row.key });
    }
    return done(
      [...byId.values()].sort((a, b) => compareIssueIds(a.id, b.id)),
      meter,
    );
  }

  return {
    searchIssueIds,
    searchIssues,
    fetchChangelogs,
    fetchComments,
    getStatuses,
    getFields,
    getProjectStatuses,
    getMyPermissions,
    getIssue,
    resolveKeys,
  };
}
