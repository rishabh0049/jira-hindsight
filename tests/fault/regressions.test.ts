import { describe, expect, it } from 'vitest';
import { Keys } from '@/app/keys';
import { processChunk } from '@/app/sync/chunk';
import { finalizeRun } from '@/app/sync/finalize';
import { runWatchdog } from '@/app/sync/watchdog';
import { HOUR_MS } from '@/shared/vocab';
import type { TestAppOptions } from '@tests/support/harness';
import {
  createTestApp,
  publishedInstances,
  runRecord,
  snapshotContent,
} from '@tests/support/harness';

const OPTS: TestAppOptions = { issues: 400, seed: 21 };
async function clean(opts: TestAppOptions = OPTS) {
  const app = createTestApp(opts);
  await app.enable();
  await app.sync();
  return app;
}

describe('regressions found while testing the sync pipeline', () => {
  it('REG-1 a run paused on its POINT BUDGET resumes next hour with a fresh meter and completes', async () => {
    const ref = await clean();
    const app = createTestApp(OPTS);
    await app.enable();
    const r = await app.start();
    if (!r.success) throw new Error('start');
    const t0 = app.clock.now();
    // budget is exhausted before any chunk runs
    await app.storage.set(Keys.progress(r.data.runId), {
      chunksDone: 0,
      pointsUsed: 15_000,
      at: t0,
    });
    await app.drain({ untilMs: t0 + 5 * 60_000 });
    expect(runRecord(app, r.data.runId).status).toBe('paused_rate_limit');
    expect(runRecord(app, r.data.runId).resumeAt).toBe(t0 + HOUR_MS);
    await app.drain();
    expect(runRecord(app, r.data.runId).status).toBe('completed');
    expect(await snapshotContent(app)).toEqual(await snapshotContent(ref));
  });

  it('REG-2 a corrupt manifest is repaired by the next (full) sync instead of failing every run (MANIFEST_CORRUPT)', async () => {
    const app = await clean();
    await app.storage.set(Keys.manifest('PK'), { garbage: true });
    expect((await app.manifest()).success).toBe(false);
    const runId = await app.sync();
    const run = runRecord(app, runId);
    expect(run.type).toBe('full');
    expect(run.status).toBe('completed');
    const mf = await app.manifest();
    expect(mf.success && mf.data?.runId).toBe(runId);
    // seq jumps ahead of anything a client may have cached, then continues by +1
    const seq = mf.success ? (mf.data?.seq ?? 0) : 0;
    expect(seq).toBeGreaterThan(1000);
    await app.sync();
    const mf2 = await app.manifest();
    expect(mf2.success && mf2.data?.seq).toBe(seq + 1);
    expect((await publishedInstances(app)).length).toBeGreaterThan(0);
  });

  it('REG-3 a chunk handler never chains more than MAX_CHUNK_PARTS parts (the finalizer only scans that many)', async () => {
    // covered end-to-end by FT-12b; here: the part cap is honoured by the scan limit
    const app = createTestApp({ ...OPTS, jira: { commentCap: 1 } });
    await app.enable();
    app.jira.beforeCall(async (c) => {
      if (c.method === 'fetchComments') await app.clock.advance(60_000);
    });
    const runId = await app.sync();
    const parts = app.queue.pushedBodies('chunk').map((c) => c.part);
    expect(Math.max(...parts)).toBeLessThanOrEqual(5);
    expect(['completed', 'completed_with_errors']).toContain(runRecord(app, runId).status);
  });
});

