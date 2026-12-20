/**
 * Shared guard chain for every read/command use-case (house rule: auth → permission → validation → business rules).
 * Each guard logs (primitives only; NEVER raw payload values — they may be hostile) and returns a failure Result.
 */
import type { z } from 'zod';
import { HOUR_MS, PROJECT_KEY_RE } from '../../shared/vocab';
import { appError, fail, failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps, Principal } from '../context';
import { jiraFailureToAppError } from '../errors';
import type { PermissionMap } from '../ports/jira';
import { INTERACTIVE_TIMEOUT_MS, requirePrincipal } from '../security/permissions';

/** The authenticated caller as the Forge runtime reports it. `accountId` ONLY ever comes from `context`. */
export interface Caller {
  accountId?: string | null | undefined;
}

export type QueryDeps = AppDeps;

/** A snapshot older than this is flagged stale (EC-88). */
export const STALE_MS = 24 * HOUR_MS;

/** Fixed, public-safe examples shown in `details.fieldErrors` — never an echo of the offending value. */
const MAX_FIELD_ERROR_LEN = 100;

function safeFieldName(path: readonly PropertyKey[]): string {
  const parts = path
    .map((p) => (typeof p === 'string' && /^[A-Za-z]{1,32}$/.test(p) ? p : '*'))
    .join('.');
  return parts === '' ? '_root' : parts;
}

/** zod issues → a VALIDATION failure whose details never echo input values or attacker-chosen key names. */
export function validationFailure(issues: readonly z.core.$ZodIssue[]): Result<never> {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of issues.slice(0, 20)) {
    const unknownKeys = issue.code === 'unrecognized_keys';
    const field = unknownKeys ? '_unknown' : safeFieldName(issue.path);
    const message = unknownKeys
      ? 'Unknown input field(s) are not allowed.'
      : issue.message.slice(0, MAX_FIELD_ERROR_LEN);
    const list = (fieldErrors[field] ??= []);
    if (!list.includes(message)) list.push(message);
  }
  return failWith('VALIDATION', 'The request was invalid.', { details: { fieldErrors } });
}

export function parseArgs<S extends z.ZodType>(
  deps: Pick<QueryDeps, 'logger'>,
  fn: string,
  schema: S,
  raw: unknown,
): Result<z.infer<S>> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    deps.logger.warn(`[queries.${fn}] invalid payload`, { issues: parsed.error.issues.length });
    return validationFailure(parsed.error.issues);
  }
  return ok(parsed.data);
}

function stringField(raw: unknown, name: string): string | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const v = (raw as Record<string, unknown>)[name];
  return typeof v === 'string' ? v.trim() : undefined;
}

/** Project key from a raw (unvalidated) payload — only returned when it is format-valid (safe to route/log). */
export function projectKeyOf(raw: unknown): string | undefined {
  const v = stringField(raw, 'projectKey');
  return v !== undefined && PROJECT_KEY_RE.test(v) ? v : undefined;
}

/** Project key part of a raw `issueKey` payload field (format-checked before it is used). */
export function projectKeyOfIssue(raw: unknown): string | undefined {
  const v = stringField(raw, 'issueKey');
  const dash = v?.lastIndexOf('-') ?? -1;
  if (v === undefined || dash < 2) return undefined;
  const pk = v.slice(0, dash);
  return PROJECT_KEY_RE.test(pk) ? pk : undefined;
}

export type AccessLevel = 'browse' | 'admin';

export interface Access {
  principal: Principal;
  projectKey: string;
  perms: PermissionMap;
}

function forbidden(
  message: string,
  reason: 'no_browse' | 'no_admin' | 'inaccessible',
): Result<never> {
  return fail(appError('FORBIDDEN', message, { details: { reason } }));
}

/**
 * auth (context accountId) → permission (`asUser` mypermissions). `projectKey` must already be format-valid
 * (see `projectKeyOf`); `undefined` ⇒ VALIDATION (nothing to authorise against).
 * `details.reason === 'inaccessible'` means Jira refused the asUser read itself (no such project, no access, or —
 * through remote MCP — missing consent): the Rovo layer turns it into a remedy message (EC-65).
 */
export async function authorize(
  deps: QueryDeps,
  fn: string,
  caller: Caller,
  projectKey: string | undefined,
  level: AccessLevel,
): Promise<Result<Access>> {
  const principal = requirePrincipal(caller.accountId);
  if (!principal.success) {
    deps.logger.warn(`[queries.${fn}] no authenticated user`);
    return principal;
  }
  if (projectKey === undefined) {
    deps.logger.warn(`[queries.${fn}] missing or malformed project key`);
    return failWith('VALIDATION', 'Invalid project key.', { details: { field: 'projectKey' } });
  }
  const r = await deps.jira.getMyPermissions(projectKey, {
    as: 'user',
    timeoutMs: INTERACTIVE_TIMEOUT_MS,
  });
  if (!r.success) {
    deps.logger.warn(`[queries.${fn}] permission lookup failed`, {
      project: projectKey,
      kind: r.error.kind,
    });
    const mapped = jiraFailureToAppError(r.error);
    return mapped.code === 'FORBIDDEN' ? forbidden(mapped.message, 'inaccessible') : fail(mapped);
  }
  const perms = r.data.data;
  if (!perms.browse) {
    deps.logger.warn(`[queries.${fn}] browse denied`, { project: projectKey });
    return forbidden('You do not have access to this project.', 'no_browse');
  }
  if (level === 'admin' && !perms.admin) {
    deps.logger.warn(`[queries.${fn}] admin denied`, { project: projectKey });
    return forbidden('Only project administrators can do this.', 'no_admin');
  }
  return ok({ principal: principal.data, projectKey, perms });
}

/** Runs `body` under an outer try/catch so a use-case can never throw (house rule: INTERNAL, logged without values). */
export async function guarded<T>(
  deps: Pick<QueryDeps, 'logger'>,
  fn: string,
  body: () => Promise<Result<T>>,
): Promise<Result<T>> {
  try {
    return await body();
  } catch (e) {
    deps.logger.error(`[queries.${fn}] unexpected error`, {
      name: e instanceof Error ? e.name : 'unknown',
    });
    return failWith('INTERNAL', 'Something went wrong. Please try again.', { retryable: false });
  }
}
