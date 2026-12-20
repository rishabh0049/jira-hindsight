/**
 * Independent audit (distributed-systems review): bounded, observable failure of a chunk that never reports, and
 * races between the actors of a run (watchdog / finalizer / purge / supersede).
 */
import { describe, expect, it } from 'vitest';
import { Keys } from '@/app/keys';
import { RunSchema } from '@/app/records';
import { purgeProject } from '@/app/data/purge';
import { defaultSettings, saveSettings, toSettingsInput } from '@/app/settings/service';
import { acquireLease } from '@/app/sync/lease';
import { handleSyncEvent } from '@/app/sync/consumer';
import { plannedIds } from '@tests/support/audit';
import { scheduleDailySync } from '@/app/sync/scheduler';
import { runWatchdog } from '@/app/sync/watchdog';
import { createTestApp, publishedInstances, runRecord } from '@tests/support/harness';
import type { TestApp, TestAppOptions } from '@tests/support/harness';

const OPTS: TestAppOptions = { issues: 400, seed: 21 };

/** One watchdog sweep after the run has been idle for 31 minutes; then the queue drains. */
async function sweep(
  app: TestApp,
): Promise<{ repushed: number; failed: number; deadMarked: number }> {
  await app.clock.advance(31 * 60_000);
  const rep = await runWatchdog(app.deps);
  if (!rep.success) throw new Error('watchdog');
  await app.drain({ untilMs: app.clock.now() + 10 * 60_000 });
  return rep.data;
}

describe('AUD-5 a chunk that never reports is bounded and observable', () => {
  it('partial progress: the missing chunk is closed as dead (CHUNK_STUCK), the run completes with errors, numbers recorded, previous instances kept', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    await app.sync();
    const before = await publishedInstances(app);
    expect(before.length).toBeGreaterThan(0);

    // a settings change forces a FULL run; the events of chunk 1 are lost every time (poison / dead-lettered / dropped)
    await app.changeSettings({ lossThreshold: 30 });
    app.queue.dropBeforeConsume(10_000, {
      predicate: (e) => e.type === 'chunk' && e.n === 1,
    });
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const runId = started.data.runId;
    await app.drain({ untilMs: app.clock.now() + 10 * 60_000 });
    expect(runRecord(app, runId).status).toBe('processing');
    const total = runRecord(app, runId).chunkTotal;
    expect(total).toBeGreaterThan(2);

    expect((await sweep(app)).repushed).toBe(1);
    expect((await sweep(app)).repushed).toBe(1);
    const third = await sweep(app);
    expect(third.failed).toBe(0);
    expect(third.deadMarked).toBe(1);

    const run = runRecord(app, runId);
    expect(run.status).toBe('completed_with_errors');
    expect(run.chunkDead).toBe(1);
    expect(run.deadChunks).toEqual([1]);
    expect(run.errors.find((e) => e.code === 'CHUNK_STUCK')?.count).toBeGreaterThan(0);
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);

    const mf = await app.manifest();
    expect(mf.success && mf.data?.coverage.pct).toBeLessThan(100);
    // the dead chunk's issues keep the instances of the previous snapshot
    const ids = new Set(await plannedIds(app, runId, 1));
    const kept = (await publishedInstances(app)).filter((i) => ids.has(i.issueId));
    const had = before.filter((i) => ids.has(i.issueId));
    expect(had.length).toBeGreaterThan(0);
    expect(kept.length).toBe(had.length);
    // and the next run is healthy
    app.queue.clearChaos();
    const again = await app.sync();
    expect(runRecord(app, again).status).toBe('completed');
  });

  it('zero progress: failed(STUCK) with the chunk numbers on the run record, lease freed, previous snapshot served', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    await app.sync();
    const seq = (await app.manifest()).success;
    expect(seq).toBe(true);
    await app.changeSettings({ lossThreshold: 31 });
    app.queue.dropBeforeConsume(10_000, { predicate: (e) => e.type === 'chunk' });
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const runId = started.data.runId;
    await app.drain({ untilMs: app.clock.now() + 10 * 60_000 });
    const total = runRecord(app, runId).chunkTotal;
    await sweep(app);
    await sweep(app);
    expect((await sweep(app)).failed).toBe(1);
    const run = runRecord(app, runId);
    expect(run.status).toBe('failed');
    expect(run.failureCode).toBe('STUCK');
    expect(run.deadChunks).toEqual(Array.from({ length: total }, (_, n) => n));
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(1); // nothing published by the failed run
  });

  it('a late REAL result of a chunk beats the watchdog tombstone (marker present ⇒ untouched)', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.dropBeforeConsume(10_000, { predicate: (e) => e.type === 'chunk' && e.n === 1 });
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const runId = started.data.runId;
    await app.drain({ untilMs: app.clock.now() + 10 * 60_000 });
    await sweep(app);
    await sweep(app);
    app.queue.clearChaos();

    // chunk 1's late delivery lands exactly while the watchdog is deciding to bury it: it completes when the
    // watchdog probes the chunk's marker
    const ids = await plannedIds(app, runId, 1);
    const marker = Keys.chunkDone(runId, 1, 0);
    let injected = false;
    const realGet = app.storage.get.bind(app.storage);
    app.storage.get = async (key: string) => {
      if (!injected && key === marker) {
        injected = true;
        const late = await app.consume(
          { type: 'chunk', runId, n: 1, part: 0, projectKey: 'PK', ids },
          { retryCount: 0, eventId: 'late', duplicate: false, deliveryNumber: 1 },
        );
        expect(late.status).toBe('ok');
      }
      return realGet(key);
    };

    const third = await sweep(app);
    expect(injected).toBe(true);
    expect(third.deadMarked).toBe(0);
    const run = runRecord(app, runId);
    expect(run.status).toBe('completed');
    expect(run.chunkDead).toBe(0);
    expect(run.deadChunks).toBeUndefined();
  });

  it('the plan expired: an exhausted run cannot be reconstructed and is failed(STUCK), never left hanging', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.dropBeforeConsume(10_000, { predicate: (e) => e.type === 'chunk' });
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const runId = started.data.runId;
    await app.drain({ untilMs: app.clock.now() + 10 * 60_000 });
    await sweep(app);
    await sweep(app);
    await app.storage.delete(Keys.plan(runId));
    expect((await sweep(app)).failed).toBe(1);
    expect(runRecord(app, runId).failureCode).toBe('STUCK');
  });
});