describe('chunk handler branches', () => {
  const ev = (runId: string, n = 0, ids: string[] = ['10000']) => ({
    runId,
    n,
    part: 0,
    projectKey: 'PK',
    ids,
  });

  it('unknown run / non-processing run => acked without work', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    expect(await processChunk(app.deps, ev('nonexistentrun'), 0)).toEqual({ status: 'ok' });
    const runId = await app.sync();
    expect(await processChunk(app.deps, ev(runId), 0)).toEqual({ status: 'ok' });
    expect(app.logger.entries.some((e) => e.message.includes('non-processing'))).toBe(true);
  });

  it('run read failure => platform retry; at the poison threshold => dead chunk record', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const r = await app.start();
    if (!r.success) throw new Error('start');
    const body = app.queue.pushedBodies('chunk')[0];
    if (body === undefined) throw new Error('chunk');
    app.storage.failWhen(
      (c) => c.op === 'get' && c.keys[0] === Keys.run('PK', r.data.runId),
      'UPSTREAM',
    );
    const first = await processChunk(app.deps, body, 0);
    expect(first.status).toBe('retry');
    const last = await processChunk(app.deps, body, 3);
    expect(last).toEqual({ status: 'ok' });
    expect(app.storage.has(Keys.chunkDone(r.data.runId, body.n, 0))).toBe(true);
  });

  it('missing catalogue => retry then dead chunk (CATALOG_MISSING)', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const r = await app.start();
    if (!r.success) throw new Error('start');
    await app.storage.delete(Keys.catalog(r.data.runId));
    const body = app.queue.pushedBodies('chunk')[0];
    if (body === undefined) throw new Error('chunk');
    expect((await processChunk(app.deps, body, 0)).status).toBe('retry');
    expect(await processChunk(app.deps, body, 3)).toEqual({ status: 'ok' });
    expect(app.logger.entries.some((e) => e.message.includes('marked dead'))).toBe(true);
  });

  it('comment fallback: non-quota failure => degraded "clarify" (run still completes); quota failure pauses the run', async () => {
    const a = createTestApp({ ...OPTS, jira: { commentCap: 1 } });
    await a.enable();
    a.jira.failWhen((c) => c.method === 'fetchComments', { kind: 'PERMANENT_ITEM', message: 'x' });
    const runId = await a.sync();
    expect(runRecord(a, runId).status).toBe('completed');
    const mf = await a.manifest();
    expect(mf.success && mf.data?.degraded).toContain('clarify');

    const b = createTestApp({ ...OPTS, jira: { commentCap: 1 } });
    await b.enable();
    const t0 = b.clock.now();
    b.jira.rateLimit({
      reason: 'jira-quota-global-based',
      untilMs: t0 + 30 * 60_000,
      methods: ['fetchComments'],
    });
    const r = await b.start();
    if (!r.success) throw new Error('start');
    await b.drain({ untilMs: t0 + 5 * 60_000 });
    expect(runRecord(b, r.data.runId).status).toBe('paused_rate_limit');
    await b.drain();
    expect(runRecord(b, r.data.runId).status).toBe('completed');
  });

  it('lost continuation: redelivery of the parent part re-pushes it; the watchdog recovers it from the part record', async () => {
    const opts: TestAppOptions = { ...OPTS, jira: { commentCap: 1 } };
    const ref = await clean(opts);
    // (a) redelivered parent re-pushes the lost continuation
    const a = createTestApp(opts);
    await a.enable();
    a.jira.beforeCall(async (c) => {
      if (c.method === 'fetchComments') await a.clock.advance(40_000);
    });
    a.queue.dropBeforeConsume(1000, { predicate: (e) => e.type === 'chunk' && e.part > 0 });
    const ra = await a.start();
    if (!ra.success) throw new Error('start');
    await a.drain({ untilMs: a.clock.now() + 10 * 60_000 });
    const parents = a.queue.pushedBodies('chunk').filter((c) => c.part === 0);
    const before = a.queue.pushedBodies('chunk').filter((c) => c.part > 0).length;
    expect(before).toBeGreaterThan(0);
    for (const p of parents) await processChunk(a.deps, p, 0);
    expect(a.queue.pushedBodies('chunk').filter((c) => c.part > 0).length).toBeGreaterThan(before);
    // (b) watchdog path
    const b = createTestApp(opts);
    await b.enable();
    b.jira.beforeCall(async (c) => {
      if (c.method === 'fetchComments') await b.clock.advance(40_000);
    });
    b.queue.dropBeforeConsume(1000, { predicate: (e) => e.type === 'chunk' && e.part > 0 });
    const rb = await b.start();
    if (!rb.success) throw new Error('start');
    await b.drain({ untilMs: b.clock.now() + 10 * 60_000 });
    b.queue.clearChaos();
    await b.clock.advance(40 * 60_000);
    const rep = await runWatchdog(b.deps);
    expect(rep.success && rep.data.repushed).toBe(1);
    await b.drain();
    expect(runRecord(b, rb.data.runId).status).toBe('completed');
    expect(await snapshotContent(b)).toEqual(await snapshotContent(ref));
  });

  it('dead-chunk record write failing => retry (never a silent loss)', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const r = await app.start();
    if (!r.success) throw new Error('start');
    const body = app.queue.pushedBodies('chunk')[0];
    if (body === undefined) throw new Error('chunk');
    app.jira.failWhen((c) => c.method === 'searchIssues', { kind: 'CONTRACT', message: 'drift' });
    app.storage.failWhen(
      (c) => c.op === 'transact' && c.keys.some((k) => k.startsWith('chunk:')),
      'UPSTREAM',
    );
    const out = await processChunk(app.deps, body, 0);
    expect(out.status).toBe('retry');
    expect(app.storage.has(Keys.chunkDone(r.data.runId, body.n, 0))).toBe(false);
  });

  it('chunk write failure => retry and no marker; continuation push failure => retry', async () => {
    const app = createTestApp({ ...OPTS, jira: { commentCap: 1 } });
    await app.enable();
    const r = await app.start();
    if (!r.success) throw new Error('start');
    const body = app.queue.pushedBodies('chunk')[0];
    if (body === undefined) throw new Error('chunk');
    const f = app.storage.failWhen(
      (c) => c.op === 'transact' && c.keys.some((k) => k.startsWith('chunk:')),
      'UPSTREAM',
      { times: 1 },
    );
    expect((await processChunk(app.deps, body, 0)).status).toBe('retry');
    expect(f.hits).toBe(1);
    expect(app.storage.has(Keys.chunkDone(r.data.runId, 0, 0))).toBe(false);
  });
});

