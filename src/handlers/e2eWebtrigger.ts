/**
 * DEV-ONLY web trigger (`e2e-hooks`, plan/06 §5). Active only when the encrypted variable `E2E_TOKEN` is set.
 * Otherwise EVERY route is a 404 (EC-68, SEC-09) and a warning is logged once. With the token set, requests must carry
 * `x-hindsight-e2e: <token>` (constant-time compare, SEC-08) or get 401. Never documented as a product feature.
 */
import { purgeProject } from '../app/data/purge';
import type { AppDeps } from '../app/context';
import { loadSnapshot } from '../app/publish/manifest';
import { enableProject as enableProjectSettings } from '../app/settings/service';
import { startSync } from '../app/sync/orchestrator';
import { isTerminal, loadRun } from '../app/sync/run';
import type { Result } from '../shared/result';
import { PROJECT_KEY_RE } from '../shared/vocab';
import { getDeps, getOffsetClock } from './deps';
import type { OffsetClock } from './e2eClock';

/**
 * Request shape per the Forge web trigger runtime reference (updated 2026-10-13). `path` is the FULL request path
 * INCLUDING the web trigger id (e.g. `/x1/<id>/sync`); `userPath` is only what the caller appended after the id
 * (`/sync`) and is what routing must use. `@forge/api` 8.6.1 `WebTriggerRequest` still omits `userPath`, so this
 * handler types the field itself. Fields are optional so unit tests can omit what they do not exercise.
 * SPIKE S9: official examples still use the v1 (`/x1/…`) path; confirm `userPath` on a live v2 (`/public/…`) URL.
 */
export interface WebTriggerRequest {
  method?: string;
  path?: string;
  /** Path segments after the web trigger id (`""` when none). Routing key; falls back to `path` when absent. */
  userPath?: string;
  headers?: Readonly<Record<string, readonly string[] | undefined>>;
  queryParameters?: Readonly<Record<string, readonly string[] | undefined>>;
  body?: string;
}

export interface WebTriggerResponse {
  statusCode: number;
  statusText?: string;
  headers: Record<string, string[]>;
  body: string;
}

export interface E2eOptions {
  /** Reads the secret at call time (never cached, never logged). */
  token?: () => string | undefined;
  clock?: OffsetClock | undefined;
  pollMs?: number;
  maxWaitMs?: number;
}

export const E2E_HEADER = 'x-hindsight-e2e';
/**
 * Web trigger functions are stopped at 55 s by the platform (limits-invocation); answer 202 well before that so the
 * caller gets a proper response (and polls) instead of a platform timeout.
 */
export const DEFAULT_MAX_WAIT_MS = 45_000;
const MAX_BODY = 10_000;
const KNOWN_ROUTES: ReadonlySet<string> = new Set([
  'POST /sync',
  'GET /snapshot',
  'POST /reset',
  'POST /clock',
  'POST /enable',
]);

function json(statusCode: number, value: unknown): WebTriggerResponse {
  return {
    statusCode,
    headers: { 'Content-Type': ['application/json'] },
    body: JSON.stringify(value),
  };
}

function fromFailure(r: Extract<Result<unknown>, { success: false }>): WebTriggerResponse {
  const status = { VALIDATION: 400, NOT_SYNCED: 404, NOT_FOUND: 404, ALREADY_RUNNING: 409 }[
    r.error.code as string
  ];
  return json(status ?? 500, {
    success: false,
    error: { code: r.error.code, message: r.error.message },
  });
}

function header(req: WebTriggerRequest, name: string): string | undefined {
  for (const [k, v] of Object.entries(req.headers ?? {})) {
    if (k.toLowerCase() === name) return v?.[0];
  }
  return undefined;
}

