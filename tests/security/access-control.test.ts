/** STRIDE rows: spoofing (SEC-01), tampering (SEC-02), repudiation/audit (SEC-03), cross-project disclosure (SEC-04). */
import { describe, expect, it } from 'vitest';
import { USE_CASES } from '@/app/queries';
import { dispatchRovoAction } from '@/app/rovo';
import { defaultSettings } from '@/app/settings/service';
import { JiraWorld } from '@tests/support/fakes';
import { toSettingsInput } from '../integration/api/support';
import { Keys, makeEnv } from '../integration/api/support';

async function twoProjects() {
  const world = new JiraWorld({ projects: [{ key: 'PK' }, { key: 'QQ' }] });
  world.generate({ seed: 31, issues: 120, project: 'PK' });
  world.generate({ seed: 32, issues: 120, project: 'QQ' });
  const env = makeEnv({ world });
  await env.sync('PK');
  await env.sync('QQ');
  return env;
}

describe('SEC-01 spoofing: identity only from context', () => {
  it('an accountId in the payload never authorises anything (resolvers and Rovo)', async () => {
    const env = makeEnv({ issues: 60 });
    await env.sync();
    const alice = env.world.people.alice.accountId;
    env.as(env.world.people.erin); // the REAL caller has no access
    for (const [name, raw] of [
      ['getOverview', { projectKey: 'PK', mode: 'live', accountId: alice }],
      ['purgeData', { projectKey: 'PK', confirm: 'DELETE', accountId: alice }],
    ] as const) {
      const r = await USE_CASES[name](
        env.deps,
        { accountId: env.world.people.erin.accountId },
        raw,
      );
      expect(r.success, name).toBe(false);
    }
    const rovo = await dispatchRovoAction(
      env.deps,
      'find-leaky-handoffs',
      { projectKey: 'PK', accountId: alice, userAccountId: alice },
      { accountId: env.world.people.erin.accountId },
    );
    expect(rovo.success).toBe(false);
    expect(env.storage.keys().some((k) => k.startsWith('mf:PK'))).toBe(true); // nothing was purged
  });
});

describe('SEC-02 tampering: every stored record is validated on read', () => {
  it.each([
    ['wrong types', { version: 'x', enabled: 'yes' }],
    ['extra key', { ...defaultSettings(), enabled: true, hacked: 1 }],
    [
      'out-of-range stage',
      { ...defaultSettings(), enabled: true, statusOverrides: { '1': 'root' } },
    ],
    ['not an object', 'DROP TABLE'],
    ['array', []],
  ])('tampered settings (%s) ⇒ failure Result, no crash, nothing written', async (_n, value) => {
    const env = makeEnv({ issues: 60 });
    await env.sync();
    await env.storage.set(Keys.cfg('PK'), value);
    const alice = env.as(env.world.people.alice);
    const before = JSON.stringify(env.storage.dump());
    for (const [name, raw] of [
      ['getBootstrap', { projectKey: 'PK' }],
      ['getOverview', { projectKey: 'PK', mode: 'live' }],
      ['startSync', { projectKey: 'PK' }],
      ['enableProject', { projectKey: 'PK' }],
      [
        'saveSettings',
        { projectKey: 'PK', expectedVersion: 1, settings: toSettingsInput(defaultSettings()) },
      ],
      ['getGuardBrief', { issueKey: 'PK-3' }],
    ] as const) {
      const r = await USE_CASES[name](env.deps, alice, raw);
      expect(r.success, name).toBe(false);
    }
    expect(JSON.stringify(env.storage.dump())).toBe(before);
  });

  it('tampered run ring / run record / manifest degrade to failures or null, never exceptions', async () => {
    const env = makeEnv({ issues: 60 });
    await env.sync();
    const bob = env.as(env.world.people.bob);
    await env.storage.set(Keys.runs('PK'), { nope: true });
    expect((await USE_CASES.getRunHistory(env.deps, bob, { projectKey: 'PK' })).success).toBe(
      false,
    );
    expect((await USE_CASES.getSyncStatus(env.deps, bob, { projectKey: 'PK' })).success).toBe(
      false,
    );
    await env.storage.set(Keys.manifest('PK'), 'x');
    expect(
      await USE_CASES.getOverview(env.deps, bob, { projectKey: 'PK', mode: 'live' }),
    ).toMatchObject({
      error: { code: 'NOT_SYNCED' },
    });
  });
});