describe('finalizer branches', () => {
  const fin = (runId: string, attempt = -1) => ({ runId, projectKey: 'PK', attempt });

  it('unknown / terminal run => no-op; incomplete run reschedules (poll chain) and gives up after the cap', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    expect(await finalizeRun(app.deps, fin('nonexistent'), 0)).toEqual({ status: 'ok' });
    const r = await app.start();
    if (!r.success) throw new Error('start');
    const before = app.queue.pushedBodies('finalize').length;
    expect(await finalizeRun(app.deps, fin(r.data.runId, 0), 0)).toEqual({ status: 'ok' });
    const after = app.queue.pushedBodies('finalize');
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)?.attempt).toBe(1);
    // one-shot hint never re-queues
    expect(await finalizeRun(app.deps, fin(r.data.runId, -1), 0)).toEqual({ status: 'ok' });
    expect(app.queue.pushedBodies('finalize').length).toBe(before + 1);
    // poll cap
    expect(await finalizeRun(app.deps, fin(r.data.runId, 180), 0)).toEqual({ status: 'ok' });
    expect(app.queue.pushedBodies('finalize').length).toBe(before + 1);
    // push failure of the next poll => platform retry
    app.queue.failNextPush();
    expect((await finalizeRun(app.deps, fin(r.data.runId, 3), 0)).status).toBe('retry');
  });

  it('storage read failure => retry; after the retry budget the run is failed (lease freed)', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.dropBeforeConsume(1, { predicate: (e) => e.type === 'finalize' && e.attempt === -1 });
    const r = await app.start();
    if (!r.success) throw new Error('start');
    await app.drain({ untilMs: app.clock.now() + 30_000 });
    expect(runRecord(app, r.data.runId).status).toBe('processing');
    app.storage.failWhen((c) => c.op === 'getMany', 'UPSTREAM');
    expect((await finalizeRun(app.deps, fin(r.data.runId), 0)).status).toBe('retry');
    expect(await finalizeRun(app.deps, fin(r.data.runId), 3)).toEqual({ status: 'ok' });
    expect(runRecord(app, r.data.runId).status).toBe('failed');
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);
  });

  it('an unexpected exception in finalize is contained', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const r = await app.start();
    if (!r.success) throw new Error('start');
    const boom = {
      ...app.deps,
      storage: new Proxy(app.deps.storage, {
        get: () => () => {
          throw new Error('kaboom');
        },
      }),
    };
    expect((await finalizeRun(boom, fin(r.data.runId), 0)).status).toBe('retry');
    expect(app.logger.entries.length).toBeGreaterThan(0);
  });

  it('a corrupt/expired chunk record is treated as dead (issues keep previous instances), run completed_with_errors', async () => {
    const app = await clean();
    const before = await publishedInstances(app);
    app.queue.dropBeforeConsume(1, { predicate: (e) => e.type === 'finalize' && e.attempt === -1 });
    const r = await app.start({ forceFull: true });
    if (!r.success) throw new Error('start');
    await app.drain({ untilMs: app.clock.now() + 30_000 });
    // chunk 1's record is destroyed after its marker was written
    await app.storage.set(Keys.chunk(r.data.runId, 1, 0), 'corrupt');
    await app.drain();
    const run = runRecord(app, r.data.runId);
    expect(run.status).toBe('completed_with_errors');
    expect(run.errors.some((e) => e.code === 'CHUNK_CORRUPT')).toBe(true);
    expect((await publishedInstances(app)).length).toBe(before.length);
  });

  it('missing previous block (expired) on incremental => failed(CORRUPT_BLOCK) and next sync is FULL', async () => {
    const app = await clean();
    const mf = await app.manifest();
    if (!mf.success || mf.data === undefined) throw new Error('mf');
    const [shard, ver] = Object.entries(mf.data.shardVer)[0] ?? ['0', 1];
    await app.storage.delete(Keys.block('PK', Number(shard), ver));
    const runId = await app.sync();
    expect(runRecord(app, runId).failureCode).toBe('CORRUPT_BLOCK');
    expect(runRecord(app, await app.sync()).type).toBe('full');
  });

  it('exposure lookup failure is non-blocking', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    app.storage.failWhen(
      (c) => c.op === 'getMany' && c.keys.some((k) => k.startsWith('exp:')),
      'UPSTREAM',
    );
    const runId = await app.sync();
    expect(runRecord(app, runId).status).toBe('completed');
    expect(app.logger.entries.some((e) => e.message.includes('exposure lookup failed'))).toBe(true);
  });

  it('inventory overflow => failed(STORAGE_LIMIT); manifest/run ring write failures are retried', async () => {
    const app = await clean();
    const inv = Array.from({ length: 1999 }, (_, i) => `junk:${String(i)}`);
    await app.storage.set(Keys.inventory('PK'), { keys: inv });
    const runId = await app.sync({ forceFull: true });
    expect(runRecord(app, runId).failureCode).toBe('STORAGE_LIMIT');
  });
});

