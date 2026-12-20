/**
 * `QueuePort` over `@forge/events` (v3). The `Queue` class is injected so unit tests use a fake.
 *
 * Responsibilities:
 *  - validate every event BEFORE any push (delay 0..900 integer, concurrency shape, body is an object, single event
 *    fits the byte budget) so a bad event never causes a partial push;
 *  - split into pushes of ≤ 50 events AND ≤ 200 KB (UTF-8 JSON bytes, measured exactly like the SDK:
 *    `JSON.stringify(events)`) with a small headroom for the platform envelope; order is preserved;
 *  - if the platform still rejects a multi-event push as too big/many (accounting differs), bisect and retry;
 *  - map SDK errors to AppErrors. `PartialSuccessError` becomes a retryable UPSTREAM failure that reports ONLY the
 *    COUNT of failed events (payloads are never logged or returned). Retrying the whole call is safe: consumers are
 *    idempotent (at-least-once delivery).
 *
 * SDK error classes do not set `name`, so classification uses the constructor chain (see errorShape.ts).
 */
import {
  QUEUE_MAX_BYTES_PER_PUSH,
  QUEUE_MAX_DELAY_SECONDS,
  QUEUE_MAX_EVENTS_PER_PUSH,
} from '../../app/ports';
import type { LoggerPort, QueueEvent, QueuePort } from '../../app/ports';
import { appError, fail, failWith, ok } from '../../shared/result';
import type { AppError, Result } from '../../shared/result';
import { constructorChain, readNumber } from './errorShape';

/** Queue key; must equal `modules.consumer[].queue` in manifest.yml (asserted by the manifest test). */
export const SYNC_QUEUE_KEY = 'hindsight-sync';

/** Bytes reserved for the platform's request envelope (queueName, jobId, schema, time). Conservative. */
export const QUEUE_ENVELOPE_HEADROOM_BYTES = 2 * 1024;
export const QUEUE_PAYLOAD_BUDGET_BYTES = QUEUE_MAX_BYTES_PER_PUSH - QUEUE_ENVELOPE_HEADROOM_BYTES;

/**
 * An event consumed by a long-running function (`timeoutSeconds` > 55, which `sync-consumer` is) may be at most 100 KB
 * (limits-async-events); the 200 KB figure is the whole request. Same headroom as above.
 */
export const QUEUE_MAX_EVENT_BYTES = 100 * 1024;
export const QUEUE_EVENT_BUDGET_BYTES = QUEUE_MAX_EVENT_BYTES - QUEUE_ENVELOPE_HEADROOM_BYTES;

export interface QueueSdkEvent {
  body: Record<string, unknown>;
  delayInSeconds?: number;
  concurrency?: { key: string; limit: number };
}

export interface QueueClient {
  push(events: QueueSdkEvent[]): Promise<{ jobId: string }>;
}

export type QueueConstructor = new (params: { key: string }) => QueueClient;

export interface ForgeQueueDeps {
  Queue: QueueConstructor;
  /** Defaults to {@link SYNC_QUEUE_KEY}. */
  key?: string;
  logger?: LoggerPort;
}

interface SizedEvent {
  event: QueueSdkEvent;
  bytes: number;
}

type QueueFailureKind =
  | 'RATE_LIMIT'
  | 'TOO_BIG'
  | 'TOO_MANY'
  | 'PARTIAL'
  | 'INVALID'
  | 'BAD_QUEUE'
  | 'CYCLIC'
  | 'SERVER'
  | 'UNKNOWN';

/** Exported for the table-driven test. */
export function classifyQueueError(err: unknown): QueueFailureKind {
  const chain = constructorChain(err);
  const has = (n: string): boolean => chain.includes(n);
  if (has('RateLimitError')) return 'RATE_LIMIT';
  if (has('PartialSuccessError')) return 'PARTIAL';
  if (has('PayloadTooBigError')) return 'TOO_BIG';
  if (has('TooManyEventsError')) return 'TOO_MANY';
  if (has('InvalidPushSettingsError') || has('InvalidPayloadError') || has('NoEventsToPushError')) {
    return 'INVALID';
  }
  if (has('InvalidQueueNameError')) return 'BAD_QUEUE';
  if (has('InvocationLimitReachedError')) return 'CYCLIC';
  if (has('InternalServerError')) return 'SERVER';
  return 'UNKNOWN';
}

function failedEventCount(err: unknown): number {
  const failed: unknown =
    typeof err === 'object' && err !== null ? Reflect.get(err, 'failedEvents') : undefined;
  return Array.isArray(failed) ? failed.length : 0;
}

export function queueErrorToAppError(err: unknown, batchSize: number): AppError {
  const kind = classifyQueueError(err);
  switch (kind) {
    case 'RATE_LIMIT':
      return appError('RATE_LIMITED', 'Queue push was rate limited', {
        retryable: true,
        details: { kind },
      });
    case 'PARTIAL': {
      const failedCount = failedEventCount(err);
      return appError(
        'UPSTREAM',
        `Queue accepted only part of the batch (${failedCount} event(s) failed)`,
        {
          retryable: true,
          details: { kind, failedCount, batchSize },
        },
      );
    }
    case 'TOO_BIG':
    case 'TOO_MANY':
      return appError('VALIDATION', 'Queue rejected the batch size', {
        retryable: false,
        details: { kind, batchSize },
      });
    case 'INVALID':
      return appError('VALIDATION', 'Queue rejected the event settings', {
        retryable: false,
        details: { kind },
      });
    case 'BAD_QUEUE':
      return appError('INTERNAL', 'Queue key is invalid', { retryable: false, details: { kind } });
    case 'CYCLIC':
      return appError('UPSTREAM', 'Queue cyclic invocation limit reached', {
        retryable: false,
        details: { kind },
      });
    case 'SERVER': {
      const errorCode = readNumber(err, 'errorCode');
      return appError('UPSTREAM', 'Queue service error', {
        retryable: true,
        details: { kind, ...(errorCode !== undefined ? { errorCode } : {}) },
      });
    }
    case 'UNKNOWN':
      return appError('UPSTREAM', 'Queue push failed', { retryable: true, details: { kind } });
  }
}

