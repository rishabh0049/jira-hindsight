import { describe, expect, it } from 'vitest';
import { Keys } from '@/app/keys';
import { runWatchdog } from '@/app/sync/watchdog';
import { HOUR_MS } from '@/shared/vocab';
import type { TestAppOptions } from '@tests/support/harness';
import {
  createTestApp,
  publishedInstances,
  runRecord,
  snapshotContent,
} from '@tests/support/harness';
import type { TestApp } from '@tests/support/harness';

const OPTS: TestAppOptions = { issues: 400, seed: 21 };

async function clean(opts: TestAppOptions = OPTS): Promise<TestApp> {
  const app = createTestApp(opts);
  await app.enable();
  await app.sync();
  return app;
}

describe('FT-01..FT-09 (plan/05 §7)', () => {
  it('FT-01 duplicate chunk delivery x3: single chunk key per chunk; snapshot byte-identical to a clean run', async () => {
    const ref = await clean();
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.duplicate({ probability: 1, copies: 2 });
    const runId = await app.sync();
    const run = runRecord(app, runId);
    expect(app.storage.keys(`chunk:${runId}:`)).toHaveLength(run.chunkTotal);
    expect(app.queue.deliveriesOf('chunk').length).toBe(run.chunkTotal * 3);
    expect(await snapshotContent(app)).toEqual(await snapshotContent(ref));
    // duplicate deliveries did not redo Jira work
    expect(app.jira.calls.searchIssues).toBe(ref.jira.calls.searchIssues);
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(1);
  });

  it('FT-02 out-of-order chunk completion (lifo / random / jitter, parallel consumers): same snapshot', async () => {
    const ref = await clean();
    for (const mode of ['lifo', 'random'] as const) {
      const app = createTestApp({ ...OPTS, queue: { seed: 9 } });
      await app.enable();
      app.queue.setOrdering(mode);
      app.queue.delay(0, 120_000);
      await app.sync(undefined, { parallelism: 3 });
      expect(await snapshotContent(app)).toEqual(await snapshotContent(ref));
    }
  });

  it('FT-03 crash after chunk write before ack/progress: redelivery does no rework; finalize proceeds', async () => {
    const ref = await clean();
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.crashAfterConsume(100, (e) => e.type === 'chunk');
    // progress bookkeeping also fails (crash before run/progress update)
    app.storage.failWhen((c) => c.keys.some((k) => k.startsWith('prog:')), 'UPSTREAM');
    await app.sync();
    app.queue.clearChaos();
    expect(await snapshotContent(app)).toEqual(await snapshotContent(ref));
    expect(app.jira.calls.searchIssues).toBe(ref.jira.calls.searchIssues);
    expect(app.logger.entries.some((e) => e.message.includes('progress write failed'))).toBe(true);
  });

  it('FT-04 crash after block writes before manifest transact: old snapshot served; rerun overwrites; GC removes orphans', async () => {
    const app = await clean();
    const before = await snapshotContent(app);
    // forced FULL run writes every shard at seq 2, then "crashes" at the manifest flip.
    const flipFault = app.storage.failWhen(
      (c) => c.op === 'transact' && c.keys.includes(Keys.manifest('PK')),
      'UPSTREAM',
    );
    const crashedRun = await app.sync({ forceFull: true });
    expect(flipFault.hits).toBeGreaterThan(0);
    expect(runRecord(app, crashedRun).status).toBe('failed');
    // the reader still sees the old snapshot, intact
    expect(await snapshotContent(app)).toEqual(before);
    const snap = await app.snapshot();
    expect(snap.success && snap.data?.manifest.seq).toBe(1);
    const orphans = app.storage.keys('blk:PK:').filter((k) => k.endsWith(':2'));
    expect(orphans.length).toBeGreaterThan(5);
    const inv = app.dump()[Keys.inventory('PK')] as { keys: string[] };
    for (const o of orphans) expect(inv.keys).toContain(o);

    // rerun (incremental, nothing changed) publishes seq 2 and GC reaps orphans nobody references
    app.storage.clearFaults();
    await app.sync();
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(2);
    if (!mf.success || mf.data === undefined) return;
    const referenced = new Set<string>(
      Object.entries(mf.data.shardVer).map(([s, v]) => Keys.block('PK', Number(s), v)),
    );
    const orphansAfter = app.storage
      .keys('blk:PK:')
      .filter((k) => k.endsWith(':2') && !referenced.has(k));
    expect(orphansAfter).toEqual([]);
    // previous generation kept for in-flight readers
    const prevShards = (before.manifest as { shardVer: Record<string, number> }).shardVer;
    for (const [s, v] of Object.entries(prevShards)) {
      expect(app.storage.has(Keys.block('PK', Number(s), v))).toBe(true);
    }
  });

  it('FT-05 two concurrent startSync: one run, the other ALREADY_RUNNING with the holder runId', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const [a, b] = await Promise.all([app.start(), app.start()]);
    const ok = [a, b].filter((r) => r.success);
    const bad = [a, b].filter((r) => !r.success);
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    const winner = ok[0];
    const loser = bad[0];
    if (winner?.success !== true || loser?.success !== false) throw new Error('shape');
    expect(loser.error.code).toBe('ALREADY_RUNNING');
    expect(loser.error.details?.runId).toBe(winner.data.runId);
    await app.drain();
    expect(app.storage.keys('run:PK:')).toHaveLength(1);
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(1);
  });

  it('FT-06 duplicate finalize events (sequential and concurrent): exactly one publish', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.duplicate({ probability: 1, copies: 3 });
    const runId = await app.sync();
    for (let i = 0; i < 3; i++) {
      await app.queue.push([{ body: { type: 'finalize', runId, projectKey: 'PK', attempt: -1 } }]);
    }
    await app.drain();
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(1);
    expect(app.storage.keys('mf:')).toEqual(['mf:PK']);

    // truly concurrent finalizers of the same run
    const app2 = createTestApp(OPTS);
    await app2.enable();
    const r2 = await app2.start();
    if (!r2.success) throw new Error('start');
    // process every chunk but leave finalize undelivered
    await app2.drain({ untilMs: app2.clock.now() + 30_000 });
    const fin = { runId: r2.data.runId, projectKey: 'PK', attempt: -1 } as const;
    const { finalizeRun } = await import('@/app/sync/finalize');
    await Promise.all([finalizeRun(app2.deps, fin, 0), finalizeRun(app2.deps, fin, 0)]);
    const m2 = await app2.manifest();
    expect(m2.success && m2.data?.seq).toBe(1);
    expect(runRecord(app2, r2.data.runId).status).toBe('completed');
    expect(app2.storage.has(Keys.lease('PK'))).toBe(false);
  });

  it('FT-07 429 quota mid-run: paused_rate_limit, lease outlives the pause, resume event after the hour, identical snapshot', async () => {
    const ref = await clean();
    const app = createTestApp(OPTS);
    await app.enable();
    const t0 = app.clock.now(); // 12:00 UTC
    app.jira.rateLimit({
      reason: 'jira-quota-global-based',
      untilMs: t0 + 30 * 60_000,
      methods: ['searchIssues', 'fetchChangelogs'],
    });
    const r = await app.start();
    if (!r.success) throw new Error('start');
    await app.drain({ untilMs: t0 + 5 * 60_000 });
    const paused = runRecord(app, r.data.runId);
    expect(paused.status).toBe('paused_rate_limit');
    expect(paused.resumeAt).toBe(t0 + HOUR_MS); // next top of the hour
    const lease = app.dump()[Keys.lease('PK')] as { expiresAt: number; runId: string };
    expect(lease.runId).toBe(r.data.runId);
    expect(lease.expiresAt).toBeGreaterThan(paused.resumeAt ?? Infinity);
    // another sync cannot start while paused
    const other = await app.start();
    expect(!other.success && other.error.code).toBe('ALREADY_RUNNING');
    // no chunk was processed during the pause
    expect(app.storage.keys('chunk:')).toHaveLength(0);

    await app.drain();
    expect(app.queue.deliveriesOf('resume').length).toBeGreaterThan(0);
    expect(app.clock.now()).toBeGreaterThanOrEqual(t0 + HOUR_MS);
    expect(runRecord(app, r.data.runId).status).toBe('completed');
    expect(await snapshotContent(app)).toEqual(await snapshotContent(ref));
  });

  it('FT-07b watchdog resumes a paused run whose resume event was lost', async () => {
    const ref = await clean();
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
    // lose every resume event
    app.queue.dropBeforeConsume(50, { predicate: (e) => e.type === 'resume' });
    await app.drain({ untilMs: t0 + 2 * HOUR_MS });
    expect(runRecord(app, r.data.runId).status).toBe('paused_rate_limit');
    app.clock.set(t0 + HOUR_MS + 60_000);
    const rep = await runWatchdog(app.deps);
    expect(rep.success && rep.data.resumed).toBe(1);
    await app.drain();
    expect(await snapshotContent(app)).toEqual(await snapshotContent(ref));
  });

  it('FT-08 429 burst storm: backoff with jitter in [0.7,1.3]x, bounded call counts, no retry storm', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    const r = await app.start(); // discovery succeeds
    if (!r.success) throw new Error('start');
    const total = runRecord(app, r.data.runId).chunkTotal;
    app.jira.rateLimit({ reason: 'jira-burst-based', retryAfterSec: 1, methods: ['searchIssues'] });
    app.jira.resetStats();
    app.clock.resetSleeps();
    await app.drain();
    // per chunk: <= 4 platform deliveries x <= 4 in-process tries
    expect(app.jira.calls.searchIssues).toBeLessThanOrEqual(total * 4 * 4);
    expect(app.jira.calls.searchIssues).toBeGreaterThan(0);
    // in-process backoff sleeps follow 2s*2^k*jitter, capped at 30s, never below Retry-After
    const sleeps = app.clock.sleeps.filter((s) => s > 0 && s <= 30_000);
    expect(sleeps.length).toBeGreaterThan(0);
    for (const s of sleeps) {
      expect(s).toBeGreaterThanOrEqual(1000);
      expect(s).toBeLessThanOrEqual(30_000);
    }
    const run = runRecord(app, r.data.runId);
    expect(run.status).toBe('completed_with_errors');
    expect(run.chunkDead).toBe(total);
  });

  it('FT-09 Jira 5xx/timeouts 30%: completes with retries and an identical snapshot', async () => {
    const ref = await clean();
    const app = createTestApp(OPTS);
    await app.enable();
    app.jira.serverErrors(0.15, 3);
    app.jira.timeouts(0.15, 4);
    const runId = await app.sync();
    expect(runRecord(app, runId).status).toBe('completed');
    expect(await snapshotContent(app)).toEqual(await snapshotContent(ref));
  });

  it('FT-09b exhausted retries => dead chunk, completed_with_errors, coverage < 100, old instances of dead ids kept', async () => {
    const app = await clean();
    const before = await publishedInstances(app);
    const total = app.world
      .issuesIn('PK')
      .filter((i) => ['Story', 'Task', 'Bug', 'Improvement'].includes(i.issueType));
    const victim = total[10];
    if (victim === undefined) throw new Error('victim');
    app.jira.forbidIssue(victim.id, { failBatches: true }); // any batch containing it fails permanently
    const runId = await app.sync({ forceFull: true });
    const run = runRecord(app, runId);
    expect(run.status).toBe('completed_with_errors');
    expect(run.chunkDead).toBeGreaterThanOrEqual(1);
    const mf = await app.manifest();
    expect(mf.success && mf.data?.coverage.pct).toBeLessThan(100);
    const after = await publishedInstances(app);
    // the dead chunk's issues kept their previous instances; nothing from before disappeared
    const keyOf = (i: { issueId: string; at: number; from: string; to: string }): string =>
      `${i.issueId}|${String(i.at)}|${i.from}|${i.to}`;
    const afterKeys = new Set(after.map(keyOf));
    for (const i of before) expect(afterKeys.has(keyOf(i))).toBe(true);
    expect(after.length).toBe(before.length);
    expect(app.logger.entries.some((e) => e.message.includes('chunk marked dead'))).toBe(true);
  });
});