describe('AUD-6 the watchdog never resurrects a run that finished while it was inspecting', () => {
  it('a run completed between the stale read and the attempt bump is left untouched', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.dropBeforeConsume(10_000, { predicate: (e) => e.type === 'chunk' });
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const runId = started.data.runId;
    await app.drain({ untilMs: app.clock.now() + 10 * 60_000 });
    app.queue.clearChaos();
    await app.clock.advance(31 * 60_000);

    // the run is finished by a concurrent actor right after the watchdog read it: flip it to completed on the first
    // storage read of the progress key (which the watchdog issues after reading the run, before bumping attempts)
    const done = RunSchema.parse({
      ...(app.storage.dump()[Keys.run('PK', runId)] as object),
      status: 'completed',
    });
    let flipped = false;
    const realGet = app.storage.get.bind(app.storage);
    app.storage.get = async (key: string) => {
      if (!flipped && key === Keys.progress(runId)) {
        flipped = true;
        await app.storage.set(Keys.run('PK', runId), done);
      }
      return realGet(key);
    };

    const rep = await runWatchdog(app.deps);
    expect(rep.success && rep.data.repushed).toBe(0);
    expect(flipped).toBe(true);
    expect(runRecord(app, runId).status).toBe('completed');
    expect(runRecord(app, runId).attempts.watchdog).toBe(0);
  });
});

describe('AUD-7 the publish seq is claimed BEFORE any immutable key is written', () => {
  it('a live competing owner of the seq ⇒ nothing is written, the run fails CONCURRENT_PUBLISH after its retries, previous state intact', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const runId = started.data.runId;
    await app.drain({ limit: runRecord(app, runId).chunkTotal }); // every chunk done, finalize still pending

    // another LIVE run already owns seq 1
    const mine = app.storage.dump()[Keys.run('PK', runId)] as object;
    await app.storage.set(Keys.run('PK', 'othr9999'), { ...mine, runId: 'othr9999' });
    await app.storage.set(Keys.publishClaim('PK', 1), { runId: 'othr9999' }, { ttlSeconds: 3600 });
    await app.drain();

    const written = app.storage
      .keys()
      .filter((k) => /^(agg|gd|rp|blk|inv):/.test(k) || k.startsWith('mf:'));
    expect(written).toEqual([]);
    const run = runRecord(app, runId);
    expect(run.status).toBe('failed');
    expect(run.failureCode).toBe('CONCURRENT_PUBLISH');
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);
  });

  it('a claim left by a FAILED run is taken over (no 1 h block)', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const runId = started.data.runId;
    await app.drain({ limit: runRecord(app, runId).chunkTotal });
    const mine = app.storage.dump()[Keys.run('PK', runId)] as object;
    await app.storage.set(Keys.run('PK', 'dead9999'), {
      ...mine,
      runId: 'dead9999',
      status: 'failed',
      failureCode: 'STUCK',
    });
    await app.storage.set(Keys.publishClaim('PK', 1), { runId: 'dead9999' }, { ttlSeconds: 3600 });
    await app.drain();
    expect(runRecord(app, runId).status).toBe('completed');
  });
});

