/**
 * Typed wrapper around `@forge/bridge`. The UI NEVER sees a throw: every rejection, timeout and malformed
 * response becomes a `Result` failure (`UPSTREAM`, retryable) so components only handle `Result`.
 */
import { invoke, requestJira } from '@forge/bridge';
import type { Defs, DefArg, DefName } from '@shared/defs';
import { appError, fail, ok } from '@shared/result';
import type { AppError, Result } from '@shared/result';
import { ERROR_CODES, ISSUE_KEY_RE } from '@shared/vocab';
import type { ErrorCode } from '@shared/vocab';
import { log } from './log';
import { sanitizeDeep, sanitizeText } from './sanitize';

/** Resolver timeout is 25 s; give the platform a little slack before we give up. */
export const CALL_TIMEOUT_MS = 30_000;
const MAX_SUMMARY_KEYS = 50;
const MAX_SUMMARY_LEN = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);
}

const upstream = (message: string): Result<never> =>
  fail(appError('UPSTREAM', message, { retryable: true }));

/** Validates the envelope only (deep DTO validation is the backend's job; contract is shared types). */
function parseEnvelope(raw: unknown): Result<unknown> {
  if (!isRecord(raw) || typeof raw.success !== 'boolean') {
    return upstream('Malformed response from the Hindsight backend.');
  }
  if (raw.success) {
    return 'data' in raw
      ? ok(sanitizeDeep(raw.data))
      : upstream('Malformed response from the Hindsight backend.');
  }
  const error = raw.error;
  if (!isRecord(error) || !isErrorCode(error.code)) {
    return upstream('Malformed error from the Hindsight backend.');
  }
  const message = typeof error.message === 'string' ? error.message : '';
  const opts: { retryable?: boolean; details?: Readonly<Record<string, unknown>> } = {};
  if (typeof error.retryable === 'boolean') opts.retryable = error.retryable;
  if (isRecord(error.details)) opts.details = error.details;
  return fail(appError(error.code, message, opts));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('timeout'));
    }, ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error('invoke failed'));
      },
    );
  });
}

/**
 * Calls a backend resolver. Returns `Result<T>` exactly as declared in `Defs`; never throws.
 * @example const r = await call('getOverview', { projectKey: 'PROJ', mode: 'live' });
 */
export async function call<K extends DefName>(
  name: K,
  arg: DefArg<K>,
): Promise<ReturnType<Defs[K]>> {
  let result: Result<unknown>;
  try {
    const raw: unknown = await withTimeout(invoke(name, arg), CALL_TIMEOUT_MS);
    result = parseEnvelope(raw);
  } catch (e) {
    const message = e instanceof Error ? e.message : '';
    if (message.toLowerCase().includes('rate limited')) {
      result = fail(
        appError('RATE_LIMITED', 'Too many requests.', { details: { retryAfterSec: 5 } }),
      );
    } else {
      log.warn('[bridge.call] invoke failed', { fn: name, timeout: message === 'timeout' });
      result = upstream('Could not reach the Hindsight backend.');
    }
  }
  // The envelope was validated above; the payload type is guaranteed by the shared `Defs` contract.
  return result as ReturnType<Defs[K]>;
}

// ───────────── Issue summaries (client-side, asUser) ─────────────

export interface IssueSummary {
  key: string;
  summary: string;
  status: string;
}

function mapHttpFailure(status: number, retryAfter: string | null): AppError {
  if (status === 401 || status === 403) {
    return appError('FORBIDDEN', 'You do not have permission to view these work items.');
  }
  if (status === 429) {
    const secs = Number(retryAfter);
    return appError('RATE_LIMITED', 'Jira is rate limiting requests.', {
      details: { retryAfterSec: Number.isFinite(secs) && secs > 0 ? Math.ceil(secs) : 5 },
    });
  }
  return appError('UPSTREAM', 'Jira could not be reached.', { retryable: true });
}

function parseIssue(value: unknown): IssueSummary | null {
  if (!isRecord(value) || typeof value.key !== 'string' || !ISSUE_KEY_RE.test(value.key))
    return null;
  const fields = isRecord(value.fields) ? value.fields : {};
  const status =
    isRecord(fields.status) && typeof fields.status.name === 'string' ? fields.status.name : '';
  const summary = typeof fields.summary === 'string' ? fields.summary : '';
  return {
    key: value.key,
    summary: sanitizeText(summary).slice(0, MAX_SUMMARY_LEN),
    status: sanitizeText(status).slice(0, MAX_SUMMARY_LEN),
  };
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchOne(key: string): Promise<IssueSummary | null> {
  const res = await requestJira(
    `/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,status`,
  );
  if (!res.ok) return null;
  return parseIssue(await readJson(res));
}

/**
 * Fetches key / summary / status for issue keys the CURRENT USER can see (requestJira runs asUser, so Jira
 * itself filters). Invalid keys are dropped before they can reach JQL (injection-safe: every key must match
 * ISSUE_KEY_RE). Result order follows the request; invisible issues are simply absent.
 */
export async function fetchIssueSummaries(
  keys: readonly string[],
): Promise<Result<IssueSummary[]>> {
  const unique = [...new Set(keys.map((k) => k.trim()))]
    .filter((k) => ISSUE_KEY_RE.test(k))
    .slice(0, MAX_SUMMARY_KEYS);
  if (unique.length === 0) return ok([]);

  try {
    const jql = `key in (${unique.join(',')})`;
    const path = `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=summary,status&maxResults=${unique.length}`;
    const res = await requestJira(path);
    let found: IssueSummary[];
    if (res.ok) {
      const body = await readJson(res);
      const issues = isRecord(body) && Array.isArray(body.issues) ? (body.issues as unknown[]) : [];
      found = issues.map(parseIssue).filter((i): i is IssueSummary => i !== null);
    } else if (res.status === 400) {
      // JQL rejects the whole query when ANY key is unknown/invisible: fall back to per-key reads.
      const settled = await Promise.allSettled(unique.map(fetchOne));
      found = settled.flatMap((s) =>
        s.status === 'fulfilled' && s.value !== null ? [s.value] : [],
      );
    } else {
      return fail(mapHttpFailure(res.status, res.headers.get('retry-after')));
    }
    const byKey = new Map(found.map((i) => [i.key, i] as const));
    return ok(
      unique.flatMap((k) => {
        const hit = byKey.get(k);
        return hit ? [hit] : [];
      }),
    );
  } catch {
    log.warn('[bridge.fetchIssueSummaries] request failed', { keys: unique.length });
    return upstream('Could not load work item details from Jira.');
  }
}
