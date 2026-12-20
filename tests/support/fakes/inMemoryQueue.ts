/**
 * In-memory `QueuePort` + a deterministic delivery engine modelling Forge async events
 * (limits verified against developer.atlassian.com/platform/forge/limits-async-events, 2026-12):
 *  - push: ≤ 50 events and ≤ 200 KB per request, ≤ 500 events/minute per installation, delay 0..900 s,
 *    `concurrency.limit ≥ 1`, body must be an object; long-running consumers cap each event at 100 KB.
 *  - delivery: AT-LEAST-ONCE and UNORDERED. Consumers may see duplicates, reordered events, delayed events and
 *    lost deliveries; `InvocationError`-style retries (`{status:'retry'}`) re-deliver with `retryCount + 1`,
 *    at most 4 app-level retries, then the event is dead-lettered (recorded in `deadLetters`).
 *  - thrown consumer errors are retried like app-level errors with exponential backoff.
 *
 * Production `QueuePort` adapters split big pushes into ≤ 50-event / ≤ 200 KB SDK requests, so by default this
 * fake does the same (`pushRequests` shows the split; a failing request mid-way leaves earlier ones applied —
 * partial pushes are real). Use `strictPushLimits: true` to model the raw SDK (one request per push call).
 *
 * Everything is driven by the injected `FakeClock` and a seeded PRNG: same seed + same consumer ⇒ same run.
 */
import { setImmediate as macrotask } from 'node:timers/promises';
import type { QueueEvent, QueuePort, SyncEvent, SyncOutcome } from '@/app/ports';
import {
  QUEUE_MAX_BYTES_PER_PUSH,
  QUEUE_MAX_DELAY_SECONDS,
  QUEUE_MAX_EVENTS_PER_MINUTE,
  QUEUE_MAX_EVENTS_PER_PUSH,
} from '@/app/ports';
import type { Ms } from '@/core/types';
import type { AppError, Result } from '@/shared/result';
import { appError, fail, ok } from '@/shared/result';
import type { ErrorCode } from '@/shared/vocab';
import { FakeClock } from './fakeClock';
import { Rng } from './prng';

export const QUEUE_MAX_APP_RETRIES = 4;
export const QUEUE_MAX_RETRY_DATA_BYTES = 4 * 1024;
/** Per-event payload cap for consumers with `timeoutSeconds > 55` (all Hindsight sync consumers). */
export const QUEUE_MAX_EVENT_BYTES_LONG_RUNNING = 100 * 1024;
const MINUTE_MS = 60_000;

export interface DeliveryMeta {
  /** App-level retries so far (0 on the first delivery) — Forge `retryContext.retryCount`. */
  readonly retryCount: number;
  /** Stable id of the pushed event (all deliveries/duplicates/retries of one event share it). */
  readonly eventId: string;
  /** `retryData` passed with the previous `{status:'retry'}` outcome. */
  readonly retryData?: Record<string, unknown>;
  /** True for an extra copy (duplicate injection) or a re-delivery after a lost acknowledgement. */
  readonly duplicate: boolean;
  /** 1-based count of deliveries of this event so far (including this one). */
  readonly deliveryNumber: number;
}

export type Consumer = (event: SyncEvent, meta: DeliveryMeta) => Promise<SyncOutcome | undefined>;
/** Looser consumer signature accepted by `drain` (handlers that `return;` are fine). */
export type ConsumerFn = (
  event: SyncEvent,
  meta: DeliveryMeta,
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- handlers that simply `return;` are valid consumers
) => Promise<SyncOutcome | undefined | void>;