describe('AUD-8 a run that was failed or deleted while finalizing never publishes', () => {
  it('purge in progress: the in-flight run is failed first, so a finalize delivered mid-purge writes nothing', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const runId = started.data.runId;
    await app.drain({ limit: runRecord(app, runId).chunkTotal });
    expect(runRecord(app, runId).status).toBe('processing');

    let injected = false;
    const realTransact = app.storage.transact.bind(app.storage);
    app.storage.transact = async (ops: Parameters<typeof realTransact>[0]) => {
      if (!injected && ops.every((o) => o.type === 'delete')) {
        injected = true; // the purge is deleting right now: a finalizer delivery lands
        await app.consume(
          { type: 'finalize', runId, projectKey: 'PK', attempt: 0 },
          { retryCount: 0, eventId: 'fin', duplicate: false, deliveryNumber: 1 },
        );
      }
      return realTransact(ops);
    };

    const r = await purgeProject(app.deps, 'PK');
    expect(r.success).toBe(true);
    expect(injected).toBe(true);
    expect(app.storage.keys().filter((k) => k.includes('PK'))).toEqual([]);
  });

  it('a run failed (superseded / watchdog) after its merge started aborts before writing any snapshot key', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const runId = started.data.runId;
    await app.drain({ limit: runRecord(app, runId).chunkTotal });
    // flip the run to failed exactly when the finalizer claims the publish seq
    let flipped = false;
    const realSetIfAbsent = app.storage.setIfAbsent.bind(app.storage);
    app.storage.setIfAbsent = async (...a: Parameters<typeof realSetIfAbsent>) => {
      const res = await realSetIfAbsent(...a);
      if (!flipped && a[0] === Keys.publishClaim('PK', 1)) {
        flipped = true;
        const cur = RunSchema.parse(app.storage.dump()[Keys.run('PK', runId)]);
        await app.storage.set(Keys.run('PK', runId), {
          ...cur,
          status: 'failed',
          failureCode: 'SUPERSEDED',
        });
      }
      return res;
    };
    await app.drain();
    expect(flipped).toBe(true);
    const written = app.storage
      .keys()
      .filter((k) => /^(agg|gd|rp|blk):/.test(k) || k.startsWith('mf:'));
    expect(written).toEqual([]);
    expect(runRecord(app, runId).status).toBe('failed');
  });
});

describe('AUD-9 a transiently failing scheduled start is retried (bounded) instead of costing a day', () => {
  it('Jira unavailable at discovery: platform retries the start, the run then succeeds', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    // discovery fails through the in-process retries of the first two starts, then recovers
    app.jira.failNext('searchIssueIds', { kind: 'TRANSIENT', message: 'down', status: 503 }, 8);
    await app.queue.push([{ body: { type: 'start', projectKey: 'PK', trigger: 'scheduled' } }]);
    await app.drain();
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(1);
    const ring = app.queue.deliveriesOf('start');
    expect(ring.map((d) => d.outcome)).toEqual(['retry', 'retry', 'ok']);
  });

  it('retries are bounded: permanent failure ends after START_MAX_RETRIES, ALREADY_RUNNING/VALIDATION are never retried', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    app.jira.failWhen((c) => c.method === 'searchIssueIds', {
      kind: 'TRANSIENT',
      message: 'down',
      status: 503,
    });
    expect(
      await handleSyncEvent(
        app.deps,
        { type: 'start', projectKey: 'PK', trigger: 'scheduled' },
        { retryCount: 2 },
      ),
    ).toEqual({ status: 'ok' });
    // ALREADY_RUNNING: a duplicate delivery is final
    const b = createTestApp(OPTS);
    await b.enable();
    expect((await b.start()).success).toBe(true);
    expect(
      await handleSyncEvent(
        b.deps,
        { type: 'start', projectKey: 'PK', trigger: 'scheduled' },
        { retryCount: 0 },
      ),
    ).toEqual({ status: 'ok' });
    // not enabled ⇒ VALIDATION ⇒ final
    const c = createTestApp(OPTS);
    expect(
      await handleSyncEvent(
        c.deps,
        { type: 'start', projectKey: 'PK', trigger: 'scheduled' },
        { retryCount: 0 },
      ),
    ).toEqual({ status: 'ok' });
  });
});

