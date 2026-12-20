import { beforeAll, describe, expect, it } from 'vitest';
import { Keys } from '@/app/keys';
import { scheduleDailySync } from '@/app/sync/scheduler';
import { HOUR_MS } from '@/shared/vocab';
import { JiraWorld } from '@tests/support/fakes';
import { createTestApp, runRecord, snapshotContent } from '@tests/support/harness';
import type { TestAppOptions } from '@tests/support/harness';

const OPTS: TestAppOptions = { issues: 400, seed: 21 };

describe('EC-40..EC-52 (distributed/runtime edge cases not covered 1:1 by FT-xx)', () => {
  it('EC-40/EC-41/EC-49 scheduler duplicates + duplicate start events: lease dedupes to one run', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.duplicate({ probability: 1, copies: 2 });
    const a = await scheduleDailySync(app.deps);
    expect(a.success && a.data.queued).toBe(1);
    await app.drain();
    expect(app.storage.keys('run:PK:')).toHaveLength(1);
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(1);
    // synced <20 h ago => skipped; lease held => skipped
    const b = await scheduleDailySync(app.deps);
    expect(b.success && b.data).toEqual({ queued: 0, skipped: 1 });
    await app.clock.advance(21 * HOUR_MS);
    const start = await app.start();
    expect(start.success).toBe(true);
    const c = await scheduleDailySync(app.deps);
    expect(c.success && c.data).toEqual({ queued: 0, skipped: 1 });
  });

  it('chunk poison: 3 failed deliveries => dead record, run completes with errors, others unaffected', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    let poison = false;
    app.jira.failWhen((c) => c.method === 'searchIssues' && poison, {
      kind: 'TRANSIENT',
      status: 503,
      message: 'boom',
    });
    const r = await app.start();
    if (!r.success) throw new Error('start');
    await app.queue.drain(async (ev, meta) => {
      poison = ev.type === 'chunk' && ev.n === 1;
      return app.consume(ev, meta);
    });
    const deliveries = app.queue
      .deliveriesOf('chunk')
      .filter((d) => d.body.type === 'chunk' && d.body.n === 1);
    expect(deliveries.map((d) => d.retryCount)).toEqual([0, 1, 2, 3]);
    expect(deliveries.slice(0, 3).every((d) => d.outcome === 'retry')).toBe(true);
    const run = runRecord(app, r.data.runId);
    expect(run.status).toBe('completed_with_errors');
    expect(run.chunkDead).toBe(1);
    expect(run.errors.some((e) => e.code.startsWith('CHUNK_'))).toBe(true);
    expect(app.queue.deadLetters).toHaveLength(0);
    const mf = await app.manifest();
    expect(mf.success && mf.data?.coverage.pct).toBeLessThan(100);
  });

  it('superseded run: a run whose lease expired is failed(SUPERSEDED) by the next start; its late chunks are ignored', async () => {
    const ref = createTestApp(OPTS);
    await ref.enable();
    await ref.sync();
    const app = createTestApp(OPTS);
    await app.enable();
    const a = await app.start();
    if (!a.success) throw new Error('start');
    await app.clock.advance(21 * 60_000); // > lease TTL
    const b = await app.start();
    expect(b.success).toBe(true);
    if (!b.success) return;
    await app.drain();
    expect(runRecord(app, a.data.runId).status).toBe('failed');
    expect(runRecord(app, a.data.runId).failureCode).toBe('SUPERSEDED');
    expect(runRecord(app, b.data.runId).status).toBe('completed');
    const mf = await app.manifest();
    expect(mf.success && mf.data?.runId).toBe(b.data.runId);
    expect(mf.success && mf.data?.seq).toBe(1);
    expect(app.storage.keys('chunk:' + a.data.runId)).toHaveLength(0);
    expect(Object.keys(await snapshotContent(app)).length).toBe(
      Object.keys(await snapshotContent(ref)).length,
    );
  });

  it('queue push fails AFTER the events were accepted: run failed(QUEUE_PUSH_FAILED), lease released, stray events are inert', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.failNextPush('UPSTREAM', { afterAccept: true });
    const r = await app.start();
    expect(!r.success && r.error.code).toBe('UPSTREAM');
    const ring = app.dump()[Keys.runs('PK')] as { status: string; failureCode?: string }[];
    expect(ring[0]).toMatchObject({ status: 'failed', failureCode: 'QUEUE_PUSH_FAILED' });
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);
    await app.drain();
    expect(app.storage.keys('chunk:')).toHaveLength(0);
    expect(app.storage.has('mf:PK')).toBe(false);
    // a retry works
    await app.sync();
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(1);
  });

  it('EC-50 oversized events: pushes split into <=50 events / <=200 KB requests; an event over the cap is rejected cleanly', async () => {
    const app = createTestApp({ world: new JiraWorld() });
    await app.enable();
    const big = Array.from({ length: 120 }, (_, i) => ({
      body: { type: 'resume' as const, runId: `run${String(i)}`.padEnd(40, 'x'), projectKey: 'PK' },
    }));
    const pushed = await app.queue.push(big);
    expect(pushed.success).toBe(true);
    expect(app.queue.pushRequests.length).toBe(3);
    expect(app.queue.pushRequests.every((p) => p.events <= 50 && p.bytes <= 200 * 1024)).toBe(true);

    const small = createTestApp({ ...OPTS, queue: { maxEventBytes: 200 } });
    await small.enable();
    const r = await small.start();
    expect(r.success).toBe(false);
    expect(small.storage.has(Keys.lease('PK'))).toBe(false);
    const ring = small.dump()[Keys.runs('PK')] as { status: string; failureCode?: string }[];
    expect(ring[0]?.failureCode).toBe('QUEUE_PUSH_FAILED');
  });

  describe('large runs split across push requests', () => {
    let world: JiraWorld;
    beforeAll(() => {
      world = new JiraWorld();
      world.generate({ seed: 77, issues: 2800 });
    });

    it('chunk events of a ~2,800-issue run are batched by the queue and every event is within the byte cap', async () => {
      const app = createTestApp({ world: world.clone() });
      await app.enable();
      const runId = await app.sync();
      expect(runRecord(app, runId).chunkTotal).toBeGreaterThan(50);
      expect(app.queue.pushRequests.some((p) => p.events === 50)).toBe(true);
      expect(app.queue.pushRequests.every((p) => p.ok && p.events <= 50)).toBe(true);
      expect(app.queue.deadLetters).toHaveLength(0);
    }, 60_000);

    it('partial push failure mid-way (second SDK request rejected): run failed(QUEUE_PUSH_FAILED), earlier events inert, retry succeeds', async () => {
      const app = createTestApp({ world: world.clone(), queue: { eventsPerMinute: 51 } });
      await app.enable();
      const r = await app.start();
      expect(!r.success && r.error.code).toBe('RATE_LIMITED');
      expect(app.queue.pushRequests.filter((p) => p.ok)).toHaveLength(1);
      expect(app.queue.pushRequests.some((p) => !p.ok)).toBe(true);
      const ring = app.dump()[Keys.runs('PK')] as { status: string; failureCode?: string }[];
      expect(ring[0]).toMatchObject({ status: 'failed', failureCode: 'QUEUE_PUSH_FAILED' });
      expect(app.storage.has(Keys.lease('PK'))).toBe(false);
      await app.drain();
      expect(app.storage.keys('chunk:')).toHaveLength(0);
      expect(app.storage.has('mf:PK')).toBe(false);
    }, 60_000);
  });
});