export interface InMemoryQueueOptions {
  clock?: FakeClock;
  /** Seed for duplicate probability, random ordering and jitter (default 1). */
  seed?: number;
  /** Raw-SDK mode: a push of > 50 events or > 200 KB fails instead of being split (default false). */
  strictPushLimits?: boolean;
  /** Pushed events per rolling minute (default 500; `Infinity` disables). */
  eventsPerMinute?: number;
  /** Max serialised body bytes of one event (default 100 KB). */
  maxEventBytes?: number;
  /** Max app-level retries before dead-lettering (default 4). */
  maxAppRetries?: number;
  /** Base seconds of the exponential backoff applied to thrown consumer errors (default 10). */
  backoffBaseSeconds?: number;
}

export interface PushedEvent {
  readonly eventId: string;
  readonly body: SyncEvent;
  readonly delayInSeconds: number;
  readonly concurrency?: { readonly key: string; readonly limit: number };
  readonly pushedAt: Ms;
  /** Index into `pushRequests` of the SDK request that carried it. */
  readonly requestIndex: number;
}

export interface PushRequestRecord {
  readonly events: number;
  readonly bytes: number;
  readonly at: Ms;
  readonly ok: boolean;
}

export type DeliveryOutcome = 'ok' | 'retry' | 'error' | 'ack-lost';

export interface DeliveryRecord {
  readonly eventId: string;
  readonly body: SyncEvent;
  readonly retryCount: number;
  readonly duplicate: boolean;
  readonly startedAt: Ms;
  readonly finishedAt: Ms;
  readonly outcome: DeliveryOutcome;
  readonly retryAfterSeconds?: number;
  /** Message of a thrown consumer error. */
  readonly error?: string;
}

export interface DeadLetter {
  readonly eventId: string;
  readonly body: SyncEvent;
  readonly retryCount: number;
  readonly reason: 'max-retries' | 'retry-data-too-large';
  readonly lastOutcome: 'retry' | 'error';
}

export interface LostEvent {
  readonly eventId: string;
  readonly body: SyncEvent;
  readonly at: Ms;
}

export interface PendingEvent {
  readonly eventId: string;
  readonly body: SyncEvent;
  readonly notBefore: Ms;
  readonly retryCount: number;
  readonly duplicate: boolean;
}

export interface DuplicateSpec {
  /** Probability in [0,1] that any pushed event is delivered extra times. */
  probability?: number;
  /** The next `next` pushed events are duplicated (deterministic; consumed before `probability` applies). */
  next?: number;
  /** Extra copies per duplicated event (default 1; `copies: 2` ⇒ delivered three times). */
  copies?: number;
}

export interface DropOptions {
  /** Only drop deliveries of events matching this predicate. */
  predicate?: (event: SyncEvent) => boolean;
  /** `true` ⇒ platform redelivers after `redeliverAfterMs` (a crash before the handler ran); default false ⇒ lost forever. */
  redeliver?: boolean;
  redeliverAfterMs?: number;
}

export interface DrainOptions {
  /** Max consumers in flight (default 1 = sequential). Per-key `concurrency` limits still apply. */
  parallelism?: number;
  /** Stop after this many deliveries have started (default unlimited). `limit: 1` = single step. */
  limit?: number;
  /** Do not start deliveries scheduled after this virtual time (default unlimited). */
  untilMs?: Ms;
  /** Safety net against retry storms: throw once more than this many deliveries ran (default 10 000). */
  guard?: number;
}

export interface DrainReport {
  readonly deliveries: number;
  readonly endedAt: Ms;
  readonly pending: number;
  readonly deadLetters: number;
  readonly stoppedBy: 'empty' | 'limit' | 'until';
}

interface Pending {
  readonly eventId: string;
  readonly body: SyncEvent;
  readonly concurrency: { readonly key: string; readonly limit: number } | undefined;
  notBefore: Ms;
  seq: number;
  retryCount: number;
  retryData: Record<string, unknown> | undefined;
  duplicate: boolean;
}

interface CountedRule {
  remaining: number;
  readonly predicate: ((event: SyncEvent) => boolean) | undefined;
}
interface DropRule extends CountedRule {
  readonly redeliver: boolean;
  readonly redeliverAfterMs: number;
}
interface PushFailure {
  remaining: number;
  readonly error: AppError;
  readonly afterAccept: boolean;
}

