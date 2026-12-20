import { describe, expect, it } from 'vitest';
import { purgeProject } from '@/app/data/purge';
import { getOverview, markGuardSeen, purgeData } from '@/app/queries';
import { handleSyncEvent } from '@/app/sync/consumer';
import { startSync } from '@/app/sync/orchestrator';
import { loadEnabledProjects } from '@/app/settings/service';
import { JiraWorld } from '@tests/support/fakes';
import { Keys, makeEnv } from './support';
import type { ApiEnv } from './support';

const TRANSIENT_PREFIXES = [
  'chunk:',
  'cd:',
  'plan:',
  'cat:',
  'prog:',
  'lease:',
  'gi:',
  'pub:',
  'cfg:v:',
];

async function twoProjectEnv(): Promise<ApiEnv> {
  const world = new JiraWorld({ projects: [{ key: 'PK' }, { key: 'QQ' }] });
  world.generate({ seed: 5, issues: 120, project: 'PK' });
  world.generate({ seed: 6, issues: 120, project: 'QQ' });
  const env = makeEnv({ world });
  await env.sync('PK');
  await env.sync('QQ');
  return env;
}

describe('purgeData (FR-16, EC-62)', () => {
  it('leaves NO key containing the project key, no run artefacts, and does not touch other projects or the salt', async () => {
    const env = await twoProjectEnv();
    const alice = env.as(env.world.people.alice);
    await env.sync('PK'); // a second run ⇒ ring of 2, previous generation kept by GC
    await markGuardSeen(env.deps, alice, { issueKey: 'PK-5', edgeId: 'build>review' });
    const ring = await env.storage.get<{ runId: string }[]>(Keys.runs('PK'));
    const pkRunIds = ring.success ? (ring.data ?? []).map((e) => e.runId) : [];
    expect(pkRunIds).toHaveLength(2);
    const qqBefore = env.storage.keys().filter((k) => k.includes('QQ'));
    expect(env.storage.keys().filter((k) => k.includes('PK')).length).toBeGreaterThan(10);

    const r = await purgeData(env.deps, env.as(env.world.people.alice), {
      projectKey: 'PK',
      confirm: 'DELETE',
    });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.deleted).toBeGreaterThan(10);

    const left = env.storage.keys();
    expect(left.filter((k) => k.includes('PK'))).toEqual([]);
    for (const id of pkRunIds) expect(left.filter((k) => k.includes(id))).toEqual([]);
    expect(left).toContain(Keys.salt);
    expect(left).toEqual(
      expect.arrayContaining(
        qqBefore.filter((k) => !k.startsWith('cfg:v:') && !k.startsWith('pub:')),
      ),
    );
    const enabled = await loadEnabledProjects(env.deps);
    expect(enabled).toEqual({ success: true, data: ['QQ'] });

    // the other project is fully intact and readable
    const o = await getOverview(env.deps, env.as(env.world.people.bob), {
      projectKey: 'QQ',
      mode: 'live',
    });
    expect(o.success).toBe(true);
    // purged project ⇒ NOT_SYNCED, and a fresh enable works (EC-70 reinstall-like state)
    expect(
      await getOverview(env.deps, env.as(env.world.people.bob), { projectKey: 'PK', mode: 'live' }),
    ).toMatchObject({
      success: false,
      error: { code: 'NOT_SYNCED' },
    });
    expect(env.logger.has('info', '[data.purge]')).toBe(true);
  });

  it('works when the manifest is corrupt (never parses before deleting)', async () => {
    const env = makeEnv({ issues: 100 });
    await env.sync();
    await env.storage.set(Keys.manifest('PK'), { totally: 'broken' });
    const r = await purgeProject(env.deps, 'PK');
    expect(r.success).toBe(true);
    expect(env.storage.keys().filter((k) => k.includes('PK'))).toEqual([]);
  });

  it('works when the inventory is corrupt but the manifest is intact', async () => {
    const env = makeEnv({ issues: 100 });
    await env.sync();
    await env.storage.set(Keys.inventory('PK'), 'garbage');
    expect((await purgeProject(env.deps, 'PK')).success).toBe(true);
    expect(env.storage.keys().filter((k) => k.includes('PK'))).toEqual([]);
  });

  it('works when the run ring / run records / settings are corrupt', async () => {
    const env = makeEnv({ issues: 100 });
    await env.sync();
    await env.storage.set(Keys.runs('PK'), [{ nope: 1 }, 7, null]);
    await env.storage.set(Keys.cfg('PK'), 'x');
    expect((await purgeProject(env.deps, 'PK')).success).toBe(true);
    expect(env.storage.keys().filter((k) => k.includes('PK'))).toEqual([]);
  });

  it('mid-run purge also removes chunk/plan/catalog/progress keys of the in-flight run', async () => {
    const env = makeEnv({ issues: 200 });
    const { enableProject } = await import('@/app/settings/service');
    await enableProject(env.deps, 'PK');
    const s = await startSync(env.deps, { projectKey: 'PK', trigger: 'manual' });
    expect(s.success).toBe(true);
    await env.queue.drain((e, m) => handleSyncEvent(env.deps, e, { retryCount: m.retryCount }), {
      limit: 3,
    });
    expect(env.storage.keys().some((k) => k.startsWith('plan:'))).toBe(true);
    expect(env.storage.keys().some((k) => k.startsWith('chunk:'))).toBe(true);
    expect((await purgeProject(env.deps, 'PK')).success).toBe(true);
    expect(
      env.storage
        .keys()
        .filter((k) => k.includes('PK') || TRANSIENT_PREFIXES.some((p) => k.startsWith(p))),
    ).toEqual([]);
  });

  it('a tampered inventory can only delete this project’s own artefacts', async () => {
    const env = makeEnv({ issues: 80 });
    await env.sync();
    await env.storage.set('victim:key', 1);
    const inv = await env.storage.get<{ keys: string[] }>(Keys.inventory('PK'));
    if (!inv.success || inv.data === undefined) throw new Error('inv');
    await env.storage.set(Keys.inventory('PK'), {
      keys: [...inv.data.keys, 'victim:key', Keys.salt, 'blk:QQ:1:1'],
    });
    await env.storage.set('blk:QQ:1:1', 'other project block');
    expect((await purgeProject(env.deps, 'PK')).success).toBe(true);
    expect(env.storage.keys()).toEqual(
      expect.arrayContaining(['victim:key', Keys.salt, 'blk:QQ:1:1']),
    );
  });

  it('a storage failure is reported (never success:true) and a retry completes the purge', async () => {
    const env = makeEnv({ issues: 80 });
    await env.sync();
    env.storage.failNext('transact', 'UPSTREAM', { times: 1 });
    const first = await purgeProject(env.deps, 'PK');
    expect(first).toMatchObject({ success: false, error: { code: 'UPSTREAM' } });
    expect(env.storage.keys().some((k) => k.startsWith('mf:PK'))).toBe(true); // discovery sources survive for the retry
    expect((await purgeProject(env.deps, 'PK')).success).toBe(true);
    expect(env.storage.keys().filter((k) => k.includes('PK'))).toEqual([]);
  });

  it('AUD: the destructive service re-validates the project key (nothing is read or deleted for a bad key)', async () => {
    const env = makeEnv({ issues: 40 });
    await env.sync();
    const before = env.storage.keys().length;
    for (const bad of ['', 'pk', '.*', 'PK|OTHER', 'A'.repeat(30)]) {
      const r = await purgeProject(env.deps, bad);
      expect(!r.success && r.error.code).toBe('VALIDATION');
    }
    expect(env.storage.keys().length).toBe(before);
  });

  it('is idempotent: purging an empty project deletes nothing and succeeds', async () => {
    const env = makeEnv({ issues: 10 });
    expect(await purgeProject(env.deps, 'PK')).toEqual({ success: true, data: { deleted: 0 } });
  });
});
