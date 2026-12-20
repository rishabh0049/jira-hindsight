/** Dev-only clock shifted by a persisted offset (webtrigger `POST /clock`, used by window tests). Never active without E2E_TOKEN. */
import type { ClockPort, StoragePort } from '../app/ports';

export const E2E_CLOCK_KEY = 'e2e:clock';
const MAX_OFFSET_MS = 400 * 86_400_000;

export class OffsetClock implements ClockPort {
  private offsetMs = 0;

  constructor(
    private readonly base: ClockPort,
    private readonly storage: StoragePort,
  ) {}

  now(): number {
    return this.base.now() + this.offsetMs;
  }

  sleep(ms: number): Promise<void> {
    return this.base.sleep(ms);
  }

  get offset(): number {
    return this.offsetMs;
  }

  async load(): Promise<void> {
    const r = await this.storage.get<number>(E2E_CLOCK_KEY);
    if (r.success && typeof r.data === 'number' && Number.isFinite(r.data)) this.offsetMs = r.data;
  }

  /** Persists first so other invocations see it; returns false when the offset is out of range or not stored. */
  async set(offsetMs: number): Promise<boolean> {
    if (!Number.isInteger(offsetMs) || Math.abs(offsetMs) > MAX_OFFSET_MS) return false;
    const w = await this.storage.set(E2E_CLOCK_KEY, offsetMs);
    if (!w.success) return false;
    this.offsetMs = offsetMs;
    return true;
  }
}
