import { describe, expect, it, vi } from 'vitest';
import { RunSchema } from '@/app/records';
import { Keys } from '@/app/keys';
import { createTestApp, directAggregate } from '@tests/support/harness';

vi.mock(
  '@/shared/vocab',
  async (importOriginal: () => Promise<Record<string, unknown> & { CONSTANTS: object }>) => {
    const m = await importOriginal();
    return { ...m, CONSTANTS: { ...m.CONSTANTS, CHUNK_SIZE: 2 } };
  },
);

describe('EC-52 push stagger (>500 chunk events)', () => {
  it('fans out in waves under the 500 events/min push limit and still publishes the right snapshot', async () => {
    const app = createTestApp({ issues: 1150, seed: 31 });
    await app.enable();
    const r = await app.start();
    if (!r.success) throw new Error(`start failed: ${r.error.code}`);
    const run = RunSchema.parse(app.dump()[Keys.run('PK', r.data.runId)]);
    expect(run.chunkTotal).toBeGreaterThan(500);
    // only the first wave was pushed synchronously
    const firstWave = app.queue.pushedBodies('chunk').length;
    expect(firstWave).toBeLessThan(run.chunkTotal);
    expect(firstWave).toBeLessThanOrEqual(400);
    await app.drain();

    expect(app.queue.pushedBodies('chunk').length).toBe(run.chunkTotal);
    expect(app.queue.pushRequests.every((p) => p.ok)).toBe(true);
    // sliding one-minute window never exceeds the platform limit
    const reqs = app.queue.pushRequests;
    for (const a of reqs) {
      const inWindow = reqs
        .filter((b) => b.at >= a.at && b.at < a.at + 60_000)
        .reduce((n, b) => n + b.events, 0);
      expect(inWindow).toBeLessThanOrEqual(500);
    }
    const done = RunSchema.parse(app.dump()[Keys.run('PK', r.data.runId)]);
    expect(done.status).toBe('completed');
    expect(app.queue.deadLetters).toHaveLength(0);
    const snap = await app.snapshot();
    const direct = await directAggregate(app, r.data.runId);
    expect(JSON.parse(JSON.stringify(direct.agg))).toEqual(
      JSON.parse(JSON.stringify(snap.success ? snap.data?.agg : null)),
    );
    expect(app.storage.has(Keys.feed(r.data.runId))).toBe(true);
  }, 120_000);
});
