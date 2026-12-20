/**
 * `FakeJira` — serves a {@link JiraWorld} through `JiraPort` with Jira Cloud's observable behaviour:
 * JQL search with opaque `nextPageToken` paging, bulk changelog, comment caps, per-user permissions and
 * issue-level security, points accounting (`1 + N` per search/bulk call) with an optional hourly quota,
 * and injectable failures (429 quota/burst with `Retry-After`, 5xx, timeouts, per-issue 403, inaccessible
 * project, contract drift). Latency runs on the injected fake clock and becomes a `TRANSIENT` timeout when it
 * exceeds the call's `timeoutMs`. Port methods never throw.
 *
 * `as: 'user'` calls enforce the acting user's permissions (see `setUser`); `as: 'app'` calls see everything
 * except projects marked `inaccessibleProject`.
 *
 * @example
 * const world = new JiraWorld(); world.generate({ seed: 1, issues: 300 });
 * const jira = new FakeJira(world, { clock });
 * jira.rateLimit({ reason: 'jira-quota-global-based', untilMs: clock.now() + 600_000 });
 * const r = await jira.searchIssueIds({ jql: 'project = "PK" ORDER BY id ASC' }, { as: 'app', timeoutMs: 20_000 });
 * jira.calls.searchIssueIds; jira.pointsUsed;
 */
import { createHash } from 'node:crypto';
import type {
  ClockPort,
  JiraCallOptions,
  JiraErrorKind,
  JiraFailure,
  JiraPort,
  JiraResult,
  PermissionMap,
} from '@/app/ports';
import type { RawComment, RawFieldMeta, RawHistory, RawIssue, RawStatus } from '@/core/raw';
import type { Ms } from '@/core/types';
import { fail, ok } from '@/shared/result';
import type { Actor, JiraWorld, WorldIssue } from '../jiraWorld';
import { FakeClock } from './fakeClock';
import { parseJql } from './jql';
import type { JqlOrderField, ParsedJql } from './jql';
import { Rng } from './prng';

export type JiraMethod =
  | 'searchIssueIds'
  | 'searchIssues'
  | 'fetchChangelogs'
  | 'fetchComments'
  | 'getStatuses'
  | 'getFields'
  | 'getProjectStatuses'
  | 'getMyPermissions'
  | 'getIssue'
  | 'resolveKeys';

export const JIRA_METHODS: readonly JiraMethod[] = [
  'searchIssueIds',
  'searchIssues',
  'fetchChangelogs',
  'fetchComments',
  'getStatuses',
  'getFields',
  'getProjectStatuses',
  'getMyPermissions',
  'getIssue',
  'resolveKeys',
];

export type RateLimitReason =
  'jira-quota-global-based' | 'jira-quota-tenant-based' | 'jira-burst-based';

export interface JiraCallContext {
  method: JiraMethod;
  /** 1-based number across all methods. */
  callNumber: number;
  as: 'app' | 'user';
  timeoutMs: number;
  /** Acting accountId for `as: 'user'` calls (`null` = anonymous). */
  user: string | null;
  /** Summarised arguments (ids as counts, JQL text, keys). */
  args: Readonly<Record<string, unknown>>;
}

export interface JiraCallRecord extends JiraCallContext {
  at: Ms;
  ok: boolean;
  kind?: JiraErrorKind;
  points: number;
}

export interface FakeJiraOptions {
  clock?: ClockPort;
  /** Acting user for `as: 'user'` (default `world.people.alice`, a project admin). `null` = anonymous. */
  user?: Actor | string | null;
  /** Max ids per `searchIssueIds` page (default 100). */
  idPageSize?: number;
  /** Comments embedded by `fields=comment` (default 100); beyond that `total > comments.length`. */
  commentCap?: number;
  /** Order of histories inside one issue (default 'asc'); 'desc'/'shuffled' exercise order-independence. */
  historyOrder?: 'asc' | 'desc' | 'shuffled';
  /** Histories per internal bulkfetch page (default 1000). */
  bulkChangelogPageSize?: number;
  /** Max ids accepted by `searchIssues` (default 50). */
  maxSearchIds?: number;
  /** Max ids accepted by `fetchChangelogs` (default 1000). */
  maxChangelogIds?: number;
  /** Hourly points quota (default unlimited). Exhausted ⇒ 429 `jira-quota-global-based` until the top of the hour. */
  pointsQuotaPerHour?: number;
  /** Fraction of the quota at which `meta.nearLimit` turns true (default 0.8). */
  nearLimitRatio?: number;
  seed?: number;
}