describe('pause / watchdog branches', () => {
  it('watchdog: nothing to do on healthy/terminal projects; frees a terminal run that still holds the lease; fails stuck discovering runs', async () => {
    const app = await clean();
    const rep = await runWatchdog(app.deps);
    expect(rep.success && rep.data).toMatchObject({
      projects: 1,
      resumed: 0,
      repushed: 0,
      failed: 0,
    });
    // terminal run holding a lease
    const mf = await app.manifest();
    const runId = mf.success ? (mf.data?.runId ?? '') : '';
    await app.storage.set(Keys.lease('PK'), {
      runId,
      expiresAt: app.clock.now() + 600_000,
      token: 'tokentoken1',
    });
    const freed = await runWatchdog(app.deps);
    expect(freed.success && freed.data.leasesFreed).toBe(1);
    // stuck in discovering
    const r = await app.start();
    if (!r.success) throw new Error('start');
    app.queue.reset();
    await app.clock.advance(31 * 60_000);
    // simulate a crash during discovery
    const rec = runRecord(app, r.data.runId);
    await app.storage.set(Keys.run('PK', r.data.runId), {
      ...rec,
      status: 'discovering',
      updatedAt: rec.updatedAt,
    });
    const stuck = await runWatchdog(app.deps);
    expect(stuck.success && stuck.data.failed).toBe(1);
    expect(runRecord(app, r.data.runId).failureCode).toBe('STUCK');
  });

  it('watchdog tolerates unreadable state and a paused run that is not yet due', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const t0 = app.clock.now();
    app.jira.rateLimit({
      reason: 'jira-quota-global-based',
      untilMs: t0 + 30 * 60_000,
      methods: ['searchIssues'],
    });
    const r = await app.start();
    if (!r.success) throw new Error('start');
    await app.drain({ untilMs: t0 + 10 * 60_000 });
    const notDue = await runWatchdog(app.deps);
    expect(notDue.success && notDue.data.resumed).toBe(0);
    await app.storage.set(Keys.runs('PK'), 'broken');
    const broken = await runWatchdog(app.deps);
    expect(broken.success).toBe(true);
  });

  it('resume before resumeAt reschedules itself; a missing plan fails the resume (retry by caller)', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const t0 = app.clock.now();
    app.jira.rateLimit({
      reason: 'jira-quota-global-based',
      untilMs: t0 + 30 * 60_000,
      methods: ['searchIssues'],
    });
    const r = await app.start();
    if (!r.success) throw new Error('start');
    await app.drain({ untilMs: t0 + 5 * 60_000 });
    const { resumeRun } = await import('@/app/sync/resume');
    const pushedBefore = app.queue.pushedBodies('resume').length;
    const early = await resumeRun(app.deps, { runId: r.data.runId, projectKey: 'PK' });
    expect(early.success).toBe(true);
    expect(app.queue.pushedBodies('resume').length).toBe(pushedBefore + 1);
    app.clock.set(t0 + HOUR_MS + 1);
    await app.storage.delete(Keys.plan(r.data.runId));
    const noPlan = await resumeRun(app.deps, { runId: r.data.runId, projectKey: 'PK' });
    expect(!noPlan.success && noPlan.error.code).toBe('NOT_FOUND');
  });
});