function parseBody(req: WebTriggerRequest): Record<string, unknown> | undefined {
  if (req.body === undefined || req.body === '') return {};
  if (req.body.length > MAX_BODY) return undefined;
  try {
    const v: unknown = JSON.parse(req.body);
    return typeof v === 'object' && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function projectOf(source: Record<string, unknown>): string | undefined {
  const v = source.projectKey;
  return typeof v === 'string' && PROJECT_KEY_RE.test(v) ? v : undefined;
}

export function createE2eWebtrigger(
  deps: AppDeps,
  opts: E2eOptions = {},
): (req: WebTriggerRequest) => Promise<WebTriggerResponse> {
  const readToken = opts.token ?? ((): string | undefined => process.env.E2E_TOKEN);
  let warned = false;

  async function waitForRun(projectKey: string, runId: string): Promise<WebTriggerResponse> {
    const deadline = deps.clock.now() + (opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS);
    for (;;) {
      const run = await loadRun(deps, projectKey, runId);
      if (run.success && run.data !== undefined && isTerminal(run.data)) {
        return json(200, { runId, status: run.data.status, finalSeq: run.data.finalSeq ?? null });
      }
      if (deps.clock.now() >= deadline) return json(202, { runId, status: 'running' });
      await deps.clock.sleep(opts.pollMs ?? 2000);
    }
  }

  async function route(
    method: string,
    path: string,
    req: WebTriggerRequest,
  ): Promise<WebTriggerResponse> {
    if (method === 'GET' && path === '/health') return json(200, { ok: true });
    if (!KNOWN_ROUTES.has(`${method} ${path}`)) return json(404, { error: 'Not found' });
    const query: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(req.queryParameters ?? {})) query[k] = v?.[0];
    const body = method === 'POST' ? parseBody(req) : {};
    if (body === undefined)
      return json(400, { success: false, error: { code: 'VALIDATION', message: 'Invalid body.' } });
    const projectKey = projectOf(method === 'GET' ? query : body);

    if (method === 'POST' && path === '/clock') {
      const offset = body.offsetMs;
      const ok =
        typeof offset === 'number' && opts.clock !== undefined && (await opts.clock.set(offset));
      return ok
        ? json(200, { offsetMs: offset })
        : json(400, { success: false, error: { code: 'VALIDATION', message: 'Invalid offset.' } });
    }
    if (projectKey === undefined)
      return json(400, {
        success: false,
        error: { code: 'VALIDATION', message: 'projectKey is required.' },
      });

    if (method === 'POST' && path === '/sync') {
      const started = await startSync(deps, { projectKey, trigger: 'manual' });
      return started.success ? waitForRun(projectKey, started.data.runId) : fromFailure(started);
    }
    if (method === 'GET' && path === '/snapshot') {
      const snap = await loadSnapshot(deps, projectKey, { agg: true });
      if (!snap.success) return fromFailure(snap);
      if (snap.data === undefined)
        return json(404, {
          success: false,
          error: { code: 'NOT_SYNCED', message: 'No snapshot.' },
        });
      return json(200, { manifest: snap.data.manifest, agg: snap.data.agg });
    }
    if (method === 'POST' && path === '/enable') {
      const enabled = await enableProjectSettings(deps, projectKey);
      return enabled.success
        ? json(200, { enabled: true, version: enabled.data.version })
        : fromFailure(enabled);
    }
    if (method === 'POST' && path === '/reset') {
      const purged = await purgeProject(deps, projectKey);
      return purged.success ? json(200, purged.data) : fromFailure(purged);
    }
    return json(404, { error: 'Not found' });
  }

  return async (req) => {
    try {
      const token = readToken();
      if (token === undefined || token === '') {
        if (!warned) {
          warned = true;
          deps.logger.warn('[e2e.webtrigger] called while disabled (no E2E_TOKEN); answering 404');
        }
        return json(404, { error: 'Not found' });
      }
      const supplied = header(req, E2E_HEADER) ?? '';
      if (!deps.crypto.timingSafeEqual(supplied, token)) {
        deps.logger.warn('[e2e.webtrigger] rejected request (bad token)');
        return json(401, { error: 'Unauthorized' });
      }
      // `userPath`, NOT `path`: `path` carries the platform prefix `/x1/<id>` (or `/public/…` for v2) on a live site.
      const routed = typeof req.userPath === 'string' ? req.userPath : (req.path ?? '');
      const path = `/${routed.replace(/^\/+|\/+$/g, '')}`;
      return await route((req.method ?? 'GET').toUpperCase(), path, req);
    } catch (e) {
      deps.logger.error('[e2e.webtrigger] unexpected error', {
        name: e instanceof Error ? e.name : 'unknown',
      });
      return json(500, { error: 'Internal error' });
    }
  };
}

let instance: ((req: WebTriggerRequest) => Promise<WebTriggerResponse>) | undefined;

/** Forge-bound entry (`forge-entry.e2eWebtrigger`). */
export async function e2eWebtrigger(req: WebTriggerRequest): Promise<WebTriggerResponse> {
  const deps = await getDeps();
  instance ??= createE2eWebtrigger(deps, { clock: getOffsetClock() });
  return instance(req);
}