export interface InjectionHandle {
  readonly hits: number;
  cancel(): void;
}

export interface RateLimitSpec {
  reason: RateLimitReason;
  /** `Retry-After` seconds (default: seconds until `untilMs`, else 2). */
  retryAfterSec?: number;
  /** Rate limit stays active while the clock is before this instant (also reported as `resetAtMs`). */
  untilMs?: Ms;
  /** …or for this many calls. */
  calls?: number;
  methods?: readonly JiraMethod[];
}

export interface ForbidOptions {
  /** `true` ⇒ any batch call containing the id fails (PERMANENT_ITEM 403) instead of silently omitting it. */
  failBatches?: boolean;
}

interface Injection {
  readonly matches: (ctx: JiraCallContext) => boolean;
  readonly failure: (ctx: JiraCallContext) => JiraFailure;
  remaining: number;
  hits: number;
}

type Exec<T> = { failure: JiraFailure } | { data: T; cost: number };

function failure(
  kind: JiraErrorKind,
  message: string,
  extra: { status?: number; retryAfterSec?: number; resetAtMs?: number } = {},
): JiraFailure {
  return {
    kind,
    message,
    ...(extra.status === undefined ? {} : { status: extra.status }),
    ...(extra.retryAfterSec === undefined ? {} : { retryAfterSec: extra.retryAfterSec }),
    ...(extra.resetAtMs === undefined ? {} : { resetAtMs: extra.resetAtMs }),
  };
}

