/**
 * Mock `@forge/bridge` used by vitest and by the Playwright harness (`vite.harness.config.ts` aliases the real
 * package to this file). Implements exactly what the UI imports: `invoke`, `view.{getContext,theme.enable,refresh}`,
 * `requestJira`, `router`, `events` (+ `makeInvoke` for completeness).
 *
 * Control surfaces
 *  - URL query (harness):  ?surface=guard|project &issueKey=PROJ-12 &projectKey=PROJ &theme=dark|light
 *      &state=loading|error|notSynced|notEnabled|stale|ratelimited|empty|conflict &locale=de-DE &tz=Europe/Berlin
 *      &perms=admin|member &latency=250
 *  - `window.__hindsightMock` (tests / Playwright `page.evaluate`):
 *      setHandler(name, fn) · fail(name | '*', error) · clearFaults() · setState(state) · setPerms(p) ·
 *      setContext(partial) · setLatency(ms) · setJiraHandler(fn) · transform(name, fn) · emitEvent(name) · reset() · calls · jiraCalls · routerCalls
 */
import { SettingsInputSchema } from '@shared/schemas';
import { appError, fail, ok } from '@shared/result';
import type { AppError, Result } from '@shared/result';
import type { DefArg, DefName, Defs, RunDTO, SettingsDTO } from '@shared/defs';
import { ISSUE_KEY_RE } from '@shared/vocab';
import type { ErrorCode } from '@shared/vocab';
import {
  FIXTURE_NOW,
  FIXTURE_SEQ,
  ISSUE_FIXTURES,
  bootstrapFixture,
  briefFixture,
  edgeDetailFixture,
  manifestFixture,
  overviewFixture,
  replayFixture,
  runFixture,
  runHistoryFixture,
  settingsFixture,
  trendsFixture,
} from './fixtures';

export type MockState =
  'loading' | 'error' | 'notSynced' | 'notEnabled' | 'stale' | 'ratelimited' | 'empty' | 'conflict';

const STATES: readonly MockState[] = [
  'loading',
  'error',
  'notSynced',
  'notEnabled',
  'stale',
  'ratelimited',
  'empty',
  'conflict',
];

export interface MockCall {
  name: string;
  arg: unknown;
  at: number;
}

export interface JiraCall {
  path: string;
  init?: unknown;
}

export interface MockContextOverrides {
  surface?: 'project' | 'guard';
  projectKey?: string;
  issueKey?: string;
  locale?: string;
  timezone?: string;
  moduleType?: string;
  /** Make `view.getContext()` reject. */
  failContext?: boolean;
  /** Make `view.theme.enable()` reject. */
  failTheme?: boolean;
}

type AnyHandler = (arg: unknown) => unknown;
type JiraHandler = (path: string, init?: unknown) => Response | Promise<Response>;

export interface HindsightMock {
  readonly FIXTURE_NOW: number;
  readonly calls: readonly MockCall[];
  readonly jiraCalls: readonly JiraCall[];
  readonly routerCalls: readonly { method: string; location: unknown }[];
  readonly refreshCalls: number;
  /** Delivers a bridge event (e.g. `JIRA_ISSUE_CHANGED`) to every `events.on` subscriber. */
  /** Post-processes the `data` of every SUCCESSFUL response of `name` (e.g. to inject hostile or very long strings). */
  transform(name: DefName, fn: (data: never) => unknown): void;
  emitEvent(event: string, payload?: unknown): void;
  /** Number of live `events.on` subscriptions for `event` (unsubscribe removes them). */
  eventSubscribers(event: string): number;
  setHandler<K extends DefName>(
    name: K,
    fn: (arg: DefArg<K>) => ReturnType<Defs[K]> | Promise<ReturnType<Defs[K]>>,
  ): void;
  /** Make `name` (or every function with `'*'`) fail with a Result failure. */
  fail(name: DefName | '*', error: ErrorCode | Partial<AppError>): void;
  /** Make `name` REJECT (simulates a platform/network error). */
  reject(name: DefName | '*', reason?: unknown): void;
  /** Make `name` resolve with a malformed (non-Result) value. */
  malformed(name: DefName | '*', value?: unknown): void;
  clearFaults(): void;
  setState(state: MockState | null): void;
  setPerms(perms: 'admin' | 'member'): void;
  setContext(overrides: MockContextOverrides): void;
  setLatency(ms: number): void;
  setJiraHandler(fn: JiraHandler | null): void;
  /** Re-reads the URL query and clears handlers, faults, calls and in-memory data. */
  reset(): void;
}