describe('AUD-11 at-least-once duplicates cannot multiply the finalize poll chain', () => {
  it('every event delivered 3 times: the poll chain stays linear (one hop per minute), and the run still completes once chunks arrive', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.duplicate({ probability: 1, copies: 2 }); // every pushed event is delivered three times
    app.queue.dropBeforeConsume(100_000, { predicate: (e) => e.type === 'chunk' });
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const runId = started.data.runId;

    await app.drain({ untilMs: app.clock.now() + 25 * 60_000, guard: 3_000 });
    const polls = app.queue.deliveriesOf('finalize');
    // ≈ 26 hops × 3 copies; an exponential chain would need 3^26 deliveries (the guard above would have tripped)
    expect(polls.length).toBeLessThan(120);
    const hops = new Set(polls.map((d) => (d.body.type === 'finalize' ? d.body.attempt : -9)));
    expect(hops.size).toBeGreaterThan(15);

    // chunks finally flow: the single surviving chain finishes the run
    app.queue.clearChaos();
    await app.clock.advance(31 * 60_000);
    await runWatchdog(app.deps);
    await app.drain({ guard: 5_000 });
    expect(runRecord(app, runId).status).toBe('completed');
  });

  it('a restarted chain (watchdog / resume) is not swallowed by the claims of the previous chain', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.dropBeforeConsume(10_000, { predicate: (e) => e.type === 'chunk' });
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const runId = started.data.runId;
    await app.drain({ untilMs: app.clock.now() + 10 * 60_000 }); // the first chain has claimed hops 1..~10
    app.queue.clearChaos();
    await app.clock.advance(31 * 60_000);
    // watchdog restarts a NEW chain (attempt 0) well inside the old claims' TTL window only if it were keyed by attempt
    await runWatchdog(app.deps);
    await app.drain();
    expect(runRecord(app, runId).status).toBe('completed');
  });
});

describe('AUD-12 a lease leaked by a racing extend after the run ended does not block the next sync', () => {
  it('start and the scheduler reclaim a lease whose holder run is terminal; an ACTIVE holder is never touched', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const first = await app.sync();
    expect(runRecord(app, first).status).toBe('completed');
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);
    // the slow `extendLeaseForRun` of the last chunk handler lands AFTER the finalizer released the lease
    const leak = {
      runId: first,
      expiresAt: app.clock.now() + 20 * 60_000,
      token: 'leaked-token-1',
    };
    await app.storage.set(Keys.lease('PK'), leak, { ttlSeconds: 20 * 60 });

    await app.clock.advance(21 * 3_600_000);
    const sched = await scheduleDailySync(app.deps);
    expect(sched.success && sched.data.queued).toBe(1);
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);

    await app.storage.set(Keys.lease('PK'), leak, { ttlSeconds: 20 * 60 });
    const started = await app.start();
    expect(started.success).toBe(true);

    // a lease held by a LIVE run is left alone
    const again = await app.start();
    expect(!again.success && again.error.code).toBe('ALREADY_RUNNING');
  });
});

