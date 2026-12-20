/**
 * Fault-tolerance toolbox (plan/03 §5, plan/05 §4): backoff with jitter, retry loop, circuit breaker.
 * Everything is deterministic under test (fake clock + injected rng).
 */
import type { ClockPort } from '../ports/clock';
import type { JiraFailure, JiraResult } from '../ports/jira';
import { fail } from '../../shared/result';
import type { PointMeter } from './budget';

export const RETRY = {
  MAX_TRIES: 4,
  BASE_MS: 2_000,
  CAP_MS: 30_000,
  JITTER_MIN: 0.7,
  JITTER_MAX: 1.3,
  /** Never sleep longer than this inside one invocation; hand the wait to the queue (`InvocationError.retryAfter`). */
  MAX_IN_PROCESS_WAIT_MS: 30_000,
  BREAKER_THRESHOLD: 5,
  BREAKER_OPEN_MS: 60_000,
} as const;

/**
 * Exponential backoff `2 s · 2^attempt` × jitter ∈ [0.7, 1.3], capped at 30 s; never shorter than `Retry-After`.
 * `rng01` ∈ [0,1). `attempt` is 0-based (number of failures so far minus one).
 */
export function backoffDelayMs(
  attempt: number,
  retryAfterSec: number | undefined,
  rng01: number,
): number {
  const exp = RETRY.BASE_MS * 2 ** Math.max(0, attempt);
  const jitter = RETRY.JITTER_MIN + (RETRY.JITTER_MAX - RETRY.JITTER_MIN) * rng01;
  const backoff = Math.min(RETRY.CAP_MS, Math.round(exp * jitter));
  const floor = Math.max(0, retryAfterSec ?? 0) * 1000;
  return Math.max(backoff, floor);
}

/** Next top-of-hour in UTC (Jira point quotas reset hourly). */
export function nextUtcHour(now: number): number {
  const HOUR = 3_600_000;
  return (Math.floor(now / HOUR) + 1) * HOUR;
}

/** When a paused (quota-exhausted) run may resume: after Retry-After / X-RateLimit-Reset and not before the next hour. */
export function quotaResumeAt(now: number, f: JiraFailure): number {
  const byRetryAfter = f.retryAfterSec === undefined ? 0 : now + f.retryAfterSec * 1000;
  return Math.max(byRetryAfter, f.resetAtMs ?? 0, nextUtcHour(now));
}

/** ≥ N consecutive infrastructure failures ⇒ open for `openMs`; then half-open (one trial call). */
export class CircuitBreaker {
  private consecutive = 0;
  private openUntilMs = 0;

  constructor(
    private readonly clock: ClockPort,
    private readonly threshold: number = RETRY.BREAKER_THRESHOLD,
    private readonly openMs: number = RETRY.BREAKER_OPEN_MS,
  ) {}

  /** Closed or half-open ⇒ calls allowed. */
  canRequest(): boolean {
    return this.clock.now() >= this.openUntilMs;
  }

  remainingOpenMs(): number {
    return Math.max(0, this.openUntilMs - this.clock.now());
  }

  get isOpen(): boolean {
    return !this.canRequest();
  }

  recordSuccess(): void {
    this.consecutive = 0;
    this.openUntilMs = 0;
  }

  recordFailure(): void {
    this.consecutive += 1;
    if (this.consecutive >= this.threshold) {
      this.openUntilMs = this.clock.now() + this.openMs;
      // After tripping, the next failure in half-open state re-trips immediately.
      this.consecutive = this.threshold - 1;
    }
  }
}

export interface RetryContext {
  clock: ClockPort;
  /** Uniform [0,1). Production wiring derives it from CryptoPort; tests pass a seeded generator. */
  rng: () => number;
  breaker: CircuitBreaker;
  meter: PointMeter;
  maxTries?: number;
}

/**
 * Runs an idempotent Jira call with the retry policy:
 *  - success → account points, reset breaker
 *  - RATE_LIMIT_QUOTA → return immediately (caller pauses the run until the hourly reset); does not trip the breaker
 *  - RATE_LIMIT_BURST / TRANSIENT → backoff+jitter (≥ Retry-After), ≤ 4 tries in-process; trips the breaker
 *  - everything else (PERMANENT_ITEM, PROJECT_INACCESSIBLE, CONTRACT) → return immediately
 * An open breaker short-circuits with a retryable TRANSIENT failure (no Jira call is made).
 */
export async function callJira<T>(
  op: () => Promise<JiraResult<T>>,
  ctx: RetryContext,
): Promise<JiraResult<T>> {
  const maxTries = ctx.maxTries ?? RETRY.MAX_TRIES;
  let failures = 0;
  for (;;) {
    if (!ctx.breaker.canRequest()) {
      return fail({
        kind: 'TRANSIENT',
        message: 'circuit open',
        retryAfterSec: Math.ceil(ctx.breaker.remainingOpenMs() / 1000),
      });
    }
    const result = await op();
    if (result.success) {
      ctx.breaker.recordSuccess();
      ctx.meter.add(result.data.meta.pointsEst);
      if (result.data.meta.nearLimit) ctx.meter.markNearLimit();
      return result;
    }
    const f = result.error;
    if (f.kind === 'RATE_LIMIT_QUOTA') {
      ctx.meter.markQuotaExhausted();
      return result;
    }
    if (f.kind !== 'RATE_LIMIT_BURST' && f.kind !== 'TRANSIENT') return result;
    ctx.breaker.recordFailure();
    failures += 1;
    if (failures >= maxTries) return result;
    const delay = backoffDelayMs(failures - 1, f.retryAfterSec, ctx.rng());
    if (delay > RETRY.MAX_IN_PROCESS_WAIT_MS) return result;
    await ctx.clock.sleep(delay);
  }
}