declare global {
  interface Window {
    __hindsightMock?: HindsightMock;
  }
}

// ───────────── internal state ─────────────

interface SyncSim {
  step: number;
}

const SYNC_STEPS = [
  { status: 'queued', chunkDone: 0 },
  { status: 'discovering', chunkDone: 0 },
  { status: 'processing', chunkDone: 3 },
  { status: 'processing', chunkDone: 7 },
  { status: 'finalizing', chunkDone: 9 },
] as const;

class MockImpl implements HindsightMock {
  readonly FIXTURE_NOW = FIXTURE_NOW;
  private _calls: MockCall[] = [];
  private _jira: JiraCall[] = [];
  private _router: { method: string; location: unknown }[] = [];
  private _refresh = 0;
  private transforms = new Map<string, (data: unknown) => unknown>();
  private subscribers = new Map<string, Set<(payload?: unknown) => unknown>>();
  private handlers = new Map<string, AnyHandler>();
  private faults = new Map<string, () => unknown>();
  private state: MockState | null = null;
  private perms: 'admin' | 'member' = 'admin';
  private ctx: MockContextOverrides = {};
  private latency = 0;
  private jiraHandler: JiraHandler | null = null;
  private settings: SettingsDTO | null = null;
  private sim: SyncSim | null = null;
  private syncDone = false;

  constructor() {
    this.reset();
  }

  get calls(): readonly MockCall[] {
    return this._calls;
  }
  get jiraCalls(): readonly JiraCall[] {
    return this._jira;
  }
  get routerCalls(): readonly { method: string; location: unknown }[] {
    return this._router;
  }
  get refreshCalls(): number {
    return this._refresh;
  }

  transform(name: DefName, fn: (data: never) => unknown): void {
    this.transforms.set(name, fn as (data: unknown) => unknown);
  }
  emitEvent(event: string, payload?: unknown): void {
    for (const cb of [...(this.subscribers.get(event) ?? [])]) void cb(payload);
  }
  eventSubscribers(event: string): number {
    return this.subscribers.get(event)?.size ?? 0;
  }
  subscribe(event: string, cb: (payload?: unknown) => unknown): { unsubscribe: () => void } {
    const set = this.subscribers.get(event) ?? new Set();
    set.add(cb);
    this.subscribers.set(event, set);
    return {
      unsubscribe: () => {
        set.delete(cb);
      },
    };
  }

  setHandler<K extends DefName>(
    name: K,
    fn: (arg: DefArg<K>) => ReturnType<Defs[K]> | Promise<ReturnType<Defs[K]>>,
  ): void {
    this.handlers.set(name, fn as AnyHandler);
  }

  fail(name: DefName | '*', error: ErrorCode | Partial<AppError>): void {
    const code: ErrorCode = typeof error === 'string' ? error : (error.code ?? 'UPSTREAM');
    const extra = typeof error === 'string' ? {} : error;
    const opts: { retryable?: boolean; details?: Readonly<Record<string, unknown>> } = {};
    if (extra.retryable !== undefined) opts.retryable = extra.retryable;
    if (extra.details !== undefined) opts.details = extra.details;
    this.faults.set(name, () => fail(appError(code, extra.message ?? `mock ${code}`, opts)));
  }

  reject(name: DefName | '*', reason: unknown = new Error('mock network failure')): void {
    this.faults.set(name, () =>
      Promise.reject(reason instanceof Error ? reason : new Error(String(reason))),
    );
  }

  malformed(name: DefName | '*', value: unknown = { unexpected: true }): void {
    this.faults.set(name, () => value);
  }

  clearFaults(): void {
    this.faults.clear();
  }

  setState(state: MockState | null): void {
    this.state = state;
  }
  setPerms(perms: 'admin' | 'member'): void {
    this.perms = perms;
  }
  setContext(overrides: MockContextOverrides): void {
    this.ctx = { ...this.ctx, ...overrides };
  }
  setLatency(ms: number): void {
    this.latency = ms;
  }
  setJiraHandler(fn: JiraHandler | null): void {
    this.jiraHandler = fn;
  }

