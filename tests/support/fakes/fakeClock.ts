/**
 * Deterministic virtual clock implementing `ClockPort`.
 *
 * Time only moves when the test moves it (`advance`, `set`, `runAll`, …) or, in auto-advance mode, when every
 * piece of code is idle and the earliest pending `sleep` is the next thing that could happen. Timers fire in
 * `(deadline, creation order)` order, so runs are reproducible.
 */
import { setImmediate as macrotask } from 'node:timers/promises';
import type { ClockPort } from '@/app/ports';
import type { Ms } from '@/core/types';

/** 2026-06-15T12:00:00Z — the default "now" shared by every fake (clock, Jira world, storage). */
export const DEFAULT_NOW: Ms = Date.UTC(2026, 5, 15, 12, 0, 0);

interface Timer {
  readonly deadline: Ms;
  readonly seq: number;
  readonly resolve: () => void;
}

export interface FakeClockOptions {
  /** Initial virtual time (default {@link DEFAULT_NOW}). */
  start?: Ms;
  /** When true, `sleep` completes as soon as nothing else can run (virtual time jumps to the deadline). */
  autoAdvance?: boolean;
}

export interface SleepRecord {
  /** Virtual time at which `sleep` was called. */
  at: Ms;
  ms: number;
}

/**
 * @example
 * const clock = new FakeClock();
 * const p = clock.sleep(5_000);
 * await clock.advance(5_000); // p is resolved, clock.now() moved by 5 s
 *
 * @example auto-advance (retry/backoff code runs "instantly" but virtual time still passes)
 * const clock = new FakeClock({ autoAdvance: true });
 * await clock.sleep(30_000);
 * clock.now() - clock.start === 30_000;
 */
export class FakeClock implements ClockPort {
  /** Virtual time the clock was created with. */
  readonly start: Ms;
  /** Every `sleep(ms)` argument, in call order (for asserting backoff schedules). */
  readonly sleeps: number[] = [];
  readonly sleepLog: SleepRecord[] = [];

  private current: Ms;
  private timers: Timer[] = [];
  private seq = 0;
  private auto: boolean;
  private pumping = false;

  constructor(options: FakeClockOptions = {}) {
    this.start = options.start ?? DEFAULT_NOW;
    this.current = this.start;
    this.auto = options.autoAdvance ?? false;
  }

  now(): Ms {
    return this.current;
  }

  /** ISO-8601 rendering of `now()` (handy in assertions and fixtures). */
  iso(): string {
    return new Date(this.current).toISOString();
  }

  /** Number of sleeps that have not fired yet. */
  get pendingTimers(): number {
    return this.timers.length;
  }

  /** Deadline of the earliest pending sleep, if any. */
  nextDeadline(): Ms | undefined {
    return this.timers[0]?.deadline;
  }

  get autoAdvance(): boolean {
    return this.auto;
  }

  /** Switch auto-advance on/off at runtime. Turning it on wakes any pending sleeps. */
  setAutoAdvance(on: boolean): void {
    this.auto = on;
    if (on) this.schedulePump();
  }

  /**
   * Virtual sleep. Resolves when virtual time reaches `now + ms`. `ms <= 0` resolves immediately.
   * The call is recorded in `sleeps` / `sleepLog` either way.
   */
  sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.sleepLog.push({ at: this.current, ms });
    if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.insert({ deadline: this.current + ms, seq: this.seq++, resolve });
      if (this.auto) this.schedulePump();
    });
  }

  /** Clears the recorded sleeps (not the pending timers). */
  resetSleeps(): void {
    this.sleeps.length = 0;
    this.sleepLog.length = 0;
  }

  /** Total virtual milliseconds requested via `sleep`. */
  get totalSlept(): number {
    let total = 0;
    for (const ms of this.sleeps) if (Number.isFinite(ms) && ms > 0) total += ms;
    return total;
  }

  /**
   * Sets the virtual time. Moving forward fires every timer due on the way (promises resolve, but continuations
   * run on the next microtask checkpoint — use {@link advanceTo} when they may schedule further sleeps).
   * Moving backwards just sets the time (clock-skew simulation); pending timers keep their deadlines.
   */
  set(ms: Ms): void {
    if (ms < this.current) {
      this.current = ms;
      return;
    }
    this.fireDue(ms);
  }

  /** Moves time forward by `ms`, flushing continuations after each timer so cascaded sleeps are honoured. */
  async advance(ms: number): Promise<void> {
    await this.advanceTo(this.current + ms);
  }

  /** Like {@link advance} but to an absolute virtual time (no-op if in the past). */
  async advanceTo(target: Ms): Promise<void> {
    for (;;) {
      const first = this.timers[0];
      if (first === undefined || first.deadline > target) break;
      this.timers.shift();
      if (first.deadline > this.current) this.current = first.deadline;
      first.resolve();
      await macrotask();
    }
    if (target > this.current) this.current = target;
    await macrotask();
  }

  /** Fires the earliest pending timer (advancing time to it). Returns false if none is pending. */
  async runNext(): Promise<boolean> {
    const first = this.timers[0];
    if (first === undefined) return false;
    await this.advanceTo(first.deadline);
    return true;
  }

  /** Runs timers until none are pending (guards against runaway sleep loops). Returns how many fired. */
  async runAll(maxTimers = 100_000): Promise<number> {
    let fired = 0;
    while (this.timers.length > 0) {
      if (fired >= maxTimers) {
        throw new Error(
          `FakeClock.runAll: exceeded ${String(maxTimers)} timers (runaway sleep loop?)`,
        );
      }
      await this.runNext();
      fired += 1;
    }
    return fired;
  }

  /** Lets every already-resolved promise continuation run (macrotask yield). */
  async flush(): Promise<void> {
    await macrotask();
  }

  private insert(timer: Timer): void {
    let i = this.timers.length;
    while (i > 0) {
      const prev = this.timers[i - 1];
      if (prev !== undefined && prev.deadline <= timer.deadline) break;
      i -= 1;
    }
    this.timers.splice(i, 0, timer);
  }

  private fireDue(target: Ms): void {
    for (;;) {
      const first = this.timers[0];
      if (first === undefined || first.deadline > target) break;
      this.timers.shift();
      if (first.deadline > this.current) this.current = first.deadline;
      first.resolve();
    }
    if (target > this.current) this.current = target;
  }

  private autoOn(): boolean {
    return this.auto;
  }

  /** Auto-advance engine: when the event loop is idle, jump to the earliest timer. */
  private schedulePump(): void {
    if (this.pumping) return;
    this.pumping = true;
    void (async () => {
      try {
        while (this.autoOn() && this.timers.length > 0) {
          await macrotask();
          if (!this.autoOn()) break;
          const first = this.timers.shift();
          if (first === undefined) break;
          if (first.deadline > this.current) this.current = first.deadline;
          first.resolve();
        }
      } finally {
        this.pumping = false;
      }
    })();
  }
}
