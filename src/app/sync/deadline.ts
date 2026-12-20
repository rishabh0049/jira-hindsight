/** Deadline propagation: handlers stop at 80% of their timeout and re-enqueue the remainder (no timeouts, no lost work). */
export const DEADLINE_RATIO = 0.8;

export class Deadline {
  constructor(readonly atMs: number) {}

  static from(startMs: number, timeoutSeconds: number, ratio: number = DEADLINE_RATIO): Deadline {
    return new Deadline(startMs + Math.floor(timeoutSeconds * 1000 * ratio));
  }

  remainingMs(nowMs: number): number {
    return Math.max(0, this.atMs - nowMs);
  }

  expired(nowMs: number): boolean {
    return nowMs >= this.atMs;
  }
}