const HOUR_MS = 3_600_000;

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class FakeJira implements JiraPort {
  readonly world: JiraWorld;
  readonly clock: ClockPort;
  // ── tunables (mutable at any time) ──
  idPageSize: number;
  commentCap: number;
  historyOrder: 'asc' | 'desc' | 'shuffled';
  bulkChangelogPageSize: number;
  maxSearchIds: number;
  maxChangelogIds: number;
  /** Force `meta.nearLimit` (also turns true automatically near the quota). */
  nearLimit = false;

  // ── observability ──
  readonly calls: Record<JiraMethod, number> = Object.fromEntries(
    JIRA_METHODS.map((m) => [m, 0]),
  ) as Record<JiraMethod, number>;
  readonly callLog: JiraCallRecord[] = [];
  readonly pointsByMethod: Record<JiraMethod, number> = Object.fromEntries(
    JIRA_METHODS.map((m) => [m, 0]),
  ) as Record<JiraMethod, number>;
  /** Contract violations committed by the caller (too many ids, bad JQL…): assert `toEqual([])` in sync tests. */
  readonly violations: string[] = [];
  pointsUsed = 0;
  private totalCallCount = 0;

  private actingUser: string | null;
  private quotaPerHour: number;
  private readonly nearLimitRatio: number;
  private hourStart: Ms;
  private pointsWindow = 0;
  private burst:
    { maxCalls: number; windowMs: number; retryAfterSec: number; stamps: Ms[] } | undefined;
  private latencyFn: ((method: JiraMethod) => number) | undefined;
  private readonly injections: Injection[] = [];
  private readonly hooks: ((ctx: JiraCallContext) => void | Promise<void>)[] = [];
  private readonly forbidden = new Map<string, ForbidOptions>();
  private readonly inaccessible = new Set<string>();
  private readonly seed: number;

  constructor(world: JiraWorld, options: FakeJiraOptions = {}) {
    this.world = world;
    this.clock = options.clock ?? new FakeClock();
    this.idPageSize = options.idPageSize ?? 100;
    this.commentCap = options.commentCap ?? 100;
    this.historyOrder = options.historyOrder ?? 'asc';
    this.bulkChangelogPageSize = options.bulkChangelogPageSize ?? 1000;
    this.maxSearchIds = options.maxSearchIds ?? 50;
    this.maxChangelogIds = options.maxChangelogIds ?? 1000;
    this.quotaPerHour = options.pointsQuotaPerHour ?? Number.POSITIVE_INFINITY;
    this.nearLimitRatio = options.nearLimitRatio ?? 0.8;
    this.seed = options.seed ?? 1;
    this.hourStart = Math.floor(this.clock.now() / HOUR_MS) * HOUR_MS;
    const u = options.user === undefined ? world.people.alice : options.user;
    this.actingUser = u === null ? null : typeof u === 'string' ? u : u.accountId;
  }

  // ───────────────────────────── configuration ─────────────────────────────

  /** Switch the identity used by `as: 'user'` calls (`null` ⇒ anonymous). */
  setUser(user: Actor | string | null): void {
    this.actingUser = user === null ? null : typeof user === 'string' ? user : user.accountId;
  }

  get user(): string | null {
    return this.actingUser;
  }

  /** Set (or clear with `Infinity`) the hourly points quota. */
  setQuota(pointsPerHour: number): void {
    this.quotaPerHour = pointsPerHour;
  }

  /** Points consumed in the current clock hour (resets at the top of the hour). */
  get pointsThisHour(): number {
    this.rollHour();
    return this.pointsWindow;
  }

  get totalCalls(): number {
    return this.totalCallCount;
  }

  /** Per-call latency on the fake clock (number or per-method function); 0 disables. */
  latency(ms: number | ((method: JiraMethod) => number)): void {
    this.latencyFn = typeof ms === 'number' ? (): number => ms : ms;
  }

  /** Runs `hook` before every call (before latency/injection). Returns an unsubscribe function. */
  beforeCall(hook: (ctx: JiraCallContext) => void | Promise<void>): () => void {
    this.hooks.push(hook);
    return () => {
      const i = this.hooks.indexOf(hook);
      if (i >= 0) this.hooks.splice(i, 1);
    };
  }

  /** Burst limiter: more than `maxCalls` in any `perMs` window ⇒ 429 `jira-burst-based`. */
  burstLimit(maxCalls: number, perMs: number, retryAfterSec = 1): void {
    this.burst = { maxCalls, windowMs: perMs, retryAfterSec, stamps: [] };
  }

  // ───────────────────────────── failure injection ─────────────────────────────

  /**
   * Returns the proper 429 failure for matching calls while active.
   * @example jira.rateLimit({ reason: 'jira-quota-global-based', untilMs: clock.now() + 3_600_000 });
   */
  rateLimit(spec: RateLimitSpec): InjectionHandle {
    const quota = spec.reason !== 'jira-burst-based';
    const methods = spec.methods;
    let used = 0;
    return this.inject(
      (ctx) => {
        if (methods !== undefined && !methods.includes(ctx.method)) return false;
        if (spec.untilMs !== undefined && this.clock.now() >= spec.untilMs) return false;
        if (spec.calls !== undefined && used >= spec.calls) return false;
        used += 1;
        return true;
      },
      () => {
        const retry =
          spec.retryAfterSec ??
          (spec.untilMs === undefined
            ? 2
            : Math.max(1, Math.ceil((spec.untilMs - this.clock.now()) / 1000)));
        return failure(
          quota ? 'RATE_LIMIT_QUOTA' : 'RATE_LIMIT_BURST',
          `429 Too Many Requests (${spec.reason})`,
          {
            status: 429,
            retryAfterSec: retry,
            ...(spec.untilMs === undefined || !quota ? {} : { resetAtMs: spec.untilMs }),
          },
        );
      },
      Number.POSITIVE_INFINITY,
    );
  }

  /** Each matching call fails with probability `probability` (seeded) as a 5xx `TRANSIENT`. */
  serverErrors(
    probability: number,
    seed = this.seed,
    options: { methods?: readonly JiraMethod[]; status?: number } = {},
  ): InjectionHandle {
    const rng = new Rng(seed);
    return this.inject(
      (ctx) =>
        (options.methods === undefined || options.methods.includes(ctx.method)) &&
        rng.chance(probability),
      () => {
        const status = options.status ?? rng.pick([500, 502, 503, 504]);
        return failure('TRANSIENT', `Jira responded ${String(status)}`, { status });
      },
      Number.POSITIVE_INFINITY,
    );
  }

  /** Each matching call times out (no status) with probability `probability` (seeded). */
  timeouts(
    probability: number,
    seed = this.seed,
    options: { methods?: readonly JiraMethod[] } = {},
  ): InjectionHandle {
    const rng = new Rng(seed ^ 0x5bd1e995);
    return this.inject(
      (ctx) =>
        (options.methods === undefined || options.methods.includes(ctx.method)) &&
        rng.chance(probability),
      (ctx) => failure('TRANSIENT', `Request timed out after ${String(ctx.timeoutMs)}ms`),
      Number.POSITIVE_INFINITY,
    );
  }

  /** The next `times` (default 1) calls of `method` (`'*'` = any) fail with `f`. */
  failNext(method: JiraMethod | '*', f: JiraFailure, times = 1): InjectionHandle {
    return this.inject(
      (ctx) => method === '*' || ctx.method === method,
      () => f,
      times,
    );
  }

  /** Every call matching `predicate` fails with `f` (until cancelled / `times` exhausted). */
  failWhen(
    predicate: (ctx: JiraCallContext) => boolean,
    f: JiraFailure,
    times = Number.POSITIVE_INFINITY,
  ): InjectionHandle {
    return this.inject(predicate, () => f, times);
  }

  /** Per-issue 403: `fetchComments`/`getIssue` → `PERMANENT_ITEM`; batch calls omit it (or fail with `failBatches`). */
  forbidIssue(issueRef: string, options: ForbidOptions = {}): void {
    const issue = this.world.issue(issueRef);
    this.forbidden.set(issue?.id ?? issueRef, options);
  }

  allowIssue(issueRef: string): void {
    const issue = this.world.issue(issueRef);
    this.forbidden.delete(issue?.id ?? issueRef);
  }

  /** The (app/user) cannot read this project: discovery & project reads fail with `PROJECT_INACCESSIBLE`. */
  inaccessibleProject(projectKey: string): void {
    this.inaccessible.add(projectKey);
  }

  restoreProject(projectKey: string): void {
    this.inaccessible.delete(projectKey);
  }

  /** Responses of `method` (`'*'` = all) fail contract validation: `CONTRACT`, not retryable. */
  contractDrift(method: JiraMethod | '*'): InjectionHandle {
    return this.inject(
      (ctx) => method === '*' || ctx.method === method,
      (ctx) => failure('CONTRACT', `Response of ${ctx.method} failed schema validation`),
      Number.POSITIVE_INFINITY,
    );
  }

  /** Remove every injection, forbidden issue, inaccessible project, burst limit and latency. */
  clearFailures(): void {
    this.injections.length = 0;
    this.forbidden.clear();
    this.inaccessible.clear();
    this.burst = undefined;
    this.latencyFn = undefined;
    this.nearLimit = false;
  }

  /** Zero counters/log/points (world and configuration untouched). */
  resetStats(): void {
    for (const m of JIRA_METHODS) {
      this.calls[m] = 0;
      this.pointsByMethod[m] = 0;
    }
    this.callLog.length = 0;
    this.violations.length = 0;
    this.pointsUsed = 0;
    this.pointsWindow = 0;
    this.totalCallCount = 0;
  }

  // ───────────────────────────── JiraPort ─────────────────────────────

  async searchIssueIds(
    q: { jql: string; pageToken?: string; maxResults?: number },
    o: JiraCallOptions,
  ): Promise<JiraResult<{ ids: string[]; nextPageToken?: string }>> {
    return this.call(
      'searchIssueIds',
      o,
      { jql: q.jql, hasPageToken: q.pageToken !== undefined, maxResults: q.maxResults },
      () => {
        const parsed = parseJql(q.jql);
        if (!parsed.ok) {
          this.violations.push(`searchIssueIds: ${parsed.message}`);
          return { failure: failure('PERMANENT_ITEM', parsed.message, { status: 400 }) };
        }
        const query = parsed.value;
        const projectFailure = this.checkProjects(query.projectKeys, o);
        if (projectFailure !== undefined) return { failure: projectFailure };

        const size = Math.min(q.maxResults ?? this.idPageSize, this.idPageSize);
        if (!Number.isInteger(size) || size < 1) {
          return {
            failure: failure('PERMANENT_ITEM', 'maxResults must be a positive integer', {
              status: 400,
            }),
          };
        }
        const ctx = { now: this.clock.now(), status: (id: string) => this.world.statuses.get(id) };
        const sorted = this.world.issues
          .filter((i) => query.matches(i, ctx) && this.visible(i, o))
          .sort((a, b) => this.compare(a, b, query.order));

        let start = 0;
        if (q.pageToken !== undefined) {
          const cursor = this.decodeToken(q.pageToken, q.jql);
          if (cursor === undefined)
            return { failure: failure('PERMANENT_ITEM', 'Invalid nextPageToken', { status: 400 }) };
          start = sorted.findIndex((i) => this.afterCursor(i, cursor, query.order));
          if (start < 0) start = sorted.length;
        }
        const page = sorted.slice(start, start + size);
        const last = page[page.length - 1];
        const hasMore = start + size < sorted.length;
        const data: { ids: string[]; nextPageToken?: string } = { ids: page.map((i) => i.id) };
        if (hasMore && last !== undefined)
          data.nextPageToken = this.encodeToken(last, q.jql, query.order.field);
        return { data, cost: 1 + page.length };
      },
    );
  }

  async searchIssues(
    q: { ids: readonly string[]; fields: readonly string[] },
    o: JiraCallOptions,
  ): Promise<JiraResult<{ issues: RawIssue[] }>> {
    return this.call('searchIssues', o, { ids: q.ids.length, fields: q.fields.join(',') }, () => {
      if (q.ids.length > this.maxSearchIds) {
        this.violations.push(
          `searchIssues: ${String(q.ids.length)} ids exceed the maximum of ${String(this.maxSearchIds)}`,
        );
        return {
          failure: failure('PERMANENT_ITEM', `Too many ids (max ${String(this.maxSearchIds)})`, {
            status: 400,
          }),
        };
      }
      if (q.ids.some((id) => !/^\d+$/.test(id))) {
        this.violations.push('searchIssues: non-numeric id');
        return { failure: failure('PERMANENT_ITEM', 'ids must be numeric', { status: 400 }) };
      }
      const batchFailure = this.forbiddenBatchFailure(q.ids);
      if (batchFailure !== undefined) return { failure: batchFailure };
      const issues = this.pick(q.ids, o).map((i) =>
        this.world.rawIssue(i, q.fields, this.commentCap),
      );
      return { data: { issues }, cost: 1 + issues.length };
    });
  }

  async fetchChangelogs(
    ids: readonly string[],
    o: JiraCallOptions,
  ): Promise<JiraResult<Map<string, RawHistory[]>>> {
    return this.call('fetchChangelogs', o, { ids: ids.length }, () => {
      if (ids.length > this.maxChangelogIds) {
        this.violations.push(
          `fetchChangelogs: ${String(ids.length)} ids exceed the maximum of ${String(this.maxChangelogIds)}`,
        );
        return {
          failure: failure('PERMANENT_ITEM', `Too many ids (max ${String(this.maxChangelogIds)})`, {
            status: 400,
          }),
        };
      }
      const batchFailure = this.forbiddenBatchFailure(ids);
      if (batchFailure !== undefined) return { failure: batchFailure };
      const out = new Map<string, RawHistory[]>();
      let histories = 0;
      for (const issue of this.pick(ids, o)) {
        out.set(issue.id, this.orderHistories(issue, this.world.rawHistories(issue)));
        histories += issue.histories.length;
      }
      const pages = Math.max(1, Math.ceil(histories / this.bulkChangelogPageSize));
      return { data: out, cost: pages + out.size };
    });
  }

  async fetchComments(issueId: string, o: JiraCallOptions): Promise<JiraResult<RawComment[]>> {
    return this.call('fetchComments', o, { issueId }, () => {
      const issue = this.world.issue(issueId);
      if (issue === undefined || !this.visible(issue, o)) {
        return {
          failure: failure(
            'PERMANENT_ITEM',
            'Issue does not exist or you do not have permission to see it.',
            { status: 404 },
          ),
        };
      }
      if (this.forbidden.has(issue.id))
        return { failure: failure('PERMANENT_ITEM', 'Forbidden', { status: 403 }) };
      const comments = this.world.rawComments(issue);
      return { data: comments, cost: 1 + comments.length };
    });
  }

  async getStatuses(o: JiraCallOptions): Promise<JiraResult<RawStatus[]>> {
    return this.call('getStatuses', o, {}, () => {
      const anon = this.anonymousFailure(o);
      if (anon !== undefined) return { failure: anon };
      return { data: this.world.rawStatuses(), cost: 1 };
    });
  }

  async getFields(o: JiraCallOptions): Promise<JiraResult<RawFieldMeta[]>> {
    return this.call('getFields', o, {}, () => {
      const anon = this.anonymousFailure(o);
      if (anon !== undefined) return { failure: anon };
      return { data: cloneJson(this.world.fields), cost: 1 };
    });
  }

  async getProjectStatuses(
    projectKey: string,
    o: JiraCallOptions,
  ): Promise<JiraResult<RawStatus[]>> {
    return this.call('getProjectStatuses', o, { projectKey }, () => {
      const f = this.projectReadFailure(projectKey, o, 404);
      if (f !== undefined) return { failure: f };
      const project = this.world.projects.get(projectKey);
      return { data: this.world.rawStatuses(project?.statusIds), cost: 1 };
    });
  }

  async getMyPermissions(
    projectKey: string,
    o: JiraCallOptions,
  ): Promise<JiraResult<PermissionMap>> {
    return this.call('getMyPermissions', o, { projectKey }, () => {
      if (!this.world.projects.has(projectKey)) {
        return {
          failure: failure(
            'PROJECT_INACCESSIBLE',
            `No project could be found with key '${projectKey}'.`,
            { status: 404 },
          ),
        };
      }
      if (this.inaccessible.has(projectKey)) {
        return {
          failure: failure('PROJECT_INACCESSIBLE', 'The app cannot access this project.', {
            status: 403,
          }),
        };
      }
      if (o.as === 'app') return { data: { browse: true, admin: false }, cost: 1 };
      return {
        data: {
          browse: this.world.canBrowse(this.actingUser, projectKey),
          admin: this.world.canAdmin(this.actingUser, projectKey),
        },
        cost: 1,
      };
    });
  }

  async getIssue(
    issueKey: string,
    fields: readonly string[],
    o: JiraCallOptions,
  ): Promise<JiraResult<RawIssue | null>> {
    return this.call('getIssue', o, { issueKey, fields: fields.join(',') }, () => {
      const issue = this.world.issue(issueKey);
      if (issue === undefined || !this.visible(issue, o)) return { data: null, cost: 1 };
      if (this.forbidden.has(issue.id))
        return { failure: failure('PERMANENT_ITEM', 'Forbidden', { status: 403 }) };
      return { data: this.world.rawIssue(issue, fields, this.commentCap), cost: 2 };
    });
  }

  async resolveKeys(
    ids: readonly string[],
    o: JiraCallOptions,
  ): Promise<JiraResult<{ id: string; key: string }[]>> {
    return this.call('resolveKeys', o, { ids: ids.length }, () => {
      if (ids.length > this.maxSearchIds) {
        this.violations.push(
          `resolveKeys: ${String(ids.length)} ids exceed the maximum of ${String(this.maxSearchIds)}`,
        );
        return {
          failure: failure('PERMANENT_ITEM', `Too many ids (max ${String(this.maxSearchIds)})`, {
            status: 400,
          }),
        };
      }
      const resolved: { id: string; key: string }[] = [];
      for (const id of ids) {
        const issue = this.world.issue(id);
        if (issue !== undefined && this.visible(issue, o) && !this.forbidden.has(issue.id))
          resolved.push({ id: issue.id, key: issue.key });
      }
      return { data: resolved, cost: 1 + resolved.length };
    });
  }

  // ───────────────────────────── internals ─────────────────────────────

  private inject(
    matches: Injection['matches'],
    f: Injection['failure'],
    times: number,
  ): InjectionHandle {
    const injection: Injection = { matches, failure: f, remaining: times, hits: 0 };
    this.injections.push(injection);
    return {
      get hits() {
        return injection.hits;
      },
      cancel: () => {
        const i = this.injections.indexOf(injection);
        if (i >= 0) this.injections.splice(i, 1);
      },
    };
  }

  private rollHour(): void {
    const start = Math.floor(this.clock.now() / HOUR_MS) * HOUR_MS;
    if (start !== this.hourStart) {
      this.hourStart = start;
      this.pointsWindow = 0;
    }
  }

  private visible(issue: WorldIssue, o: JiraCallOptions): boolean {
    if (this.inaccessible.has(issue.projectKey)) return false;
    if (o.as === 'app') return true;
    return this.world.canSee(issue, this.actingUser);
  }

  /** Visible, non-forbidden issues for the given ids, ascending by numeric id. */
  private pick(ids: readonly string[], o: JiraCallOptions): WorldIssue[] {
    const seen = new Set<string>();
    const out: WorldIssue[] = [];
    for (const id of ids) {
      const issue = this.world.issue(id);
      if (issue === undefined || seen.has(issue.id)) continue;
      seen.add(issue.id);
      if (this.visible(issue, o) && !this.forbidden.has(issue.id)) out.push(issue);
    }
    return out.sort((a, b) => Number(a.id) - Number(b.id));
  }

  private forbiddenBatchFailure(ids: readonly string[]): JiraFailure | undefined {
    for (const id of ids) {
      const opts = this.forbidden.get(id);
      if (opts?.failBatches === true)
        return failure('PERMANENT_ITEM', `Issue ${id} is forbidden`, { status: 403 });
    }
    return undefined;
  }

  private orderHistories(issue: WorldIssue, histories: RawHistory[]): RawHistory[] {
    if (this.historyOrder === 'desc') return [...histories].reverse();
    if (this.historyOrder === 'shuffled')
      return new Rng(this.seed ^ Number(issue.id)).shuffle(histories);
    return histories;
  }

  private anonymousFailure(o: JiraCallOptions): JiraFailure | undefined {
    if (
      o.as === 'user' &&
      this.actingUser === null &&
      this.world.grantOf(null).browse.length === 0
    ) {
      return failure('PROJECT_INACCESSIBLE', 'Authentication required', { status: 401 });
    }
    return undefined;
  }

  private projectReadFailure(
    projectKey: string,
    o: JiraCallOptions,
    deniedStatus: number,
  ): JiraFailure | undefined {
    if (!this.world.projects.has(projectKey)) {
      return failure(
        'PROJECT_INACCESSIBLE',
        `No project could be found with key '${projectKey}'.`,
        { status: 404 },
      );
    }
    if (this.inaccessible.has(projectKey)) {
      return failure(
        'PROJECT_INACCESSIBLE',
        'The app does not have permission to access this project.',
        { status: 403 },
      );
    }
    if (o.as === 'user' && !this.world.canBrowse(this.actingUser, projectKey)) {
      return this.actingUser === null
        ? failure('PROJECT_INACCESSIBLE', 'Authentication required', { status: 401 })
        : failure(
            'PROJECT_INACCESSIBLE',
            `The value '${projectKey}' does not exist for the field 'project'.`,
            { status: deniedStatus },
          );
    }
    return undefined;
  }

  private checkProjects(
    keys: readonly string[] | undefined,
    o: JiraCallOptions,
  ): JiraFailure | undefined {
    if (keys === undefined) return this.anonymousFailure(o);
    for (const key of keys) {
      const f = this.projectReadFailure(key, o, 400);
      if (f !== undefined) return f;
    }
    return undefined;
  }

  // ── keyset pagination ──

  private sortValue(issue: WorldIssue, field: JqlOrderField): number | string {
    switch (field) {
      case 'id':
        return Number(issue.id);
      case 'created':
        return issue.created;
      case 'updated':
        return issue.updated;
      case 'key':
        return `${issue.projectKey}:${issue.key.slice(issue.projectKey.length + 1).padStart(12, '0')}`;
    }
  }

  private compare(a: WorldIssue, b: WorldIssue, order: ParsedJql['order']): number {
    const va = this.sortValue(a, order.field);
    const vb = this.sortValue(b, order.field);
    let c = va < vb ? -1 : va > vb ? 1 : 0;
    if (c === 0) c = Number(a.id) - Number(b.id);
    return order.dir === 'asc' ? c : -c;
  }

  private tokenHash(jql: string): string {
    return createHash('sha1').update(jql).digest('hex').slice(0, 8);
  }

  private encodeToken(last: WorldIssue, jql: string, field: JqlOrderField): string {
    const payload = { v: this.sortValue(last, field), i: last.id, h: this.tokenHash(jql) };
    return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  }

  private decodeToken(token: string, jql: string): { v: number | string; i: string } | undefined {
    try {
      const raw = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as {
        v?: unknown;
        i?: unknown;
        h?: unknown;
      };
      if (raw.h !== this.tokenHash(jql) || typeof raw.i !== 'string') return undefined;
      if (typeof raw.v !== 'number' && typeof raw.v !== 'string') return undefined;
      return { v: raw.v, i: raw.i };
    } catch {
      return undefined;
    }
  }

  private afterCursor(
    issue: WorldIssue,
    cursor: { v: number | string; i: string },
    order: ParsedJql['order'],
  ): boolean {
    const v = this.sortValue(issue, order.field);
    let c = v < cursor.v ? -1 : v > cursor.v ? 1 : 0;
    if (c === 0) c = Number(issue.id) - Number(cursor.i);
    return order.dir === 'asc' ? c > 0 : c < 0;
  }

  // ── call pipeline ──

  private async call<T>(
    method: JiraMethod,
    o: JiraCallOptions,
    args: Readonly<Record<string, unknown>>,
    exec: () => Exec<T>,
  ): Promise<JiraResult<T>> {
    this.totalCallCount += 1;
    this.calls[method] += 1;
    const ctx: JiraCallContext = {
      method,
      callNumber: this.totalCallCount,
      as: o.as,
      timeoutMs: o.timeoutMs,
      user: o.as === 'user' ? this.actingUser : null,
      args,
    };
    const finish = (result: JiraResult<T>, points: number): JiraResult<T> => {
      this.callLog.push({
        ...ctx,
        at: this.clock.now(),
        ok: result.success,
        points,
        ...(result.success ? {} : { kind: result.error.kind }),
      });
      return result;
    };

    try {
      for (const hook of [...this.hooks]) await hook(ctx);

      const latencyMs = this.latencyFn?.(method) ?? 0;
      if (latencyMs > 0) {
        if (latencyMs > o.timeoutMs) {
          await this.clock.sleep(Math.max(0, o.timeoutMs));
          return finish(
            fail(failure('TRANSIENT', `Request timed out after ${String(o.timeoutMs)}ms`)),
            0,
          );
        }
        await this.clock.sleep(latencyMs);
      } else {
        await Promise.resolve();
      }

      for (const inj of [...this.injections]) {
        if (inj.remaining <= 0 || !inj.matches(ctx)) continue;
        inj.remaining -= 1;
        inj.hits += 1;
        return finish(fail(inj.failure(ctx)), 0);
      }

      const now = this.clock.now();
      if (this.burst !== undefined) {
        const b = this.burst;
        while (b.stamps.length > 0 && (b.stamps[0] ?? now) <= now - b.windowMs) b.stamps.shift();
        if (b.stamps.length >= b.maxCalls) {
          return finish(
            fail(
              failure('RATE_LIMIT_BURST', 'Rate limit exceeded (jira-burst-based)', {
                status: 429,
                retryAfterSec: b.retryAfterSec,
              }),
            ),
            0,
          );
        }
        b.stamps.push(now);
      }

      this.rollHour();
      if (this.pointsWindow >= this.quotaPerHour) {
        const resetAtMs = this.hourStart + HOUR_MS;
        return finish(
          fail(
            failure('RATE_LIMIT_QUOTA', 'Rate limit exceeded (jira-quota-global-based)', {
              status: 429,
              retryAfterSec: Math.max(1, Math.ceil((resetAtMs - now) / 1000)),
              resetAtMs,
            }),
          ),
          0,
        );
      }

      const result = exec();
      if ('failure' in result) return finish(fail(result.failure), 0);

      this.pointsUsed += result.cost;
      this.pointsWindow += result.cost;
      this.pointsByMethod[method] += result.cost;
      const near =
        this.nearLimit ||
        (Number.isFinite(this.quotaPerHour) &&
          this.pointsWindow >= this.quotaPerHour * this.nearLimitRatio);
      return finish(
        ok({ data: result.data, meta: { nearLimit: near, pointsEst: result.cost } }),
        result.cost,
      );
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      this.violations.push(`FakeJira internal error in ${method}: ${message}`);
      return finish(fail(failure('CONTRACT', `FakeJira internal error: ${message}`)), 0);
    }
  }
}
