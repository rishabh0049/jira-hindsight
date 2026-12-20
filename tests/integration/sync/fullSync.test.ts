import { describe, expect, it } from 'vitest';
import { Keys } from '@/app/keys';
import { RunSchema } from '@/app/records';
import { directAggregate, createTestApp } from '@tests/support/harness';

describe('full sync (in-memory everything, real core)', () => {
  it('publishes manifest/blocks/agg/gd/rp, coverage 100%, and equals a direct core computation', async () => {
    const app = createTestApp({ issues: 1300, seed: 11 });
    await app.enable();
    const runId = await app.sync();

    const mfR = await app.manifest();
    expect(mfR.success).toBe(true);
    const mf = mfR.success ? mfR.data : undefined;
    expect(mf).toBeDefined();
    if (mf === undefined) return;
    expect(mf.seq).toBe(1);
    expect(mf.coverage.pct).toBe(100);
    expect(mf.coverage.analyzed).toBe(mf.coverage.eligible);
    expect(mf.coverage.analyzed).toBeGreaterThanOrEqual(1000);
    expect(mf.runId).toBe(runId);
    expect(Object.keys(mf.shardVer).length).toBeGreaterThan(8);
    for (const k of [mf.keys.agg, mf.keys.gd, mf.keys.rp]) expect(app.storage.has(k)).toBe(true);
    for (const [s, v] of Object.entries(mf.shardVer)) {
      expect(app.storage.has(Keys.block('PK', Number(s), v))).toBe(true);
    }

    const run = RunSchema.parse(app.dump()[Keys.run('PK', runId)]);
    expect(run.status).toBe('completed');
    expect(run.finalSeq).toBe(1);
    expect(app.storage.has(Keys.lease('PK'))).toBe(false);

    const snap = await app.snapshot();
    expect(snap.success && snap.data?.agg).toBeTruthy();
    if (!snap.success || snap.data?.agg === undefined) return;

    // differential: app output === direct core computation
    const direct = await directAggregate(app, runId);
    expect(direct.agg.edges.length).toBeGreaterThan(3);
    expect(JSON.parse(JSON.stringify(snap.data.agg))).toEqual(
      JSON.parse(JSON.stringify(direct.agg)),
    );
    for (const e of snap.data.agg.edges) {
      const d = direct.agg.edges.find((x) => x.id === e.id);
      expect(d && [d.n, d.k, d.rate]).toEqual([e.n, e.k, e.rate]);
    }
    expect(snap.data.guard).toBeDefined();
    expect(snap.data.replay).toBeDefined();
  }, 120_000);
});
