/**
 * Independent distributed-systems audit regressions (sync/publish):
 *  - AUD-1 the incremental discovery window is anchored on the previous run's DISCOVERY watermark, not on its publish
 *    time (a run that takes hours — rate-limit pause, huge project — must not open a gap).
 *  - AUD-2 the manifest coverage describes the whole snapshot after an incremental sync (never "0 of 0").
 */
import { describe, expect, it } from 'vitest';
import { HOUR_MS } from '@/shared/vocab';
import { Rng } from '@tests/support/fakes';
import { createTestApp, publishedInstances, runRecord } from '@tests/support/harness';

describe('AUD-1 incremental window is anchored on the previous discovery watermark', () => {
  it('an issue changed after its chunk was processed but before a slow publish is picked up by the next incremental', async () => {
    const app = createTestApp({ issues: 300, seed: 11 });
    await app.enable();
    const started = await app.start();
    if (!started.success) throw new Error('start');
    const first = runRecord(app, started.data.runId);
    const watermark = first.watermarkAt;

    // every chunk is processed, the finalize poll is still pending (a slow run: paused / throttled / huge)
    await app.drain({ limit: first.chunkTotal });
    expect(runRecord(app, started.data.runId).status).toBe('processing');

    // issues change AFTER their chunk was read, 30 minutes after the watermark…
    const w = app.world;
    const rng = new Rng(5);
    const pool = w.issuesIn('PK').filter((i) => i.issueType !== 'Epic');
    const stages = ['To Do', 'In Progress', 'In Review', 'Done'];
    let step = 0;
    for (const issue of rng.shuffle(pool).slice(0, 30)) {
      const target = rng.pick(stages);
      if (w.status(issue.statusId)?.name !== target) {
        w.transition(issue.id, target, watermark + 30 * 60_000 + step++ * 60_000, w.people.bob);
      }
    }
    // …and the run only publishes three hours after its watermark
    await app.clock.advance(3 * HOUR_MS);
    await app.drain();
    expect(runRecord(app, started.data.runId).status).toBe('completed');

    await app.clock.advance(HOUR_MS);
    const secondId = await app.sync();
    const second = runRecord(app, secondId);
    expect(second.type).toBe('incremental');
    expect(second.issueTotal).toBeGreaterThan(0);

    const fresh = createTestApp({
      world: w.clone(),
      clockStart: second.watermarkAt,
      cryptoSeed: 'other',
    });
    await fresh.enable();
    await fresh.sync();
    expect(await publishedInstances(app)).toEqual(await publishedInstances(fresh));
  }, 120_000);

  it('the manifest records the discovery watermark of the run that produced it', async () => {
    const app = createTestApp({ issues: 120, seed: 12 });
    await app.enable();
    const runId = await app.sync();
    const mf = await app.manifest();
    expect(mf.success && mf.data?.watermarkAt).toBe(runRecord(app, runId).watermarkAt);
  });
});

describe('AUD-2 incremental coverage describes the whole snapshot', () => {
  it('a no-change incremental keeps the analysed/eligible totals of the previous snapshot', async () => {
    const app = createTestApp({ issues: 400, seed: 3 });
    await app.enable();
    await app.sync();
    const m1 = await app.manifest();
    if (!m1.success || m1.data === undefined) throw new Error('m1');
    expect(m1.data.coverage.eligible).toBeGreaterThan(100);

    const runId = await app.sync();
    expect(runRecord(app, runId).type).toBe('incremental');
    expect(runRecord(app, runId).issueTotal).toBe(0);
    const m2 = await app.manifest();
    if (!m2.success || m2.data === undefined) throw new Error('m2');
    expect(m2.data.coverage).toEqual(m1.data.coverage);
  });

  it('an incremental that analyses a handful of issues still reports the project-wide totals', async () => {
    const app = createTestApp({ issues: 400, seed: 3 });
    await app.enable();
    await app.sync();
    const m1 = await app.manifest();
    if (!m1.success || m1.data === undefined) throw new Error('m1');

    const w = app.world;
    const issue = w.issuesIn('PK').find((i) => i.issueType === 'Story');
    if (issue === undefined) throw new Error('story');
    w.editDescription(issue.id, 'y'.repeat(500), app.clock.now() + 60_000, w.people.bob);
    await app.clock.advance(2 * HOUR_MS);
    const runId = await app.sync();
    const run = runRecord(app, runId);
    expect(run.type).toBe('incremental');
    expect(run.issueTotal).toBeGreaterThan(0);
    expect(run.issueTotal).toBeLessThan(20);
    const m2 = await app.manifest();
    if (!m2.success || m2.data === undefined) throw new Error('m2');
    expect(m2.data.coverage.eligible).toBeGreaterThanOrEqual(m1.data.coverage.eligible);
    expect(m2.data.coverage.analyzed).toBeGreaterThanOrEqual(m1.data.coverage.analyzed);
    expect(m2.data.coverage.pct).toBe(100);
  });

  it('failures of an incremental run lower the carried-forward coverage (never over-claims)', async () => {
    const app = createTestApp({ issues: 400, seed: 3 });
    await app.enable();
    await app.sync();
    const m1 = await app.manifest();
    if (!m1.success || m1.data === undefined) throw new Error('m1');

    const w = app.world;
    const story = w.issuesIn('PK').find((i) => i.issueType === 'Story');
    if (story === undefined) throw new Error('story');
    w.editDescription(story.id, 'z'.repeat(500), app.clock.now() + 60_000, w.people.bob);
    app.jira.forbidIssue(story.id); // the app can no longer read it
    await app.clock.advance(2 * HOUR_MS);
    await app.sync();
    const m2 = await app.manifest();
    if (!m2.success || m2.data === undefined) throw new Error('m2');
    expect(m2.data.coverage.analyzed).toBe(m1.data.coverage.analyzed - 1);
    expect(m2.data.coverage.eligible).toBe(m1.data.coverage.eligible);
    expect(m2.data.coverage.pct).toBeLessThan(100);
  });
});

describe('AUD-10 the manifest reports the stored size of the snapshot (source of "estimated storage")', () => {
  it('storageBytes equals the stored size of every key the manifest references, after full and incremental syncs', async () => {
    const app = createTestApp({ issues: 300, seed: 9 });
    await app.enable();
    const referenced = async (): Promise<number> => {
      const mf = await app.manifest();
      if (!mf.success || mf.data === undefined) throw new Error('mf');
      const dump = app.storage.dump();
      const keys = [mf.data.keys.agg, mf.data.keys.gd, mf.data.keys.rp];
      for (const [shard, ver] of Object.entries(mf.data.shardVer)) {
        keys.push(`blk:PK:${shard}:${String(ver)}`);
      }
      expect(mf.data.storageBytes).toBeGreaterThan(0);
      return keys.reduce((n, k) => n + Buffer.byteLength(JSON.stringify(dump[k]), 'utf8'), 0);
    };
    await app.sync();
    expect((await app.manifest()).success && (await app.manifest()).success).toBe(true);
    const first = await app.manifest();
    expect(first.success && first.data?.storageBytes).toBe(await referenced());
    await app.clock.advance(2 * HOUR_MS);
    await app.sync();
    const second = await app.manifest();
    expect(second.success && second.data?.storageBytes).toBe(await referenced());
  });
});
