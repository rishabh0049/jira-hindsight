/**
 * Guard chain helpers (house rule: auth → permissions → validation → business rules; each guard returns a failure
 * Result, never throws). The caller identity ONLY ever comes from the Forge runtime `context`, never from payloads
 * (an LLM-supplied or forged accountId must have no effect — SEC-01).
 */
import { PROJECT_KEY_RE } from '../../shared/vocab';
import { appError, fail, failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps, Principal } from '../context';
import { jiraFailureToAppError } from '../errors';
import type { PermissionMap } from '../ports/jira';

type PermDeps = Pick<AppDeps, 'jira' | 'logger'>;

export const INTERACTIVE_TIMEOUT_MS = 10_000;

export function requirePrincipal(accountId: string | null | undefined): Result<Principal> {
  if (typeof accountId !== 'string' || accountId.trim() === '') {
    return failWith('UNAUTHORIZED', 'Sign in to Jira to use Hindsight.');
  }
  return ok({ accountId });
}

/**
 * Validates the project key FORMAT (needed before it can be used in a route) and then reads the viewer's permissions
 * with `asUser`. A project that does not exist and a project the viewer cannot see are indistinguishable (FORBIDDEN).
 */
export async function loadPermissions(
  deps: PermDeps,
  rawProjectKey: string,
): Promise<Result<PermissionMap>> {
  if (!PROJECT_KEY_RE.test(rawProjectKey)) {
    return failWith('VALIDATION', 'Invalid project key.', { details: { field: 'projectKey' } });
  }
  const r = await deps.jira.getMyPermissions(rawProjectKey, {
    as: 'user',
    timeoutMs: INTERACTIVE_TIMEOUT_MS,
  });
  if (!r.success) {
    deps.logger.warn('[permissions.load] permission lookup failed', {
      project: rawProjectKey,
      kind: r.error.kind,
    });
    return fail(jiraFailureToAppError(r.error));
  }
  return ok(r.data.data);
}

export async function requireBrowse(
  deps: PermDeps,
  rawProjectKey: string,
): Promise<Result<PermissionMap>> {
  const perms = await loadPermissions(deps, rawProjectKey);
  if (!perms.success) return perms;
  if (!perms.data.browse) {
    deps.logger.warn('[permissions.requireBrowse] denied', { project: rawProjectKey });
    return fail(appError('FORBIDDEN', 'You do not have access to this project.'));
  }
  return perms;
}

export async function requireAdmin(
  deps: PermDeps,
  rawProjectKey: string,
): Promise<Result<PermissionMap>> {
  const perms = await requireBrowse(deps, rawProjectKey);
  if (!perms.success) return perms;
  if (!perms.data.admin) {
    deps.logger.warn('[permissions.requireAdmin] denied', { project: rawProjectKey });
    return fail(appError('FORBIDDEN', 'Only project administrators can do this.'));
  }
  return perms;
}