type Ordering = 'fifo' | 'lifo' | 'random';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/**
 * @example
 * const clock = new FakeClock({ autoAdvance: true });
 * const queue = new InMemoryQueue({ clock, seed: 7 });
 * queue.duplicate({ next: 1, copies: 2 });            // first event delivered three times
 * await queue.push([{ body: { type: 'start', projectKey: 'PK', trigger: 'manual' } }]);
 * await queue.drain(async (event, meta) => handle(event, meta.retryCount));
 * queue.delivered.length; // 3
 */
export class InMemoryQueue implements QueuePort {
  readonly clock: FakeClock;
  readonly pushed: PushedEvent[] = [];
  readonly pushRequests: PushRequestRecord[] = [];
  readonly delivered: DeliveryRecord[] = [];
  readonly deadLetters: DeadLetter[] = [];
  readonly lost: LostEvent[] = [];

  private pending: Pending[] = [];
  private seq = 0;
  private eventSeq = 0;
  private readonly rng: Rng;
  private readonly strict: boolean;
  private readonly eventsPerMinute: number;
  private readonly maxEventBytes: number;
  private readonly maxAppRetries: number;
  private readonly backoffBaseSeconds: number;
  private readonly pushWindow: { at: Ms; events: number }[] = [];
  private readonly running = new Map<string, number>();
  private readonly deliveryCounts = new Map<string, number>();

  private dupNext = 0;
  private dupProbability = 0;
  private dupCopies = 1;
  private ordering: Ordering = 'fifo';
  private orderRng: Rng;
  private jitter: readonly [number, number] | undefined;
  private dropRules: DropRule[] = [];
  private crashRules: CountedRule[] = [];
  private pushFailures: PushFailure[] = [];

  constructor(options: InMemoryQueueOptions = {}) {
    this.clock = options.clock ?? new FakeClock();
    const seed = options.seed ?? 1;
    this.rng = new Rng(seed);
    this.orderRng = new Rng(seed ^ 0x9e3779b9);
    this.strict = options.strictPushLimits ?? false;
    this.eventsPerMinute = options.eventsPerMinute ?? QUEUE_MAX_EVENTS_PER_MINUTE;
    this.maxEventBytes = options.maxEventBytes ?? QUEUE_MAX_EVENT_BYTES_LONG_RUNNING;
    this.maxAppRetries = options.maxAppRetries ?? QUEUE_MAX_APP_RETRIES;
    this.backoffBaseSeconds = options.backoffBaseSeconds ?? 10;
  }

  // ───────────────────────────── QueuePort ─────────────────────────────

  async push(events: readonly QueueEvent[]): Promise<Result<void>> {
    await Promise.resolve();
    try {
      return this.doPush(events);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      return fail(
        appError('INTERNAL', `InMemoryQueue internal error: ${message}`, { retryable: false }),
      );
    }
  }

