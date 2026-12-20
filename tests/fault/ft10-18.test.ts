import { describe, expect, it } from 'vitest';
import { Keys } from '@/app/keys';
import { loadSnapshot } from '@/app/publish/manifest';
import { runWatchdog } from '@/app/sync/watchdog';
import {
  createTestApp,
  publishedInstances,
  runRecord,
  snapshotContent,
} from '@tests/support/harness';
import type { TestAppOptions, TestApp } from '@tests/support/harness';
import { decodeBlock } from '@/core/codec';
import { decodeBlob } from '@/core/codec';
import { realCompressor } from '@tests/support/fakes';
import type { StoragePort } from '@/app/ports';
import { HOUR_MS } from '@/shared/vocab';

const OPTS: TestAppOptions = { issues: 400, seed: 21 };

async function clean(opts: TestAppOptions = OPTS): Promise<TestApp> {
  const app = createTestApp(opts);
  await app.enable();
  await app.sync();
  return app;
}
const keyOf = (i: { issueId: string; at: number; from: string; to: string }): string =>
  `${i.issueId}|${String(i.at)}|${i.from}|${i.to}`;

describe('FT-10..FT-18 (plan/05 §7)', () => {
  it('FT-10 403 on a single issue: skipped, counted in errors, everything else unchanged', async () => {
    const ref = await clean();
    const app = createTestApp(OPTS);
    await app.enable();
    const story = app.world.issuesIn('PK').find((i) => i.issueType === 'Story');
    if (story === undefined) throw new Error('story');
    app.jira.forbidIssue(story.id);
    const runId = await app.sync();
    const run = runRecord(app, runId);
    expect(run.status).toBe('completed');
    expect(run.errors).toContainEqual({ code: 'ISSUE_UNAVAILABLE', count: 1 });
    const refK = new Set(
      (await publishedInstances(ref)).filter((i) => i.issueId !== story.id).map(keyOf),
    );
    const got = new Set((await publishedInstances(app)).map(keyOf));
    expect(got).toEqual(refK);
    const mf = await app.manifest();
    expect(mf.success && mf.data?.coverage.pct).toBeLessThan(100);
  });

  it('FT-11 project inaccessible: run failed(PROJECT_INACCESSIBLE), lease released, previous snapshot still served', async () => {
    const app = await clean();
    const before = await snapshotContent(app);
    app.jira.inaccessibleProject('PK');
    const r = await app.start();
    expect(!r.success && r.error.code).toBe('PROJECT_INACCESSIBLE');
    const ring = app.dump()[Keys.runs('PK')] as { status: string; failureCode?: string }[];
    expect(ring[0]).toMatchObject({ status: 'failed', failureCode: 'PROJECT_INACCESSIBLE' });
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);
    expect(await snapshotContent(app)).toEqual(before);
    const snap = await app.snapshot();
    expect(snap.success && snap.data?.manifest.seq).toBe(1);
  });

  it('FT-11b project becomes inaccessible mid-run: chunk fails the run, lease released', async () => {
    const app = await clean();
    const r = await app.start();
    if (!r.success) throw new Error('start');
    app.jira.failWhen((c) => c.method === 'searchIssues', {
      kind: 'PROJECT_INACCESSIBLE',
      status: 403,
      message: 'forbidden',
    });
    await app.drain();
    const run = runRecord(app, r.data.runId);
    expect(run.status).toBe('failed');
    expect(run.failureCode).toBe('PROJECT_INACCESSIBLE');
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(1);
  });

  it('FT-12 handler deadline hit mid-chunk: continuation parts, no timeout, identical snapshot', async () => {
    const opts: TestAppOptions = { ...OPTS, jira: { commentCap: 1 } };
    const ref = await clean(opts);
    const app = createTestApp(opts);
    await app.enable();
    let slow = true;
    app.jira.beforeCall(async (ctx) => {
      if (slow && ctx.method === 'fetchComments') await app.clock.advance(40_000);
    });
    const runId = await app.sync();
    slow = false;
    expect(ref.jira.calls.fetchComments).toBeGreaterThan(5);
    const parts = app.queue.pushedBodies('chunk').filter((c) => c.part > 0);
    expect(parts.length).toBeGreaterThan(0);
    expect(app.queue.deadLetters).toHaveLength(0);
    expect(runRecord(app, runId).status).toBe('completed');
    expect(await snapshotContent(app)).toEqual(await snapshotContent(ref));
    // markers: every non-final part says "continues"
    const markers = app.storage.keys(`cd:${runId}:`);
    expect(markers.length).toBeGreaterThan(runRecord(app, runId).chunkTotal);
  });

  it('FT-12b a chunk that never finishes within the bounded continuation chain is given up as dead (run still completes)', async () => {
    const app = createTestApp({ ...OPTS, jira: { commentCap: 1 } });
    await app.enable();
    app.jira.beforeCall(async (ctx) => {
      if (ctx.method === 'fetchComments') await app.clock.advance(120_000);
    });
    const runId = await app.sync();
    const run = runRecord(app, runId);
    expect(run.status).toBe('completed_with_errors');
    expect(run.chunkDead).toBeGreaterThan(0);
    const maxPart = Math.max(...app.queue.pushedBodies('chunk').map((c) => c.part));
    expect(maxPart).toBeLessThan(6);
  });

  it('FT-13 corrupt block: CORRUPT_BLOCK, previous manifest served, next sync forced FULL', async () => {
    const app = await clean();
    const mf0 = await app.manifest();
    if (!mf0.success || mf0.data === undefined) throw new Error('mf');
    const [shard, ver] = Object.entries(mf0.data.shardVer)[0] ?? ['0', 1];
    await app.storage.set(Keys.block('PK', Number(shard), ver), 'not-a-valid-block');
    // touch an issue so the incremental run has something to merge
    const issue = app.world.issuesIn('PK').find((i) => i.issueType === 'Story');
    if (issue === undefined) throw new Error('issue');
    app.world.addLabel(issue.id, 'x', app.clock.now() + 1000, app.world.people.bob);
    await app.clock.advance(HOUR_MS);
    const runId = await app.sync();
    const run = runRecord(app, runId);
    expect(run.type).toBe('incremental');
    expect(run.status).toBe('failed');
    expect(run.failureCode).toBe('CORRUPT_BLOCK');
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);
    // the manifest is untouched and the readers (agg/gd/rp) still work
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(1);
    const snap = await app.snapshot();
    expect(snap.success && snap.data?.agg).toBeTruthy();
    // next sync is FULL and repairs the snapshot
    const r2 = await app.sync();
    expect(runRecord(app, r2).type).toBe('full');
    expect(runRecord(app, r2).status).toBe('completed');
    expect(await publishedInstances(app)).not.toHaveLength(0);
  });

  it('FT-14 KVS write throttled: backoff/retry, completes with identical snapshot', async () => {
    const ref = await clean();
    const app = createTestApp(OPTS);
    await app.enable();
    const f1 = app.storage.failWhen(
      (c) => c.op === 'transact' && c.keys.some((k) => k.startsWith('chunk:')),
      'RATE_LIMITED',
      { times: 4 },
    );
    const f2 = app.storage.failWhen(
      (c) => c.op === 'set' && c.keys.some((k) => k.startsWith('blk:')),
      'RATE_LIMITED',
      { times: 2 },
    );
    const runId = await app.sync();
    expect(f1.hits).toBe(4);
    expect(f2.hits).toBe(2);
    expect(runRecord(app, runId).status).toBe('completed');
    expect(await snapshotContent(app)).toEqual(await snapshotContent(ref));
    expect(app.queue.deadLetters).toHaveLength(0);
  });

  it('FT-14b real KVS write-rate limit (writes/min) is survived', async () => {
    const ref = await clean();
    const app = createTestApp({ ...OPTS, storage: { writesPerMinute: 60 } });
    await app.enable();
    await app.sync();
    expect(await snapshotContent(app)).toEqual(await snapshotContent(ref));
  });

  it('FT-15 capacity exceeded: STORAGE_LIMIT failure, nothing published, old snapshot intact', async () => {
    const app = await clean();
    const before = await snapshotContent(app);
    app.storage.failWhen((c) => c.keys.some((k) => k.startsWith('blk:')), 'STORAGE_LIMIT');
    const runId = await app.sync({ forceFull: true });
    const run = runRecord(app, runId);
    expect(run.status).toBe('failed');
    expect(run.failureCode).toBe('STORAGE_LIMIT');
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);
    app.storage.clearFaults();
    expect(await snapshotContent(app)).toEqual(before);
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(1);
  });

  it('FT-16 settings changed mid-run: run pinned to its settings; manifest hash old => UI can flag; next sync is FULL', async () => {
    const app = createTestApp(OPTS);
    const s0 = await app.enable();
    const r = await app.start();
    if (!r.success) throw new Error('start');
    const hashAtStart = runRecord(app, r.data.runId).settingsHash;
    const s1 = await app.changeSettings({ windowHours: 24, lossThreshold: 40 });
    expect(s1.version).toBe(s0.version + 1);
    await app.drain();
    const run = runRecord(app, r.data.runId);
    expect(run.status).toBe('completed');
    expect(run.settings.windowHours).toBe(72);
    const mf = await app.manifest();
    if (!mf.success || mf.data === undefined) throw new Error('mf');
    expect(mf.data.settingsHash).toBe(hashAtStart);
    expect(mf.data.windowHours).toBe(72);
    expect(mf.data.lossThreshold).toBe(25);
    const { settingsHash } = await import('@/app/settings/service');
    expect(settingsHash(s1, app.deps)).not.toBe(mf.data.settingsHash);
    const r2 = await app.sync();
    expect(runRecord(app, r2).type).toBe('full');
  });

  it('FT-17 watchdog on a stuck run: missing chunks re-pushed (<=2) then failed(STUCK), lease freed', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.dropBeforeConsume(10_000, { predicate: (e) => e.type === 'chunk' });
    const r = await app.start();
    if (!r.success) throw new Error('start');
    await app.drain({ untilMs: app.clock.now() + 5 * 60_000 });
    expect(runRecord(app, r.data.runId).status).toBe('processing');
    const total = runRecord(app, r.data.runId).chunkTotal;

    const sweep = async (): Promise<{ repushed: number; failed: number }> => {
      await app.clock.advance(31 * 60_000);
      const rep = await runWatchdog(app.deps);
      if (!rep.success) throw new Error('wd');
      await app.drain({ untilMs: app.clock.now() + 5 * 60_000 });
      return rep.data;
    };
    expect((await sweep()).repushed).toBe(1);
    expect((await sweep()).repushed).toBe(1);
    expect(app.queue.pushedBodies('chunk').length).toBe(total * 3); // initial + 2 re-pushes, never more
    const third = await sweep();
    expect(third.failed).toBe(1);
    const run = runRecord(app, r.data.runId);
    expect(run.status).toBe('failed');
    expect(run.failureCode).toBe('STUCK');
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);
    app.queue.clearChaos();
    const again = await app.start();
    expect(again.success).toBe(true);
  });

  it('FT-17b watchdog heals a run whose chunk events were lost (re-push completes it)', async () => {
    const ref = await clean();
    const app = createTestApp(OPTS);
    await app.enable();
    app.queue.dropBeforeConsume(10_000, { predicate: (e) => e.type === 'chunk' });
    const r = await app.start();
    if (!r.success) throw new Error('start');
    await app.drain({ untilMs: app.clock.now() + 5 * 60_000 });
    app.queue.clearChaos();
    await app.clock.advance(31 * 60_000);
    const rep = await runWatchdog(app.deps);
    expect(rep.success && rep.data.repushed).toBe(1);
    await app.drain();
    expect(await snapshotContent(app)).toEqual(await snapshotContent(ref));
  });

  it('FT-18 GC race: reader whose manifest is stale gets correct data on the retry, or STALE_SNAPSHOT_RETRY — never wrong data', async () => {
    const app = createTestApp(OPTS);
    await app.enable();
    await app.sync();
    const staleMf = app.dump()[Keys.manifest('PK')];
    await app.sync();
    await app.sync(); // seq 3: GC has now removed seq-1 keys
    expect(app.storage.keys('agg:PK:')).toEqual(['agg:PK:2', 'agg:PK:3']);
    const proxy = (staleReads: number): StoragePort => {
      let n = 0;
      return {
        get: async <T>(k: string) => {
          if (k === Keys.manifest('PK') && n++ < staleReads) {
            return { success: true as const, data: staleMf as T };
          }
          return app.storage.get<T>(k);
        },
        getMany: (ks) => app.storage.getMany(ks),
        set: (k, v, o) => app.storage.set(k, v, o),
        setIfAbsent: (k, v, o) => app.storage.setIfAbsent(k, v, o),
        delete: (k) => app.storage.delete(k),
        transact: (ops) => app.storage.transact(ops),
      };
    };
    const mk = (stale: number) => ({
      storage: proxy(stale),
      compressor: realCompressor,
      logger: app.logger,
    });
    const once = await loadSnapshot(mk(1), 'PK', { agg: true });
    expect(once.success && once.data?.manifest.seq).toBe(3);
    const twice = await loadSnapshot(mk(2), 'PK', { agg: true });
    expect(!twice.success && twice.error.code).toBe('STALE_SNAPSHOT_RETRY');
    expect(!twice.success && twice.error.retryable).toBe(true);
  });

  it('invariant: no reader ever observes a partial snapshot while syncs run concurrently', async () => {
    const app = createTestApp({ ...OPTS, issues: 200 });
    await app.enable();
    await app.sync();
    app.storage.latency(5);
    let stop = false;
    const observed: number[] = [];
    const violations: string[] = [];
    const reader = async (): Promise<void> => {
      while (!stop) {
        const mf = await app.manifest();
        if (mf.success && mf.data !== undefined) {
          const m = mf.data;
          observed.push(m.seq);
          for (const k of [m.keys.agg, m.keys.gd, m.keys.rp]) {
            const v = await app.storage.get<string>(k);
            if (
              !v.success ||
              typeof v.data !== 'string' ||
              !decodeBlob(v.data, { compressor: realCompressor }).success
            ) {
              violations.push(`seq ${String(m.seq)} missing/corrupt ${k}`);
            }
          }
          for (const [s, ver] of Object.entries(m.shardVer)) {
            const v = await app.storage.get<string>(Keys.block('PK', Number(s), ver));
            if (
              !v.success ||
              typeof v.data !== 'string' ||
              !decodeBlock(v.data, { compressor: realCompressor }).success
            ) {
              violations.push(`seq ${String(m.seq)} missing/corrupt block ${s}`);
            }
          }
        }
        await app.clock.sleep(30_000);
      }
    };
    const writer = async (): Promise<void> => {
      for (let i = 0; i < 3; i++) {
        const issue = app.world.issuesIn('PK').find((x) => x.issueType === 'Story');
        if (issue === undefined) break;
        app.world.addLabel(issue.id, `l${String(i)}`, app.clock.now() + 1000, app.world.people.bob);
        await app.clock.advance(HOUR_MS);
        await app.sync(i === 1 ? { forceFull: true } : undefined);
      }
      stop = true;
    };
    await Promise.all([reader(), writer()]);
    expect(violations).toEqual([]);
    expect(new Set(observed).size).toBeGreaterThanOrEqual(3);
    expect(observed.every((s, i) => i === 0 || s >= (observed[i - 1] ?? 0))).toBe(true);
  }, 60_000);
});