describe('AUD-13 claims survive lazily swept expired keys (KVS keeps them for ~48 h and FAIL_IF_EXISTS still sees them)', () => {
  const LINGER = 48 * 3_600_000;

  it('settings: a writer that crashed between claim and write does not block that version once the claim lapsed', async () => {
    const app = createTestApp({ ...OPTS, storage: { lingerMs: LINGER } });
    await app.enable(); // version 1
    const input = toSettingsInput(defaultSettings());
    // the writer claims version 2 and crashes before `set cfg:p:PK`
    app.storage.failWhen((c) => c.op === 'set' && c.keys.includes(Keys.cfg('PK')), undefined, {
      times: 1,
    });
    const crashed = await saveSettings(app.deps, 'PK', 1, { ...input, windowHours: 48 });
    expect(crashed.success).toBe(false);
    expect(app.storage.has(Keys.cfgClaim('PK', 2))).toBe(true);

    // while the claim is live a second writer correctly loses
    const early = await saveSettings(app.deps, 'PK', 1, { ...input, windowHours: 36 });
    expect(!early.success && early.error.code).toBe('CONFLICT');

    // 61 s later the claim lapsed: it is invisible to reads but still blocks setIfAbsent
    await app.clock.advance(61_000);
    expect(app.storage.has(Keys.cfgClaim('PK', 2))).toBe(false);
    const retry = await saveSettings(app.deps, 'PK', 1, { ...input, windowHours: 36 });
    expect(retry.success && retry.data.version).toBe(2);
    expect(retry.success && retry.data.windowHours).toBe(36);

    // and the CAS still holds afterwards: a stale writer still gets CONFLICT
    const stale = await saveSettings(app.deps, 'PK', 1, { ...input, windowHours: 12 });
    expect(!stale.success && stale.error.code).toBe('CONFLICT');
  });

  it('settings: a VISIBLE claim past its logical expiry is superseded too, while a live one is respected', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const input = toSettingsInput(defaultSettings());
    const now = app.clock.now();
    app.storage.seed({ [Keys.cfgClaim('PK', 2)]: { at: now - 120_000, expiresAt: now - 60_000 } });
    const ok = await saveSettings(app.deps, 'PK', 1, { ...input, windowHours: 30 });
    expect(ok.success && ok.data.version).toBe(2);
    // live claim (expiresAt in the future) ⇒ CONFLICT
    app.storage.seed({ [Keys.cfgClaim('PK', 3)]: { at: now, expiresAt: now + 60_000 } });
    const blocked = await saveSettings(app.deps, 'PK', 2, { ...input, windowHours: 31 });
    expect(!blocked.success && blocked.error.code).toBe('CONFLICT');
  });

  it('settings: two writers racing over a stale claim still produce exactly one winner', async () => {
    for (let i = 0; i < 5; i++) {
      const app = createTestApp({ ...OPTS, storage: { lingerMs: LINGER } });
      await app.enable();
      const input = toSettingsInput(defaultSettings());
      app.storage.failNext('set', undefined, { times: 1 });
      await saveSettings(app.deps, 'PK', 1, { ...input, windowHours: 40 }); // crashed writer leaves a claim
      await app.clock.advance(61_000);
      const results = await Promise.all([
        saveSettings(app.deps, 'PK', 1, { ...input, windowHours: 50 }),
        saveSettings(app.deps, 'PK', 1, { ...input, windowHours: 60 }),
      ]);
      expect(results.filter((r) => r.success)).toHaveLength(1);
      const codes = results.map((r) => (r.success ? 'ok' : r.error.code)).sort();
      expect(codes).toEqual(['CONFLICT', 'ok']);
    }
  });

  it('publish: a claim past its logical expiry is taken over even when the holder run still looks alive', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const runId = started.data.runId;
    await app.drain({ limit: runRecord(app, runId).chunkTotal });
    const mine = app.storage.dump()[Keys.run('PK', runId)] as object;
    // a "live-looking" (processing) run that crashed long ago left a claim whose logical expiry has passed
    await app.storage.set(Keys.run('PK', 'zomb9999'), { ...mine, runId: 'zomb9999' });
    app.storage.seed({
      [Keys.publishClaim('PK', 1)]: { runId: 'zomb9999', expiresAt: app.clock.now() - 1 },
    });
    await app.drain();
    expect(runRecord(app, runId).status).toBe('completed');
  });

  it('lease: an expired lease the platform has not swept yet (invisible but blocking) is cleared, not an eternal ALREADY_RUNNING', async () => {
    const app = createTestApp({ ...OPTS, storage: { lingerMs: LINGER } });
    await app.enable();
    expect((await acquireLease(app.deps, 'PK', 'run-a1')).success).toBe(true);
    await app.clock.advance(21 * 60_000);
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);
    const b = await acquireLease(app.deps, 'PK', 'run-b2');
    expect(b.success && b.data.acquired).toBe(true);
    // a real, live holder is still respected
    const c = await acquireLease(app.deps, 'PK', 'run-c3');
    expect(c.success && c.data).toEqual({ acquired: false, holderRunId: 'run-b2' });
  });
});