  private doPush(events: readonly QueueEvent[]): Result<void> {
    const injected = this.pushFailures[0];
    if (injected !== undefined) {
      injected.remaining -= 1;
      if (injected.remaining <= 0) this.pushFailures.shift();
      if (!injected.afterAccept) return fail(injected.error);
    }

    const validated = this.validate(events);
    if (!validated.success) return validated;
    const prepared = validated.data;

    // Split into SDK requests.
    const requests: (typeof prepared)[] = [];
    if (this.strict) {
      if (prepared.length > QUEUE_MAX_EVENTS_PER_PUSH) {
        return this.reject(
          `push of ${String(prepared.length)} events exceeds ${String(QUEUE_MAX_EVENTS_PER_PUSH)} per request`,
          prepared.length,
          0,
        );
      }
      const total = prepared.reduce((sum, p) => sum + p.bytes, 0);
      if (total > QUEUE_MAX_BYTES_PER_PUSH) {
        return this.reject(
          `push payload of ${String(total)} bytes exceeds ${String(QUEUE_MAX_BYTES_PER_PUSH)} per request`,
          prepared.length,
          total,
        );
      }
      if (prepared.length > 0) requests.push(prepared);
    } else {
      let batch: typeof prepared = [];
      let batchBytes = 0;
      for (const p of prepared) {
        if (
          batch.length >= QUEUE_MAX_EVENTS_PER_PUSH ||
          batchBytes + p.bytes > QUEUE_MAX_BYTES_PER_PUSH
        ) {
          requests.push(batch);
          batch = [];
          batchBytes = 0;
        }
        batch.push(p);
        batchBytes += p.bytes;
      }
      if (batch.length > 0) requests.push(batch);
    }

    let accepted = 0;
    for (const request of requests) {
      const now = this.clock.now();
      const bytes = request.reduce((sum, p) => sum + p.bytes, 0);
      const limited = this.checkRate(request.length, now);
      if (limited !== undefined) {
        this.pushRequests.push({ events: request.length, bytes, at: now, ok: false });
        return fail(
          appError(
            'RATE_LIMITED',
            `Queue push rate limit exceeded (${String(this.eventsPerMinute)} events/min)`,
            {
              retryable: true,
              details: { retryAfterMs: limited, accepted, rejected: prepared.length - accepted },
            },
          ),
        );
      }
      const requestIndex = this.pushRequests.length;
      this.pushRequests.push({ events: request.length, bytes, at: now, ok: true });
      for (const p of request) {
        this.accept(p, requestIndex, now);
        accepted += 1;
      }
    }
    if (injected?.afterAccept === true) return fail(injected.error);
    return ok(undefined);
  }

  // ───────────────────────────── chaos configuration ─────────────────────────────

  /**
   * Deliver events extra times (at-least-once). Decided at push time, deterministically.
   * @example queue.duplicate({ next: 1, copies: 2 }); queue.duplicate({ probability: 0.3 });
   */
  duplicate(spec: DuplicateSpec): void {
    this.dupNext = Math.max(0, spec.next ?? 0);
    this.dupProbability = Math.min(1, Math.max(0, spec.probability ?? 0));
    this.dupCopies = Math.max(1, spec.copies ?? 1);
  }

  /** Random delivery order among ready events (seeded). */
  reorder(seed: number): void {
    this.ordering = 'random';
    this.orderRng = new Rng(seed);
  }

  /** `'fifo'` (default), `'lifo'` (worst-case reordering) or `'random'` (see {@link reorder}). */
  setOrdering(mode: Ordering): void {
    this.ordering = mode;
  }

  /** Adds a seeded random delay in `[minMs, maxMs]` to every pushed event (network jitter ⇒ natural reordering). */
  delay(minMs: number, maxMs: number = minMs): void {
    this.jitter =
      minMs === 0 && maxMs === 0 ? undefined : [Math.min(minMs, maxMs), Math.max(minMs, maxMs)];
  }

  /**
   * The next `n` deliveries never reach the consumer: lost forever (default) or re-delivered after
   * `redeliverAfterMs` (platform retry). Lost events are listed in `lost`.
   */
  dropBeforeConsume(n: number, options: DropOptions = {}): void {
    this.dropRules.push({
      remaining: n,
      predicate: options.predicate,
      redeliver: options.redeliver ?? false,
      redeliverAfterMs: options.redeliverAfterMs ?? 0,
    });
  }

  /**
   * The consumer runs to completion (side effects happen!) but its acknowledgement is lost, so the platform
   * re-delivers the event (a duplicate). Models "crash after write, before ack".
   */
  crashAfterConsume(n: number, predicate?: (event: SyncEvent) => boolean): void {
    this.crashRules.push({ remaining: n, predicate });
  }