  reset(): void {
    this._calls = [];
    this._jira = [];
    this._router = [];
    this._refresh = 0;
    this.subscribers.clear();
    this.transforms.clear();
    this.handlers.clear();
    this.faults.clear();
    this.jiraHandler = null;
    this.settings = null;
    this.sim = null;
    this.syncDone = false;
    const q = readQuery();
    const state = q.get('state');
    this.state = STATES.find((s) => s === state) ?? null;
    this.perms = q.get('perms') === 'member' ? 'member' : 'admin';
    const latency = Number(q.get('latency'));
    this.latency = Number.isFinite(latency) && latency > 0 ? latency : 0;
    this.ctx = {};
  }

  // ── bridge surface ──

  async invoke(name: string, arg: unknown): Promise<unknown> {
    this._calls.push({ name, arg, at: this._calls.length });
    if (this.latency > 0) await new Promise((r) => setTimeout(r, this.latency));
    if (this.state === 'loading') return new Promise<never>(() => undefined);
    const fault = this.faults.get(name) ?? this.faults.get('*');
    if (fault) return fault();
    const handler = this.handlers.get(name);
    if (handler) return this.transformed(name, clone(await handler(arg)));
    if (this.state === 'error')
      return fail(appError('UPSTREAM', 'mock upstream failure', { retryable: true }));
    return this.transformed(name, clone(this.defaultHandler(name, arg)));
  }

  private transformed(name: string, result: unknown): unknown {
    const fn = this.transforms.get(name);
    if (fn === undefined || typeof result !== 'object' || result === null) return result;
    const r = result as { success?: unknown; data?: unknown };
    return r.success === true ? { ...r, data: fn(r.data) } : result;
  }

  async requestJira(path: string, init?: unknown): Promise<Response> {
    this._jira.push({ path, init });
    if (this.latency > 0) await new Promise((r) => setTimeout(r, this.latency));
    if (this.jiraHandler) return this.jiraHandler(path, init);
    return defaultJira(path);
  }

  getContext(): Promise<Record<string, unknown>> {
    if (this.ctx.failContext) return Promise.reject(new Error('mock getContext failure'));
    const q = readQuery();
    const surface = this.ctx.surface ?? (q.get('surface') === 'guard' ? 'guard' : 'project');
    const projectKey = this.ctx.projectKey ?? q.get('projectKey') ?? 'PROJ';
    const issueKey = this.ctx.issueKey ?? q.get('issueKey') ?? `${projectKey}-12`;
    const moduleType =
      this.ctx.moduleType ?? (surface === 'guard' ? 'jira:issuePanel' : 'jira:projectPage');
    return Promise.resolve({
      accountId: 'harness-account',
      cloudId: 'harness-cloud',
      environmentId: 'harness-env',
      environmentType: 'DEVELOPMENT',
      localId: 'harness-local',
      moduleKey: surface === 'guard' ? 'hindsight-guard-panel' : 'hindsight-project-page',
      siteUrl: 'https://harness.invalid',
      locale: this.ctx.locale ?? q.get('locale') ?? 'en-US',
      timezone: this.ctx.timezone ?? q.get('tz') ?? 'UTC',
      extension: {
        type: moduleType,
        project: { key: projectKey, id: '10000', type: 'software' },
        issue: { key: issueKey, id: '10100', type: 'Story' },
      },
    });
  }

  enableTheme(): Promise<void> {
    if (this.ctx.failTheme) return Promise.reject(new Error('mock theme failure'));
    const theme = readQuery().get('theme');
    document.documentElement.setAttribute(
      'data-color-mode',
      theme === 'dark' ? 'dark' : theme === 'auto' ? 'auto' : 'light',
    );
    return Promise.resolve();
  }

  refresh(): Promise<void> {
    this._refresh++;
    return Promise.resolve();
  }

  routerCall(method: string, location: unknown): Promise<void> {
    this._router.push({ method, location });
    return Promise.resolve();
  }

  // ── default behaviour for every Defs function ──

  private currentSettings(): SettingsDTO {
    this.settings ??= settingsFixture({ enabled: this.state !== 'notEnabled' });
    return this.settings;
  }

  private activeRun(): RunDTO | null {
    if (this.sim) {
      const step = SYNC_STEPS[Math.min(this.sim.step, SYNC_STEPS.length - 1)];
      if (step) {
        const run = runFixture(step.status, { chunkDone: step.chunkDone, updatedAt: FIXTURE_NOW });
        // Every status/bootstrap read advances the simulation one step; the sync then completes.
        this.sim.step++;
        if (this.sim.step > SYNC_STEPS.length) {
          this.sim = null;
          this.syncDone = true;
        }
        return run;
      }
    }
    return null;
  }

