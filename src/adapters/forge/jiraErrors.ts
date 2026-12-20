/**
 * Failure classification for Jira calls (plan/05 §4 retry taxonomy) → `JiraFailure`.
 *
 * Call scopes decide how 4xx statuses are read:
 *  - `item`      single-issue call: 400/403/404 (and any other 4xx) ⇒ PERMANENT_ITEM; 401 ⇒ PROJECT_INACCESSIBLE
 *  - `bulk`      multi-issue read: 401/403 ⇒ PROJECT_INACCESSIBLE; other 4xx ⇒ PERMANENT_ITEM
 *  - `discovery` JQL discovery:    400/401/403/404 ⇒ PROJECT_INACCESSIBLE; other 4xx ⇒ CONTRACT
 *  - `project`   project/metadata: 400/401/403/404 ⇒ PROJECT_INACCESSIBLE; other 4xx ⇒ CONTRACT
 * 429 → quota vs burst by `RateLimit-Reason`; 408/5xx/network/abort ⇒ TRANSIENT. Response BODIES are never read on
 * failure (they can echo ticket text), so messages are fixed strings.
 */
import type { JiraErrorKind, JiraFailure } from '../../app/ports';
import { constructorChain, isAbortLike } from './errorShape';

export type CallScope = 'item' | 'bulk' | 'discovery' | 'project';

export const RATE_LIMIT_REASONS = {
  quotaGlobal: 'jira-quota-global-based',
  quotaTenant: 'jira-quota-tenant-based',
  burst: 'jira-burst-based',
  perIssueOnWrite: 'jira-per-issue-on-write',
} as const;

/** Upper bound we honour for `Retry-After` (anything larger is clamped; the app pauses until the hour boundary anyway). */
export const MAX_RETRY_AFTER_SEC = 24 * 3600;

export function failure(
  kind: JiraErrorKind,
  message: string,
  extra: { status?: number; retryAfterSec?: number; resetAtMs?: number } = {},
): JiraFailure {
  return {
    kind,
    message,
    ...(extra.status !== undefined ? { status: extra.status } : {}),
    ...(extra.retryAfterSec !== undefined ? { retryAfterSec: extra.retryAfterSec } : {}),
    ...(extra.resetAtMs !== undefined ? { resetAtMs: extra.resetAtMs } : {}),
  };
}

/** `Retry-After`: delta-seconds (Jira) or an HTTP-date (RFC 9110). Returns whole seconds ≥ 0, or undefined. */
export function parseRetryAfterSec(
  raw: string | null | undefined,
  nowMs: number,
): number | undefined {
  if (raw === null || raw === undefined) return undefined;
  const v = raw.trim();
  if (v === '') return undefined;
  const [whole = '', fraction, ...extra] = v.split('.');
  if (
    extra.length === 0 &&
    /^\d{1,10}$/.test(whole) &&
    (fraction === undefined || /^\d{1,3}$/.test(fraction))
  ) {
    return Math.min(Math.ceil(Number(v)), MAX_RETRY_AFTER_SEC);
  }
  // Date.parse is far too lenient ("-5", "1.5" parse as years/months): demand an IMF-fixdate-like or ISO shape first.
  if (!/^[A-Za-z]{3,9},?\s|^\d{4}-\d{2}-\d{2}T/.test(v)) return undefined;
  const at = Date.parse(v);
  if (Number.isNaN(at)) return undefined;
  return Math.min(Math.max(0, Math.ceil((at - nowMs) / 1000)), MAX_RETRY_AFTER_SEC);
}

/** `X-RateLimit-Reset` (ISO-8601, only sent on 429) → epoch ms. */
export function parseResetAtMs(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined || raw.trim() === '') return undefined;
  const ms = Date.parse(raw.trim());
  return Number.isNaN(ms) ? undefined : ms;
}

export function parseNearLimit(raw: string | null | undefined): boolean {
  return raw?.trim().toLowerCase() === 'true';
}

export interface HttpFailureInput {
  op: string;
  scope: CallScope;
  status: number;
  rateLimitReason?: string | null;
  retryAfter?: string | null;
  rateLimitReset?: string | null;
  nowMs: number;
}

export function classifyHttpFailure(i: HttpFailureInput): JiraFailure {
  const { status, op } = i;
  const retryAfterSec = parseRetryAfterSec(i.retryAfter, i.nowMs);
  const resetAtMs = parseResetAtMs(i.rateLimitReset);
  const extra = {
    status,
    ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
    ...(resetAtMs !== undefined ? { resetAtMs } : {}),
  };
  if (status === 429) {
    const reason = i.rateLimitReason?.trim().toLowerCase() ?? '';
    // jira-quota-global-based / jira-quota-tenant-based exhaust the HOURLY points budget; everything else
    // (jira-burst-based, jira-per-issue-on-write, missing/unknown reason) is a short-lived burst limit.
    if (reason.includes('quota')) {
      return failure('RATE_LIMIT_QUOTA', `Jira hourly quota exhausted during ${op}`, extra);
    }
    return failure('RATE_LIMIT_BURST', `Jira burst rate limit hit during ${op}`, extra);
  }
  if (status >= 500 || status === 408) {
    return failure('TRANSIENT', `Jira responded ${status} during ${op}`, extra);
  }
  if (status === 401) {
    return failure(
      'PROJECT_INACCESSIBLE',
      `Jira rejected the credentials during ${op} (401)`,
      extra,
    );
  }
  if (status >= 400) {
    switch (i.scope) {
      case 'item':
        return failure('PERMANENT_ITEM', `Jira responded ${status} during ${op}`, extra);
      case 'bulk':
        return status === 403
          ? failure('PROJECT_INACCESSIBLE', `Jira denied access during ${op} (403)`, extra)
          : failure('PERMANENT_ITEM', `Jira responded ${status} during ${op}`, extra);
      case 'discovery':
      case 'project':
        return [400, 403, 404].includes(status)
          ? failure(
              'PROJECT_INACCESSIBLE',
              `Jira responded ${status} during ${op}: the project may not exist or may not be visible to Hindsight`,
              extra,
            )
          : failure('CONTRACT', `Unexpected Jira status ${status} during ${op}`, extra);
    }
  }
  // 1xx/3xx: Forge fetch follows redirects; anything else here is outside the documented contract.
  return failure('CONTRACT', `Unexpected Jira status ${status} during ${op}`, extra);
}

/** Forge `NeedsAuthenticationError` / consent problems (SPIKE S6: remote MCP clients may lack `asUser` consent). */
const AUTH_ERROR_NAMES = [
  'NeedsAuthenticationError',
  'NotAllowedError',
  'ProductEndpointNotAllowedError',
  'RequestProductNotAllowedError',
];

export function classifyThrown(op: string, err: unknown, timedOut: boolean): JiraFailure {
  if (timedOut || isAbortLike(err)) return failure('TRANSIENT', `Jira call ${op} timed out`);
  const chain = constructorChain(err);
  if (AUTH_ERROR_NAMES.some((n) => chain.includes(n))) {
    return failure(
      'PROJECT_INACCESSIBLE',
      `Jira call ${op} was not authorised for this user or app`,
    );
  }
  return failure('TRANSIENT', `Jira call ${op} failed before a response was received`);
}