  /** The next `times` push calls fail (`afterAccept: true` ⇒ events ARE enqueued but the caller sees a failure). */
  failNextPush(
    error?: AppError | ErrorCode,
    options: { times?: number; afterAccept?: boolean } = {},
  ): void {
    const err =
      error === undefined
        ? appError('UPSTREAM', 'Injected queue push failure', { retryable: true })
        : typeof error === 'string'
          ? appError(error, `Injected ${error} fault`)
          : error;
    this.pushFailures.push({
      remaining: options.times ?? 1,
      error: err,
      afterAccept: options.afterAccept ?? false,
    });
  }

  /** Reset every injection (not the recorded history). */
  clearChaos(): void {
    this.dupNext = 0;
    this.dupProbability = 0;
    this.dupCopies = 1;
    this.ordering = 'fifo';
    this.jitter = undefined;
    this.dropRules = [];
    this.crashRules = [];
    this.pushFailures = [];
  }

  // ───────────────────────────── introspection ─────────────────────────────

  get pendingCount(): number {
    return this.pending.length;
  }

  isIdle(): boolean {
    return this.pending.length === 0 && this.running.size === 0;
  }

  pendingEvents(): PendingEvent[] {
    return this.pending.map((p) => ({
      eventId: p.eventId,
      body: clone(p.body),
      notBefore: p.notBefore,
      retryCount: p.retryCount,
      duplicate: p.duplicate,
    }));
  }

  /** Bodies of every pushed event of one type, in push order. */
  pushedBodies<K extends SyncEvent['type']>(type: K): Extract<SyncEvent, { type: K }>[] {
    return this.pushed
      .filter((p) => p.body.type === type)
      .map((p) => clone(p.body) as Extract<SyncEvent, { type: K }>);
  }

  /** Deliveries of one event type. */
  deliveriesOf(type: SyncEvent['type']): DeliveryRecord[] {
    return this.delivered.filter((d) => d.body.type === type);
  }

  /** Forget history and queued work (configuration is kept). */
  reset(): void {
    this.pending = [];
    this.pushed.length = 0;
    this.pushRequests.length = 0;
    this.delivered.length = 0;
    this.deadLetters.length = 0;
    this.lost.length = 0;
    this.pushWindow.length = 0;
    this.running.clear();
    this.deliveryCounts.clear();
  }

  // ───────────────────────────── delivery engine ─────────────────────────────

  /**
   * Delivers queued events to `consumer` until the queue is empty, advancing the fake clock across delays.
   * Consumers may push new events while draining. Throws only on a retry storm (`guard`) — never on consumer errors.
   *
   * @example
   * await queue.drain(consumer);                                  // sequential, until empty
   * await queue.drain(consumer, { parallelism: 4 });              // interleaved consumers, keyed limits honoured
   * await queue.drain(consumer, { limit: 1 });                    // deliver exactly one event (crash tests)
   */
  async drain(consumer: ConsumerFn, options: DrainOptions = {}): Promise<DrainReport> {
    const parallelism = Math.max(1, options.parallelism ?? 1);
    const limit = options.limit ?? Number.POSITIVE_INFINITY;
    const untilMs = options.untilMs ?? Number.POSITIVE_INFINITY;
    const guard = options.guard ?? 10_000;
    const inflight = new Set<Promise<void>>();
    let started = 0;
    let stoppedBy: DrainReport['stoppedBy'] = 'empty';

    for (;;) {
      while (inflight.size < parallelism && started < limit) {
        const next = this.pickReady();
        if (next === undefined) break;
        if (started >= guard) {
          await Promise.all([...inflight]);
          throw new Error(
            `InMemoryQueue.drain: more than ${String(guard)} deliveries (retry storm / infinite loop?)`,
          );
        }
        started += 1;
        this.markRunning(next, 1);
        const run: Promise<void> = this.deliver(next, consumer).finally(() => {
          this.markRunning(next, -1);
          inflight.delete(run);
        });
        inflight.add(run);
      }

      if (inflight.size === 0) {
        if (started >= limit) {
          stoppedBy = 'limit';
          break;
        }
        const t = this.nextFuture();
        if (t === undefined) {
          stoppedBy = 'empty';
          break;
        }
        if (t > untilMs) {
          stoppedBy = 'until';
          break;
        }
        await this.clock.advanceTo(t);
        continue;
      }

      const raced = await Promise.race([
        Promise.race(inflight).then(() => 'settled' as const),
        macrotask().then(() => 'idle' as const),
      ]);
      if (raced === 'idle' && inflight.size > 0) {
        // Everything in flight is parked (almost certainly on a FakeClock sleep): move virtual time.
        let target = this.clock.nextDeadline();
        if (inflight.size < parallelism && started < limit) {
          const nf = this.nextFuture();
          if (nf !== undefined && nf <= untilMs && (target === undefined || nf < target))
            target = nf;
        }
        if (target === undefined) await Promise.race(inflight);
        else await this.clock.advanceTo(target);
      }
    }

    return {
      deliveries: started,
      endedAt: this.clock.now(),
      pending: this.pending.length,
      deadLetters: this.deadLetters.length,
      stoppedBy,
    };
  }

