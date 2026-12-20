import { describe, expect, it } from 'vitest';
import { decodeBlock } from '@/core/codec';
import { Keys } from '@/app/keys';
import { RunSchema } from '@/app/records';
import type { Instance } from '@/core/types';
import { DAY_MS, HOUR_MS } from '@/shared/vocab';
import { Rng, realCompressor } from '@tests/support/fakes';
import {
  createTestApp,
  decodedDump,
  directAggregate,
  publishedInstances,
} from '@tests/support/harness';
import type { TestApp } from '@tests/support/harness';

const j = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
async function aggOf(app: TestApp): Promise<Record<string, unknown>> {
  const s = await app.snapshot();
  if (!s.success || s.data?.agg === undefined) throw new Error('no agg');
  return j(s.data.agg) as Record<string, unknown>;
}
const runOf = (app: TestApp, runId: string) =>
  RunSchema.parse(app.dump()[Keys.run(app.project, runId)]);
const stripTime = (o: Record<string, unknown>): Record<string, unknown> => {
  const { computedAt: _c, ...rest } = o;
  return rest;
};

describe('sync scenarios', () => {
  it('idempotence: second sync with no change => same aggregate content, seq + 1, incremental', async () => {
    const app = createTestApp({ issues: 400, seed: 3 });
    await app.enable();
    await app.sync();
    const a1 = await aggOf(app);
    const runId = await app.sync();
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(2);
    expect(runOf(app, runId).type).toBe('incremental');
    const a2 = await aggOf(app);
    expect(stripTime(a2)).toEqual(stripTime(a1));
    // no refetch of issues in the no-change incremental
    expect(runOf(app, runId).issueTotal).toBe(0);
  });

  it('pending instances close on later incremental syncs without refetch', async () => {
    const app = createTestApp({ issues: 300, seed: 4 });
    await app.enable();
    await app.sync();
    const before = (await aggOf(app)) as { overall: { pending: number } };
    expect(before.overall.pending).toBeGreaterThan(0);
    await app.clock.advance(5 * DAY_MS);
    app.jira.resetStats();
    const runId = await app.sync();
    expect(runOf(app, runId).type).toBe('incremental');
    // only the 1 h discovery overlap (EC-28) is re-fetched, never the whole project
    expect(runOf(app, runId).issueTotal).toBeLessThan(20);
    expect(app.jira.calls.searchIssues).toBeLessThanOrEqual(1);
    const after = (await aggOf(app)) as { overall: { pending: number } };
    expect(after.overall.pending).toBe(0);
    // equals a fresh full sync at the same watermark
    const fresh = createTestApp({
      world: app.world.clone(),
      clockStart: runOf(app, runId).watermarkAt,
    });
    await fresh.enable();
    await fresh.sync();
    expect(stripTime(await aggOf(app))).toEqual(stripTime(await aggOf(fresh)));
  });

  it('P-INC: incremental after random mutations equals a fresh full sync of the mutated world', async () => {
    for (const seed of [1, 2, 3]) {
      const app = createTestApp({ issues: 250, seed });
      await app.enable();
      await app.sync();
      const rng = new Rng(seed * 101);
      const w = app.world;
      const t0 = app.clock.now() + HOUR_MS;
      const pool = w.issuesIn('PK').filter((i) => i.issueType !== 'Epic');
      const stages = ['To Do', 'In Progress', 'In Review', 'Done'];
      let step = 0;
      for (const issue of rng.shuffle(pool).slice(0, 25)) {
        const at = t0 + step++ * 7 * 60_000 * 7;
        const target = rng.pick(stages);
        if (w.status(issue.statusId)?.name !== target) {
          w.transition(issue.id, target, at, w.people.bob);
        }
        if (rng.chance(0.4)) w.assign(issue.id, w.people.carol, at + 1000, w.people.bob);
        if (rng.chance(0.4))
          w.editDescription(issue.id, 'x'.repeat(rng.int(300, 600)), at + 2000, w.people.bob);
      }
      // a brand-new issue too
      w.createIssue({ at: t0 + 3 * HOUR_MS, summary: 'brand new thing' });
      await app.clock.advance(6 * HOUR_MS);
      const runId = await app.sync();
      const run = runOf(app, runId);
      expect(run.type).toBe('incremental');
      expect(run.issueTotal).toBeGreaterThan(0);
      expect(run.issueTotal).toBeLessThan(60);

      const fresh = createTestApp({
        world: w.clone(),
        clockStart: run.watermarkAt,
        cryptoSeed: 'other',
      });
      await fresh.enable();
      await fresh.sync();
      expect(stripTime(await aggOf(app))).toEqual(stripTime(await aggOf(fresh)));
      expect(await publishedInstances(app)).toEqual(await publishedInstances(fresh));
    }
  }, 120_000);

  it('settings change => full sync chosen (and snapshot reflects new settings)', async () => {
    const app = createTestApp({ issues: 150, seed: 6 });
    await app.enable();
    await app.sync();
    await app.changeSettings({ windowHours: 24 });
    const runId = await app.sync();
    const run = runOf(app, runId);
    expect(run.type).toBe('full');
    const mf = await app.manifest();
    expect(mf.success && mf.data?.windowHours).toBe(24);
    expect(mf.success && mf.data?.settingsHash).toBe(run.settingsHash);
    // direct recompute under the new pinned settings still equals
    const direct = await directAggregate(app, runId);
    expect(j(direct.agg)).toEqual(await aggOf(app));
  });

  it('EC-27: weekly full resync rule', async () => {
    const app = createTestApp({ issues: 100, seed: 8 });
    await app.enable();
    await app.sync();
    await app.clock.advance(2 * DAY_MS);
    expect(runOf(app, await app.sync()).type).toBe('incremental');
    await app.clock.advance(6 * DAY_MS);
    expect(runOf(app, await app.sync()).type).toBe('full');
  });

  it('issue-type filter restricts analysed issues', async () => {
    const app = createTestApp({ issues: 300, seed: 9 });
    await app.enable();
    await app.changeSettings({ issueTypes: ['Bug'] });
    await app.sync();
    const bugs = app.world.issuesIn('PK').filter((i) => i.issueType === 'Bug').length;
    expect(bugs).toBeGreaterThan(5);
    const mf = await app.manifest();
    expect(mf.success && mf.data?.coverage.eligible).toBe(bugs);
  });

  it('unavailable (forbidden) issues are counted and coverage < 100 (FT-10 integration view)', async () => {
    const app = createTestApp({ issues: 200, seed: 10 });
    await app.enable();
    const victims = app.world
      .issuesIn('PK')
      .filter((i) => i.issueType === 'Story')
      .slice(0, 4);
    for (const v of victims) app.jira.forbidIssue(v.id);
    const runId = await app.sync();
    const mf = await app.manifest();
    expect(mf.success && mf.data?.coverage.pct).toBeLessThan(100);
    expect(mf.success && mf.data?.coverage.eligible).toBeGreaterThan(
      (mf.success ? mf.data?.coverage.analyzed : 0) ?? 0,
    );
    const run = runOf(app, runId);
    expect(run.status).toBe('completed');
    expect(run.errors.find((e) => e.code === 'ISSUE_UNAVAILABLE')?.count).toBe(4);
    const inst = await publishedInstances(app);
    for (const v of victims) expect(inst.some((i) => i.issueId === v.id)).toBe(false);
  });

  it('exposure flags (exp: keys) reach instances and the proof', async () => {
    const app = createTestApp({ issues: 500, seed: 12 });
    await app.enable();
    const early = app.clock.now() - 80 * DAY_MS;
    for (const i of app.world.issuesIn('PK').slice(0, 200)) {
      await app.storage.set(Keys.exposure(i.id), { firstSeen: early, edge: 'define>build' });
    }
    await app.storage.set(Keys.guardInstall('PK'), early);
    await app.sync();
    const inst = await publishedInstances(app);
    expect(inst.filter((i) => i.exposed).length).toBeGreaterThan(20);
    expect(inst.filter((i) => !i.exposed).length).toBeGreaterThan(20);
    const agg = (await aggOf(app)) as {
      proof: { exposed: { n: number }; unexposed: { n: number } } | null;
    };
    expect(agg.proof).not.toBeNull();
    expect(agg.proof?.exposed.n).toBeGreaterThan(0);
    expect(agg.proof?.unexposed.n).toBeGreaterThan(0);
  });

  it('EC-10: bulk moves are excluded across chunks, and the flag is sticky on incremental', async () => {
    const app = createTestApp({
      issues: 700,
      seed: 13,
      generate: { bulkEpisodes: 3, bulkSize: 24 },
    });
    await app.enable();
    const bulkIds = new Set<string>();
    // Recover planted bulk issues: those whose instances are flagged bulk in the published blocks.
    const runId = await app.sync();
    const inst = await publishedInstances(app);
    const bulk = inst.filter((i) => i.bulk);
    for (const b of bulk) bulkIds.add(b.issueId);
    expect(bulk.length).toBeGreaterThanOrEqual(24);
    const plan = await import('@/app/sync/plan').then((m) => m.loadPlan(app.deps, runId));
    expect(plan.success).toBe(true);
    const chunkSize = plan.success ? plan.data.chunkSize : 50;
    const ids = [...app.world.issues.map((i) => i.id)].sort((a, b) => Number(a) - Number(b));
    const chunksTouched = new Set(
      [...bulkIds].map((id) => Math.floor(ids.indexOf(id) / chunkSize)),
    );
    expect(chunksTouched.size).toBeGreaterThan(1);
    // excluded from rates: sum of edge n equals closed non-bulk count
    const agg = (await aggOf(app)) as { overall: { n: number } };
    expect(agg.overall.n).toBeLessThanOrEqual(inst.filter((i) => i.closed && !i.bulk).length);

    // sticky: touch one bulk issue so it is re-processed alone in an incremental run
    const victim = [...bulkIds][0] ?? '';
    app.world.addLabel(victim, 'poke', app.clock.now() + HOUR_MS, app.world.people.bob);
    await app.clock.advance(2 * HOUR_MS);
    const r2 = await app.sync();
    expect(runOf(app, r2).type).toBe('incremental');
    expect(runOf(app, r2).issueTotal).toBeLessThan(20); // poked issue + overlap
    const after = await publishedInstances(app);
    const key = (x: Instance): string => `${x.issueId}|${String(x.at)}|${x.from}|${x.to}`;
    const wasBulk = new Set(bulk.map(key));
    const stillBulk = after.filter((x) => wasBulk.has(key(x)));
    expect(stillBulk.length).toBe(bulk.length);
    expect(stillBulk.every((x) => x.bulk)).toBe(true);
  });

  it('privacy (SEC-07 style): no account ids, names or ticket text anywhere in storage; chunks expire', async () => {
    const app = createTestApp({ issues: 300, seed: 14, generate: { agentShare: 0.1 } });
    await app.enable();
    await app.sync();
    await app.clock.advance(HOUR_MS);
    const w = app.world;
    w.comment(w.issuesIn('PK')[3]?.id ?? '', {
      author: w.people.bob,
      text: 'Could you clarify the secret_roadmap_phrase?',
      at: app.clock.now(),
    });
    await app.sync();
    const pii = w.piiStrings();
    expect(pii.length).toBeGreaterThan(50);
    const dump = decodedDump(app);
    expect(Object.keys(dump).some((k) => k.startsWith('blk:'))).toBe(true);
    expect(Object.keys(dump).some((k) => k.startsWith('chunk:'))).toBe(true);
    for (const [key, text] of Object.entries(dump)) {
      for (const p of pii) {
        if (text.includes(p)) throw new Error(`PII "${p.slice(0, 20)}" found in ${key}`);
      }
      expect(text).not.toContain('secret_roadmap_phrase');
    }
    // TTL: chunk/cd records vanish after 8 days
    await app.clock.advance(8 * DAY_MS);
    expect(app.storage.keys('chunk:')).toEqual([]);
    expect(app.storage.keys('cd:')).toEqual([]);
    expect(app.storage.keys('plan:')).toEqual([]);
    expect(app.storage.keys('blk:').length).toBeGreaterThan(0);
  });

  it('blocks decode with the real codec and carry no chunk-only tokens', async () => {
    const app = createTestApp({ issues: 200, seed: 15 });
    await app.enable();
    await app.sync();
    const mf = await app.manifest();
    if (!mf.success || mf.data === undefined) throw new Error('no mf');
    for (const [s, v] of Object.entries(mf.data.shardVer)) {
      const enc = app.dump()[Keys.block('PK', Number(s), v)] as string;
      const d = decodeBlock(enc, { compressor: realCompressor });
      expect(d.success).toBe(true);
      if (d.success) for (const i of d.data) expect('bk' in i).toBe(false);
    }
  });
});
