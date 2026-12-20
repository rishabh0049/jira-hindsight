/** Rovo action router (`rovo-router`): all four actions + remote MCP share this function; dispatch lives in app/rovo. */
import { getAppContext } from '@forge/api';
import type { AppDeps } from '../app/context';
import { dispatchRovoAction } from '../app/rovo';
import type { RovoContext, RovoResponse } from '../app/rovo';
import { getDeps } from './deps';
import { INTERACTIVE_RATE, TokenBucketLimiter } from './rateLimit';

function nonEmptyString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v : undefined;
}

function recordOf(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined;
}

/** `getAppContext().moduleKey` (public `@forge/api`); throws outside the Forge runtime, which is not an error here. */
export function runtimeModuleKey(): string | undefined {
  try {
    return nonEmptyString(getAppContext().moduleKey);
  } catch {
    return undefined;
  }
}

/**
 * Normalises the SECOND argument Forge passes to a function handler. Per the Forge "function arguments" reference its
 * shape is `{ installContext, principal?: { accountId }, … }`; the `@forge/resolver` package re-exposes the same value
 * as a flat `accountId`, and the Rovo action reference describes the context as carrying the user's `accountId`. All
 * forms are accepted, but ONLY from this platform-provided argument: the payload (LLM-authored inputs) is never a
 * source of identity (SEC-01).
 * SPIKE S6: which of `principal.accountId` / `accountId` a live Rovo action invocation really carries (and whether
 * `payload.context.moduleKey` or `getAppContext().moduleKey` holds the action key) is unverified; log the KEYS of both
 * arguments once on a dev site (never values) and prune the unused form.
 */
export function normalizeRovoContext(
  raw: unknown,
  moduleKeyFallback: () => string | undefined = runtimeModuleKey,
): RovoContext {
  const ctx = recordOf(raw);
  const accountId =
    nonEmptyString(recordOf(ctx?.principal)?.accountId) ?? nonEmptyString(ctx?.accountId);
  const moduleKey = nonEmptyString(ctx?.moduleKey) ?? moduleKeyFallback();
  return {
    ...(accountId === undefined ? {} : { accountId }),
    ...(moduleKey === undefined ? {} : { moduleKey }),
  };
}

export function createRovoRouter(
  deps: AppDeps,
  moduleKeyFallback?: () => string | undefined,
  limiter: TokenBucketLimiter = new TokenBucketLimiter({
    ...INTERACTIVE_RATE,
    now: () => deps.clock.now(),
  }),
): (payload: unknown, context?: unknown) => Promise<RovoResponse> {
  return (payload, context) => {
    const normalized = normalizeRovoContext(context, moduleKeyFallback);
    const taken = limiter.take(normalized.accountId ?? '~anonymous');
    if (!taken.allowed) {
      deps.logger.warn('[rovo.rateLimit] throttled');
      return Promise.resolve({
        success: false,
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please slow down.',
          retryable: true,
          details: { retryAfterSec: taken.retryAfterSec },
        },
      });
    }
    return dispatchRovoAction(deps, normalized.moduleKey, payload, normalized);
  };
}

/** Forge-bound entry (`forge-entry.rovoRouter`). */
export async function rovoRouter(payload: unknown, context?: unknown): Promise<RovoResponse> {
  return createRovoRouter(await getDeps())(payload, context);
}