  // ───────────────────────────── internals ─────────────────────────────

  private markRunning(p: Pending, delta: number): void {
    if (p.concurrency === undefined) return;
    const next = (this.running.get(p.concurrency.key) ?? 0) + delta;
    if (next <= 0) this.running.delete(p.concurrency.key);
    else this.running.set(p.concurrency.key, next);
  }

  private nextFuture(): Ms | undefined {
    const now = this.clock.now();
    let best: Ms | undefined;
    for (const p of this.pending) {
      if (p.notBefore > now && (best === undefined || p.notBefore < best)) best = p.notBefore;
    }
    return best;
  }

  private pickReady(): Pending | undefined {
    const now = this.clock.now();
    const candidates: number[] = [];
    for (let i = 0; i < this.pending.length; i += 1) {
      const p = this.pending[i];
      if (p === undefined || p.notBefore > now) continue;
      if (
        p.concurrency !== undefined &&
        (this.running.get(p.concurrency.key) ?? 0) >= p.concurrency.limit
      )
        continue;
      candidates.push(i);
    }
    if (candidates.length === 0) return undefined;

    let chosen = candidates[0] ?? 0;
    if (this.ordering === 'random') {
      chosen = candidates[this.orderRng.int(0, candidates.length - 1)] ?? chosen;
    } else {
      for (const i of candidates) {
        const a = this.pending[i];
        const b = this.pending[chosen];
        if (a === undefined || b === undefined) continue;
        const aBefore = a.notBefore < b.notBefore || (a.notBefore === b.notBefore && a.seq < b.seq);
        if (this.ordering === 'fifo' ? aBefore : !aBefore && i !== chosen) chosen = i;
      }
    }
    const [picked] = this.pending.splice(chosen, 1);
    return picked;
  }

  private takeRule<R extends CountedRule>(rules: R[], event: SyncEvent): R | undefined {
    for (const rule of rules) {
      if (rule.remaining <= 0) continue;
      if (rule.predicate !== undefined && !rule.predicate(event)) continue;
      rule.remaining -= 1;
      return rule;
    }
    return undefined;
  }

  private requeue(p: Pending, delayMs: number): void {
    p.notBefore = this.clock.now() + delayMs;
    p.seq = this.seq++;
    this.pending.push(p);
  }

