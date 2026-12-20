/**
 * Async-event queue port (Forge `@forge/events`). Delivery is AT-LEAST-ONCE and UNORDERED, so every consumer
 * handler must be idempotent. One queue, discriminated by `body.type`.
 */
import type { Result } from '../../shared/result';

export type SyncEvent =
  /** Start (or schedule) a sync for a project. The consumer performs `startSync`, keeping schedulers short. */
  | { type: 'start'; projectKey: string; trigger: 'scheduled' | 'manual' | 'resume' }
  /**
   * Process one chunk of issue ids. `part` > 0 are continuations of chunk `n` that hit the handler deadline
   * (chained, so no shared mutable `chunkTotal`).
   */
  | { type: 'chunk'; runId: string; n: number; part: number; projectKey: string; ids: string[] }
  /**
   * Completeness check + merge + atomic publish. Idempotent. Delivered with a delay and re-queued by itself
   * (`attempt`) until every chunk has reported — replaces O(n²) "am I the last chunk?" probing.
   */
  | {
      type: 'finalize';
      runId: string;
      projectKey: string;
      attempt: number;
      /** Poll-chain id (hex). Hops of one chain are claimed so duplicate deliveries cannot fork it. */
      chain?: string | undefined;
    }
  /** Re-check a paused/stuck run (rate-limit resume, watchdog). */
  | { type: 'resume'; runId: string; projectKey: string };

export interface QueueEvent {
  body: SyncEvent;
  /** 0..900 seconds. */
  delayInSeconds?: number;
  /** Bulkhead: at most `limit` concurrent consumers for this key (scoped per installation). */
  concurrency?: { key: string; limit: number };
}

export const QUEUE_MAX_EVENTS_PER_PUSH = 50;
export const QUEUE_MAX_BYTES_PER_PUSH = 200 * 1024;
export const QUEUE_MAX_DELAY_SECONDS = 900;
export const QUEUE_MAX_EVENTS_PER_MINUTE = 500;

export interface QueuePort {
  /** Adapters split into ≤50-event / ≤200 KB requests; callers may pass any number of events. */
  push(events: readonly QueueEvent[]): Promise<Result<void>>;
}

/** Outcome of handling one queue event; the Forge handler maps `retry` to `new InvocationError(...)`. */
export type SyncOutcome =
  | { status: 'ok' }
  | {
      status: 'retry';
      retryAfterSeconds: number;
      reason: 'rate_limited' | 'transient';
      retryData?: Record<string, unknown>;
    };