  private runForState(): RunDTO | null {
    const simulated = this.activeRun();
    if (simulated) return simulated;
    if (this.state === 'notSynced' || this.state === 'notEnabled') return null;
    if (this.state === 'ratelimited') return runFixture('paused_rate_limit');
    return this.syncDone
      ? runFixture('completed', {
          runId: 'run-0004',
          finalSeq: FIXTURE_SEQ + 1,
          updatedAt: FIXTURE_NOW,
        })
      : runFixture('completed');
  }

  private notSynced(): Result<never> {
    return fail(appError('NOT_SYNCED', 'This project has not been synced yet.'));
  }

  private requireAdmin(): Result<never> | null {
    return this.perms === 'admin'
      ? null
      : fail(appError('FORBIDDEN', 'Admin permission required.'));
  }

  private defaultHandler(name: string, raw: unknown): unknown {
    const arg = (raw ?? {}) as Record<string, unknown>;
    const mode = arg.mode === 'sample' ? 'sample' : 'live';
    const unsynced = this.state === 'notSynced' || this.state === 'notEnabled';
    const sampleOk = mode === 'sample';
    switch (name as DefName) {
      case 'getBootstrap': {
        const projectKey = str(arg.projectKey, 'PROJ');
        const run = this.runForState();
        const manifest = unsynced
          ? null
          : manifestFixture({
              ...(this.syncDone ? { seq: FIXTURE_SEQ + 1, computedAt: FIXTURE_NOW } : {}),
              ...(this.state === 'stale'
                ? { stale: true, computedAt: FIXTURE_NOW - 52 * 3_600_000 }
                : {}),
              ...(this.state === 'ratelimited' ? { degraded: ['rate_limited'] } : {}),
            });
        return ok({
          ...bootstrapFixture(projectKey, { admin: this.perms === 'admin', run }),
          settings: this.currentSettings(),
          manifest,
          run,
        });
      }
      case 'getOverview': {
        if (!sampleOk && unsynced) return this.notSynced();
        return ok(
          overviewFixture({
            source: mode,
            stale: this.state === 'stale',
            empty: this.state === 'empty',
            ...(this.state === 'ratelimited' ? { degraded: ['rate_limited'] } : {}),
          }),
        );
      }
      case 'getEdgeDetail': {
        if (!sampleOk && unsynced) return this.notSynced();
        const detail = edgeDetailFixture(String(arg.edgeId), mode);
        return detail ? ok(detail) : fail(appError('NOT_FOUND', 'Unknown handoff edge.'));
      }
      case 'getTrends':
        if (!sampleOk && unsynced) return this.notSynced();
        return ok(
          trendsFixture({
            mode,
            edgeId: arg.edgeId as string | undefined,
            weeks: arg.weeks as number | undefined,
            empty: this.state === 'empty',
          }),
        );
      case 'getReplay':
        if (!sampleOk && unsynced) return this.notSynced();
        return ok(
          replayFixture({
            mode,
            days: arg.days as number | undefined,
            empty: this.state === 'empty',
          }),
        );
      case 'getGuardBrief': {
        const issueKey = str(arg.issueKey, '');
        if (!ISSUE_KEY_RE.test(issueKey)) return fail(appError('VALIDATION', 'Invalid issue key.'));
        if (unsynced) return this.notSynced();
        if (this.state === 'empty') return ok(briefFixture('PROJ-5'));
        return ok(briefFixture(issueKey));
      }
      case 'markGuardSeen':
        return ok({ ok: true as const });
      case 'startSync': {
        const denied = this.requireAdmin();
        if (denied) return denied;
        if (this.state === 'ratelimited')
          return fail(
            appError('RATE_LIMITED', 'Rate limited.', { details: { retryAfterSec: 30 } }),
          );
        if (this.sim) return fail(appError('ALREADY_RUNNING', 'A sync is already running.'));
        this.sim = { step: 0 };
        this.syncDone = false;
        return ok({ runId: 'run-0004' });
      }
      case 'getSyncStatus':
        return ok(this.runForState());
      case 'getRunHistory':
        return unsynced ? ok([]) : ok(runHistoryFixture());
      case 'saveSettings': {
        const denied = this.requireAdmin();
        if (denied) return denied;
        const current = this.currentSettings();
        if (this.state === 'conflict' || arg.expectedVersion !== current.version) {
          return fail(
            appError('CONFLICT', 'Settings were changed by someone else.', {
              details: { currentVersion: current.version },
            }),
          );
        }
        const parsed = SettingsInputSchema.safeParse(arg.settings);
        if (!parsed.success) {
          const fieldErrors: Record<string, string[]> = {};
          for (const issue of parsed.error.issues) {
            const field = String(issue.path[0] ?? '_');
            (fieldErrors[field] ??= []).push(issue.message);
          }
          return fail(appError('VALIDATION', 'Invalid settings.', { details: { fieldErrors } }));
        }
        this.settings = { ...current, ...parsed.data, version: current.version + 1 };
        return ok(this.settings);
      }
      case 'enableProject': {
        const denied = this.requireAdmin();
        if (denied) return denied;
        const current = this.currentSettings();
        this.settings = { ...current, enabled: true, version: current.version + 1 };
        if (this.state === 'notEnabled') this.state = 'notSynced';
        return ok(this.settings);
      }
      case 'purgeData': {
        const denied = this.requireAdmin();
        if (denied) return denied;
        if (arg.confirm !== 'DELETE')
          return fail(appError('VALIDATION', 'Type DELETE to confirm.'));
        return ok({ deleted: 1234 });
      }
      default:
        return fail(appError('NOT_FOUND', `Unknown function ${name}`));
    }
  }
}

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function readQuery(): URLSearchParams {
  return new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
}