  private async deliver(p: Pending, consumer: ConsumerFn): Promise<void> {
    const startedAt = this.clock.now();

    const drop = this.takeRule(this.dropRules, p.body);
    if (drop !== undefined) {
      if (drop.redeliver) this.requeue(p, drop.redeliverAfterMs);
      else this.lost.push({ eventId: p.eventId, body: clone(p.body), at: startedAt });
      return;
    }

    const deliveryNumber = (this.deliveryCounts.get(p.eventId) ?? 0) + 1;
    this.deliveryCounts.set(p.eventId, deliveryNumber);
    const meta: DeliveryMeta = {
      retryCount: p.retryCount,
      eventId: p.eventId,
      ...(p.retryData === undefined ? {} : { retryData: clone(p.retryData) }),
      duplicate: p.duplicate,
      deliveryNumber,
    };

    let outcome: SyncOutcome | undefined;
    let errorMessage: string | undefined;
    try {
      outcome = (await consumer(clone(p.body), meta)) as SyncOutcome | undefined;
    } catch (cause) {
      errorMessage = cause instanceof Error ? cause.message : String(cause);
    }
    const finishedAt = this.clock.now();
    const base = {
      eventId: p.eventId,
      body: clone(p.body),
      retryCount: p.retryCount,
      duplicate: p.duplicate,
      startedAt,
      finishedAt,
    };

    // Lost acknowledgement: the handler ran, the platform did not hear back and redelivers.
    if (this.takeRule(this.crashRules, p.body) !== undefined) {
      this.delivered.push({ ...base, outcome: 'ack-lost' });
      this.requeue({ ...p, duplicate: true, retryData: p.retryData }, 0);
      return;
    }

    if (errorMessage !== undefined) {
      this.delivered.push({ ...base, outcome: 'error', error: errorMessage });
      if (!p.duplicate) {
        const delaySec = Math.min(
          QUEUE_MAX_DELAY_SECONDS,
          this.backoffBaseSeconds * 2 ** p.retryCount,
        );
        this.scheduleRetry(p, delaySec, undefined, 'error');
      }
      return;
    }

    if (outcome?.status === 'retry') {
      const raw = outcome.retryAfterSeconds;
      const retryAfter = Number.isFinite(raw)
        ? Math.min(QUEUE_MAX_DELAY_SECONDS, Math.max(0, raw))
        : 0;
      this.delivered.push({ ...base, outcome: 'retry', retryAfterSeconds: retryAfter });
      if (!p.duplicate) this.scheduleRetry(p, retryAfter, outcome.retryData, 'retry');
      return;
    }

    this.delivered.push({ ...base, outcome: 'ok' });
  }

  private scheduleRetry(
    p: Pending,
    delaySeconds: number,
    retryData: Record<string, unknown> | undefined,
    lastOutcome: 'retry' | 'error',
  ): void {
    const dead = (reason: DeadLetter['reason']): void => {
      this.deadLetters.push({
        eventId: p.eventId,
        body: clone(p.body),
        retryCount: p.retryCount,
        reason,
        lastOutcome,
      });
    };
    if (retryData !== undefined && bytesOf(retryData) > QUEUE_MAX_RETRY_DATA_BYTES) {
      dead('retry-data-too-large');
      return;
    }
    if (p.retryCount >= this.maxAppRetries) {
      dead('max-retries');
      return;
    }
    p.retryCount += 1;
    p.retryData = retryData === undefined ? undefined : clone(retryData);
    this.requeue(p, delaySeconds * 1000);
  }

  private reject(message: string, events: number, bytes: number): Result<never> {
    this.pushRequests.push({ events, bytes, at: this.clock.now(), ok: false });
    return fail(appError('VALIDATION', message));
  }

  /** Sliding-window push rate limit. Returns retryAfterMs when exceeded (and does NOT consume budget). */
  private checkRate(events: number, now: Ms): number | undefined {
    while (this.pushWindow.length > 0 && (this.pushWindow[0]?.at ?? now) <= now - MINUTE_MS)
      this.pushWindow.shift();
    let used = 0;
    for (const w of this.pushWindow) used += w.events;
    if (used + events > this.eventsPerMinute) {
      let freed = 0;
      let retryAfterMs = MINUTE_MS;
      for (const w of this.pushWindow) {
        freed += w.events;
        retryAfterMs = w.at + MINUTE_MS - now;
        if (used - freed + events <= this.eventsPerMinute) break;
      }
      return Math.max(1, retryAfterMs);
    }
    this.pushWindow.push({ at: now, events });
    return undefined;
  }