function toSdkEvent(e: QueueEvent): Result<SizedEvent> {
  if (typeof e.body !== 'object' || Array.isArray(e.body)) {
    return failWith('VALIDATION', 'Queue event body must be an object', {
      details: { reason: 'body' },
    });
  }
  const delay = e.delayInSeconds;
  if (delay !== undefined) {
    if (!Number.isInteger(delay) || delay < 0 || delay > QUEUE_MAX_DELAY_SECONDS) {
      return failWith(
        'VALIDATION',
        `delayInSeconds must be an integer in 0..${QUEUE_MAX_DELAY_SECONDS}`,
        {
          details: { reason: 'delay' },
        },
      );
    }
  }
  const c = e.concurrency;
  if (c !== undefined) {
    if (
      typeof c.key !== 'string' ||
      c.key.trim() === '' ||
      !Number.isInteger(c.limit) ||
      c.limit < 1
    ) {
      return failWith('VALIDATION', 'concurrency needs a non-empty key and an integer limit ≥ 1', {
        details: { reason: 'concurrency' },
      });
    }
  }
  const event: QueueSdkEvent = {
    body: { ...e.body },
    ...(delay !== undefined ? { delayInSeconds: delay } : {}),
    ...(c !== undefined ? { concurrency: { key: c.key, limit: c.limit } } : {}),
  };
  let json: string | undefined;
  try {
    json = JSON.stringify(event);
  } catch {
    json = undefined;
  }
  if (json === undefined) {
    return failWith('VALIDATION', 'Queue event is not JSON-serialisable', {
      details: { reason: 'serialise' },
    });
  }
  const bytes = Buffer.byteLength(json, 'utf8');
  // 2 for the enclosing [] is added at batch level; a lone event must fit the per-event budget on its own.
  if (bytes + 2 > QUEUE_EVENT_BUDGET_BYTES) {
    return failWith('VALIDATION', 'Queue event exceeds the maximum payload size', {
      details: { reason: 'event_too_big', bytes, maxBytes: QUEUE_EVENT_BUDGET_BYTES },
    });
  }
  return ok({ event, bytes });
}

/** Greedy, order-preserving split by event count and exact JSON byte size. Exported for tests. */
export function splitIntoBatches(
  events: readonly SizedEvent[],
  maxEvents = QUEUE_MAX_EVENTS_PER_PUSH,
  maxBytes = QUEUE_PAYLOAD_BUDGET_BYTES,
): SizedEvent[][] {
  const batches: SizedEvent[][] = [];
  let current: SizedEvent[] = [];
  let currentBytes = 2; // "[" + "]"
  for (const item of events) {
    const added = item.bytes + (current.length > 0 ? 1 : 0); // comma separator
    if (current.length > 0 && (current.length >= maxEvents || currentBytes + added > maxBytes)) {
      batches.push(current);
      current = [];
      currentBytes = 2;
    }
    currentBytes += item.bytes + (current.length > 0 ? 1 : 0);
    current.push(item);
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

export function createForgeQueue(deps: ForgeQueueDeps): QueuePort {
  const key = deps.key ?? SYNC_QUEUE_KEY;
  const { logger } = deps;
  let queue: QueueClient | undefined;

  const getQueue = (): QueueClient => {
    queue ??= new deps.Queue({ key });
    return queue;
  };

  async function pushBatch(batch: SizedEvent[]): Promise<Result<void>> {
    try {
      await getQueue().push(batch.map((b) => b.event));
      return ok(undefined);
    } catch (err) {
      const kind = classifyQueueError(err);
      if ((kind === 'TOO_BIG' || kind === 'TOO_MANY') && batch.length > 1) {
        // The platform measures differently from us: halve and retry (never loops: batch size strictly shrinks).
        logger?.warn('[queue.push] platform rejected batch size; bisecting', {
          kind,
          batchSize: batch.length,
        });
        const mid = Math.ceil(batch.length / 2);
        const first = await pushBatch(batch.slice(0, mid));
        return first.success ? pushBatch(batch.slice(mid)) : first;
      }
      const error = queueErrorToAppError(err, batch.length);
      logger?.warn('[queue.push] push failed', {
        kind,
        code: error.code,
        retryable: error.retryable,
        batchSize: batch.length,
        failedCount:
          typeof error.details?.failedCount === 'number' ? error.details.failedCount : undefined,
      });
      return fail(error);
    }
  }

  async function push(events: readonly QueueEvent[]): Promise<Result<void>> {
    if (events.length === 0) return ok(undefined);
    const sized: SizedEvent[] = [];
    for (const e of events) {
      const s = toSdkEvent(e);
      if (!s.success) return s;
      sized.push(s.data);
    }
    const batches = splitIntoBatches(sized);
    for (const [index, batch] of batches.entries()) {
      const r = await pushBatch(batch);
      if (!r.success) {
        return fail({
          ...r.error,
          details: { ...r.error.details, pushedBatches: index, totalBatches: batches.length },
        });
      }
    }
    return ok(undefined);
  }

  return { push };
}