function clone<T>(value: T): T {
  return value === undefined ? value : structuredClone(value);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function defaultJira(path: string): Response {
  const url = new URL(path, 'https://harness.invalid');
  if (url.pathname.endsWith('/search/jql')) {
    const jql = url.searchParams.get('jql') ?? '';
    const keys = [...jql.matchAll(/[A-Z][A-Z0-9_]+-\d+/g)].map((m) => m[0]);
    const issues = keys.flatMap((key) => {
      const hit = ISSUE_FIXTURES[key];
      return hit
        ? [{ id: key, key, fields: { summary: hit.summary, status: { name: hit.status } } }]
        : [];
    });
    return json({ issues });
  }
  const single = /\/issue\/([A-Z][A-Z0-9_]+-\d+)$/.exec(url.pathname);
  if (single?.[1]) {
    const hit = ISSUE_FIXTURES[single[1]];
    return hit
      ? json({
          id: single[1],
          key: single[1],
          fields: { summary: hit.summary, status: { name: hit.status } },
        })
      : json(
          { errorMessages: ['Issue does not exist or you do not have permission to see it.'] },
          404,
        );
  }
  return json({ errorMessages: ['not found'] }, 404);
}

// ───────────── singleton + @forge/bridge exports ─────────────

let instance: MockImpl | null = null;

export function ensureHindsightMock(): HindsightMock {
  instance ??= new MockImpl();
  if (typeof window !== 'undefined') window.__hindsightMock = instance;
  return instance;
}

const mock = (): MockImpl => {
  ensureHindsightMock();
  if (instance === null) throw new Error('mock not initialised');
  return instance;
};

ensureHindsightMock();

export function invoke(name: string, payload?: unknown): Promise<unknown> {
  return mock().invoke(name, payload);
}

export function makeInvoke(): typeof invoke {
  return invoke;
}

export function requestJira(path: string | { path: string }, init?: unknown): Promise<Response> {
  return mock().requestJira(typeof path === 'string' ? path : path.path, init);
}

export const view = {
  getContext: (): Promise<Record<string, unknown>> => mock().getContext(),
  theme: { enable: (): Promise<void> => mock().enableTheme() },
  refresh: (): Promise<void> => mock().refresh(),
};

export const router = {
  open: (location: unknown): Promise<void> => mock().routerCall('open', location),
  navigate: (location: unknown): Promise<void> => mock().routerCall('navigate', location),
  reload: (): Promise<void> => mock().routerCall('reload', null),
  getUrl: (location: unknown): Promise<URL | null> => {
    void mock().routerCall('getUrl', location);
    return Promise.resolve(null);
  },
};

export const events = {
  on: (
    event: string,
    callback: (payload?: unknown) => unknown,
  ): Promise<{ unsubscribe: () => void }> => Promise.resolve(mock().subscribe(event, callback)),
  emit: (event: string, payload?: unknown): Promise<void> => {
    mock().emitEvent(event, payload);
    return Promise.resolve();
  },
};