  private validate(
    events: readonly QueueEvent[],
  ): Result<{ event: QueueEvent; body: SyncEvent; bytes: number }[]> {
    const out: { event: QueueEvent; body: SyncEvent; bytes: number }[] = [];
    for (let i = 0; i < events.length; i += 1) {
      const event = events[i];
      const at = `event[${String(i)}]`;
      if (typeof event !== 'object' || (event as QueueEvent | null) === null)
        return fail(appError('VALIDATION', `${at}: not an object`));
      const body: unknown = event.body;
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        return fail(appError('VALIDATION', `${at}: body must be a JSON object`));
      }
      let bytes: number;
      try {
        bytes = bytesOf(body);
      } catch {
        return fail(appError('VALIDATION', `${at}: body is not JSON-serialisable`));
      }
      if (bytes > this.maxEventBytes) {
        return fail(
          appError(
            'VALIDATION',
            `${at}: body of ${String(bytes)} bytes exceeds ${String(this.maxEventBytes)}`,
          ),
        );
      }
      if (bytes > QUEUE_MAX_BYTES_PER_PUSH) {
        return fail(
          appError('VALIDATION', `${at}: body exceeds ${String(QUEUE_MAX_BYTES_PER_PUSH)} bytes`),
        );
      }
      const delay = event.delayInSeconds;
      if (
        delay !== undefined &&
        (!Number.isFinite(delay) || delay < 0 || delay > QUEUE_MAX_DELAY_SECONDS)
      ) {
        return fail(
          appError(
            'VALIDATION',
            `${at}: delayInSeconds must be within 0..${String(QUEUE_MAX_DELAY_SECONDS)}`,
          ),
        );
      }
      const c = event.concurrency;
      if (c !== undefined) {
        if (typeof c.key !== 'string' || c.key.length === 0) {
          return fail(appError('VALIDATION', `${at}: concurrency.key must be a non-empty string`));
        }
        if (!Number.isInteger(c.limit) || c.limit < 1) {
          return fail(appError('VALIDATION', `${at}: concurrency.limit must be an integer >= 1`));
        }
      }
      out.push({ event, body: body as SyncEvent, bytes });
    }
    return ok(out);
  }

  private accept(p: { event: QueueEvent; body: SyncEvent }, requestIndex: number, now: Ms): void {
    this.eventSeq += 1;
    const eventId = `evt-${String(this.eventSeq).padStart(6, '0')}`;
    const delaySeconds = p.event.delayInSeconds ?? 0;
    const concurrency =
      p.event.concurrency === undefined
        ? undefined
        : { key: p.event.concurrency.key, limit: p.event.concurrency.limit };
    this.pushed.push({
      eventId,
      body: clone(p.body),
      delayInSeconds: delaySeconds,
      ...(concurrency === undefined ? {} : { concurrency }),
      pushedAt: now,
      requestIndex,
    });

    let copies = 0;
    if (this.dupNext > 0) {
      this.dupNext -= 1;
      copies = this.dupCopies;
    } else if (this.dupProbability > 0 && this.rng.chance(this.dupProbability)) {
      copies = this.dupCopies;
    }
    for (let c = 0; c <= copies; c += 1) {
      const jitterMs = this.jitter === undefined ? 0 : this.rng.int(this.jitter[0], this.jitter[1]);
      this.pending.push({
        eventId,
        body: clone(p.body),
        concurrency,
        notBefore: now + delaySeconds * 1000 + jitterMs,
        seq: this.seq++,
        retryCount: 0,
        retryData: undefined,
        duplicate: c > 0,
      });
    }
  }
}
