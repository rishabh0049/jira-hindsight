/** Queue consumer (`sync-consumer`): `handleSyncEvent` outcome → Forge `InvocationError` retry request. */
import { InvocationError, InvocationErrorCode } from '@forge/events';
import type { AppDeps } from '../app/context';
import { handleSyncEvent } from '../app/sync/consumer';
import { getDeps } from './deps';

/**
 * The `AsyncEvent` the platform hands a consumer function (`@forge/events` `AsyncEvent`): the pushed data is on
 * `event.body` (there is no `payload`), and `retryContext` is present on retries only.
 */
export interface ConsumerEvent {
  body: unknown;
  retryContext?: { retryCount?: number } | undefined;
}

/** Platform bounds for `InvocationError` (async-events reference): `retryAfter` ≤ 900 s, `retryData` ≤ 4 KB. */
export const MAX_RETRY_AFTER_SECONDS = 900;
export const MAX_RETRY_DATA_BYTES = 4 * 1024;

/** Whole seconds in 1..900 (the SDK maps ≤ 0 to 1 and the platform lowers larger values; be explicit and integral). */
export function clampRetryAfter(seconds: number): number {
  if (!Number.isFinite(seconds)) return MAX_RETRY_AFTER_SECONDS;
  return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, Math.ceil(seconds)));
}

/** `retryData` only when it serialises within the 4 KB platform limit; otherwise it is dropped (never fails the retry). */
function boundedRetryData(data: unknown): { retryData: unknown } | Record<string, never> {
  if (data === undefined) return {};
  try {
    const json = JSON.stringify(data) as string | undefined;
    return json !== undefined && Buffer.byteLength(json, 'utf8') <= MAX_RETRY_DATA_BYTES
      ? { retryData: data }
      : {};
  } catch {
    return {};
  }
}

export function createSyncConsumer(
  deps: AppDeps,
): (event: ConsumerEvent, context?: unknown) => Promise<InvocationError | undefined> {
  return async (event) => {
    const retryCount = event.retryContext?.retryCount ?? 0;
    try {
      const out = await handleSyncEvent(deps, event.body, { retryCount });
      if (out.status === 'ok') return undefined;
      return new InvocationError({
        retryAfter: clampRetryAfter(out.retryAfterSeconds),
        retryReason:
          out.reason === 'rate_limited'
            ? InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED
            : InvocationErrorCode.FUNCTION_RETRY_REQUEST,
        ...boundedRetryData(out.retryData),
      });
    } catch (e) {
      deps.logger.error('[handlers.syncConsumer] unexpected error', {
        name: e instanceof Error ? e.name : 'unknown',
      });
      return retryCount < 3
        ? new InvocationError({
            retryAfter: 60,
            retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST,
          })
        : undefined;
    }
  };
}

/** Forge-bound entry (`forge-entry.syncConsumer`). */
export async function syncConsumer(
  event: ConsumerEvent,
  context?: unknown,
): Promise<InvocationError | undefined> {
  return createSyncConsumer(await getDeps())(event, context);
}