describe('SEC-03 audit trail and SEC-04 cross-project isolation', () => {
  it('admin mutations log runId/project/action only — no accountIds or free text', async () => {
    const env = makeEnv({ issues: 60 });
    await env.sync();
    const alice = env.as(env.world.people.alice);
    await USE_CASES.purgeData(env.deps, alice, { projectKey: 'PK', confirm: 'DELETE' });
    const audit = env.logger.find('[queries.purgeData] purge requested');
    expect(audit).toHaveLength(1);
    expect(audit[0]?.context).toEqual({ project: 'PK' });
    expect(JSON.stringify(env.logger.entries)).not.toContain(env.world.people.alice.accountId);
  });

  it('a user who can browse QQ only cannot read PK analytics, examples, briefs or Rovo data', async () => {
    const env = await twoProjects();
    const carol = env.world.people.carol;
    env.world.setPermissions(carol, { browse: ['QQ'], admin: [] });
    const c = env.as(carol);
    for (const [name, raw] of [
      ['getOverview', { projectKey: 'PK', mode: 'live' }],
      ['getEdgeDetail', { projectKey: 'PK', edgeId: 'define>build', mode: 'live' }],
      ['getTrends', { projectKey: 'PK', mode: 'live' }],
      ['getReplay', { projectKey: 'PK', mode: 'live' }],
      ['getBootstrap', { projectKey: 'PK' }],
      ['getSyncStatus', { projectKey: 'PK' }],
      ['getRunHistory', { projectKey: 'PK' }],
    ] as const) {
      expect(await USE_CASES[name](env.deps, c, raw), name).toMatchObject({
        error: { code: 'FORBIDDEN' },
      });
    }
    const pkIssue = env.world.issuesIn('PK')[0]?.key ?? 'PK-1';
    expect(await USE_CASES.getGuardBrief(env.deps, c, { issueKey: pkIssue })).toMatchObject({
      error: { code: 'FORBIDDEN' },
    });
    expect(
      await dispatchRovoAction(env.deps, 'find-leaky-handoffs', { projectKey: 'PK' }, c),
    ).toMatchObject({
      error: { code: 'FORBIDDEN' },
    });
    // her own project works, and examples never contain PK keys
    const ok = await USE_CASES.getEdgeDetail(env.deps, c, {
      projectKey: 'QQ',
      edgeId: 'define>build',
      mode: 'live',
    });
    expect(ok.success).toBe(true);
    if (ok.success) for (const k of ok.data.exampleKeys) expect(k.startsWith('QQ-')).toBe(true);
  });

  it('browse users never receive admin-entered agent account IDs from getBootstrap', async () => {
    const env = makeEnv({ issues: 40 });
    await env.sync();
    const alice = env.as(env.world.people.alice);
    const stored = await env.storage.get<{ version: number }>(Keys.cfg('PK'));
    if (!stored.success || stored.data === undefined) throw new Error('settings');
    const saved = await USE_CASES.saveSettings(env.deps, alice, {
      projectKey: 'PK',
      expectedVersion: stored.data.version,
      settings: {
        ...toSettingsInput(defaultSettings()),
        agentAccountIds: ['agent-account-99'],
      },
    });
    expect(saved.success).toBe(true);
    const bob = env.as(env.world.people.bob);
    const member = await USE_CASES.getBootstrap(env.deps, bob, { projectKey: 'PK' });
    expect(member.success).toBe(true);
    if (member.success) expect(member.data.settings.agentAccountIds).toEqual([]);
    const admin = await USE_CASES.getBootstrap(env.deps, env.as(env.world.people.alice), {
      projectKey: 'PK',
    });
    expect(admin.success).toBe(true);
    if (admin.success) expect(admin.data.settings.agentAccountIds).toEqual(['agent-account-99']);
  });
});
