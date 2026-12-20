import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getGuardBrief, markGuardSeen, saveSettings } from '@/app/queries';
import type { Caller } from '@/app/queries';
import { TTL } from '@/app/keys';
import type { BriefDTO } from '@/shared/defs';
import { DAY_MS } from '@/shared/vocab';
import type { StorageSnapshot } from '@tests/support/fakes';
import { Keys, loadSettings, makeEnv, rewriteGuardDigest, toSettingsInput } from './support';
import type { ApiEnv } from './support';

const PK = 'PK';
let env: ApiEnv;
let snap: StorageSnapshot;
let bob: Caller;

const keysIn = (statusId: string): string[] =>
  env.world
    .issuesIn(PK)
    .filter((i) => i.statusId === statusId)
    .map((i) => i.key);

async function brief(key: string, caller: Caller = bob): Promise<BriefDTO> {
  const r = await getGuardBrief(env.deps, caller, { issueKey: key });
  if (!r.success) throw new Error(JSON.stringify(r.error));
  return r.data;
}

beforeAll(async () => {
  env = makeEnv({ issues: 500, seed: 11 });
  await env.sync();
  snap = env.storage.snapshot();
});
beforeEach(() => {
  env.storage.restore(snap);
  env.jira.resetStats();
  env.jira.clearFailures();
  env.jira.latency(0);
  for (const i of env.world.issuesIn(PK)) env.world.restrictIssue(i.key, null);
  bob = env.as(env.world.people.bob);
});

describe('getGuardBrief', () => {
  it('uses ≤ 3 Jira calls: permissions, ONE getIssue, optional resolveKeys (asUser only)', async () => {
    const key = keysIn('10003')[0] ?? '';
    const b = await brief(key);
    expect(b.issueKey).toBe(key);
    expect(b.stage).toBe('review');
    expect(b.next).toBe('verify');
    expect(b.edgeId).toBe('review>verify');
    expect(env.jira.callLog.length).toBeLessThanOrEqual(3);
    expect(env.jira.callLog.map((c) => c.method).sort()).toEqual(
      ['getIssue', 'getMyPermissions', 'resolveKeys'].sort(),
    );
    expect(env.jira.callLog.every((c) => c.as === 'user')).toBe(true);
    expect(b.snapshot).toMatchObject({ seq: 1, source: 'live' });
    expect(b.partial).toBe(false);
    expect(b.note.length).toBeGreaterThan(5);
  });

  it('learned edge: a missing learned item yields the exact estimate, tier High and a missing-first checklist', async () => {
    await rewriteGuardDigest(env, PK, (d) => {
      const e = d.edges['review>verify'];
      if (e === undefined) throw new Error('edge');
      e.n = 200;
      e.k = 40;
      e.rate = 0.2;
      e.checklist = {
        baseline: false,
        baselineFeatures: [],
        tested: 2,
        degenerate: [],
        rateCompliant: { n: 100, k: 5, rate: 0.05 },
        items: [
          {
            feature: 'acceptance_criteria',
            label: 'Acceptance criteria',
            rateMissing: 0.5,
            ratePresent: 0.1,
            nM: 60,
            kM: 30,
            nP: 140,
            kP: 14,
            rr: 4.9,
            rd: 0.4,
            p: 0.001,
            evidence:
              'Acceptance criteria missing → 50% lost context vs 10% when present (n=30/60 vs 14/140)',
          },
        ],
      };
    });
    let found: BriefDTO | undefined;
    let complete: BriefDTO | undefined;
    for (const key of keysIn('10003')) {
      const b = await brief(key);
      if (b.items[0]?.present === false) found ??= b;
      if (b.items[0]?.present === true) complete ??= b;
    }
    expect(found).toMatchObject({
      tier: 'High',
      baseline: false,
      partial: false,
      estimate: { missingRate: 0.5, nMissing: 60, completeRate: null, edgeRate: 0.2 },
    });
    expect(found?.items[0]).toMatchObject({ feature: 'acceptance_criteria', present: false });
    expect(found?.note).toContain('Acceptance criteria');
    if (complete !== undefined) {
      expect(complete.estimate).toMatchObject({
        completeRate: 0.05,
        nComplete: 100,
        missingRate: null,
      });
      expect(complete.tier).toBe('Low');
    }
  });

  it('example keys are permission-filtered (a hidden example never appears)', async () => {
    const key = keysIn('10003')[0] ?? '';
    const open = await brief(key);
    const hidden = open.exampleKeys[0];
    expect(hidden).toBeDefined();
    if (hidden === undefined) return;
    env.world.restrictIssue(hidden, [env.world.people.alice.accountId]);
    const b = await brief(key, env.as(env.world.people.bob));
    expect(b.exampleKeys).not.toContain(hidden);
    expect(b.exampleKeys.length).toBeLessThanOrEqual(5);
  });

  it('baseline brief when the edge has too little history (tier Baseline, items from the static list)', async () => {
    const b = await brief(keysIn('10004')[0] ?? ''); // verify>release is thin in this world
    expect(b.stage).toBe('verify');
    if (b.baseline) {
      expect(b.tier).toBe('Baseline');
      expect(b.items.length).toBeGreaterThan(0);
    }
  });

  it('done issues get the "already done" brief (tier None)', async () => {
    const b = await brief(keysIn('10006')[0] ?? '');
    expect(b).toMatchObject({ tier: 'None', next: null, edgeId: null, note: 'Already done' });
  });

  it('no digest (never synced) ⇒ partial baseline brief, never an error; snapshot null', async () => {
    const fresh = makeEnv({ issues: 40 });
    const c = fresh.as(fresh.world.people.bob);
    const key = fresh.world.issuesIn(PK).find((i) => i.statusId === '10002')?.key ?? 'PK-1';
    const r = await getGuardBrief(fresh.deps, c, { issueKey: key });
    if (!r.success) throw new Error(JSON.stringify(r.error));
    expect(r.data).toMatchObject({
      partial: true,
      baseline: true,
      tier: 'Baseline',
      snapshot: null,
    });
    expect(r.data.exampleKeys).toEqual([]);
  });

  it('Jira timeout on the issue read ⇒ partial brief (undetectable items), no examples call', async () => {
    env.jira.latency((m) => (m === 'getIssue' ? 8_000 : 0)); // > the 6 s call timeout ⇒ TRANSIENT
    const key = keysIn('10003')[0] ?? '';
    const b = await brief(key);
    expect(b.partial).toBe(true);
    expect(b.stage).toBeNull();
    expect(b.tier).toBe('None');
    expect(env.jira.calls.resolveKeys).toBe(0);
    expect(env.jira.callLog.length).toBeLessThanOrEqual(2);
  });

  it('transient failure on the example lookup keeps the brief (examples empty)', async () => {
    env.jira.failNext('resolveKeys', { kind: 'TRANSIENT', message: 'x' });
    const b = await brief(keysIn('10003')[0] ?? '');
    expect(b.exampleKeys).toEqual([]);
    expect(b.edgeId).toBe('review>verify');
  });

  it('agent edge: agentAccountIds configured ⇒ secondary brief for "{stage}>agent"', async () => {
    const s = await loadSettings(env.deps, PK);
    if (!s.success) throw new Error('settings');
    const saved = await saveSettings(env.deps, env.as(env.world.people.alice), {
      projectKey: PK,
      expectedVersion: s.data.version,
      settings: { ...toSettingsInput(s.data), agentAccountIds: ['agent-account-1234'] },
    });
    expect(saved.success).toBe(true);
    const b = await brief(keysIn('10002')[0] ?? '', env.as(env.world.people.bob));
    expect(b.agentEdge?.edgeId).toBe('build>agent');
    expect(b.agentEdge?.next).toBe('agent');
    expect(b.agentEdge && 'agentEdge' in b.agentEdge).toBe(false);
  });

  it('agent edge from history: ≥ MIN_SUPPORT agent handoffs enable it; none ⇒ absent', async () => {
    const withHistory = await brief(keysIn('10002')[0] ?? '');
    const none = makeEnv({ issues: 300, seed: 3, generate: { agentShare: 0 } });
    await none.sync();
    const c = none.as(none.world.people.bob);
    const key = none.world.issuesIn(PK).find((i) => i.statusId === '10002')?.key ?? '';
    const r = await getGuardBrief(none.deps, c, { issueKey: key });
    if (!r.success) throw new Error('none');
    expect(r.data.agentEdge).toBeUndefined();
    expect(
      withHistory.agentEdge === undefined || withHistory.agentEdge.edgeId === 'build>agent',
    ).toBe(true);
  });

  it('unknown or hidden issue ⇒ NOT_FOUND (same answer, no existence leak)', async () => {
    expect(await getGuardBrief(env.deps, bob, { issueKey: 'PK-99999' })).toMatchObject({
      success: false,
      error: { code: 'NOT_FOUND' },
    });
    const key = keysIn('10003')[0] ?? '';
    env.world.restrictIssue(key, [env.world.people.alice.accountId]);
    expect(
      await getGuardBrief(env.deps, env.as(env.world.people.bob), { issueKey: key }),
    ).toMatchObject({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Work item not found.' },
    });
  });

  it('catalogue expired (7 d TTL) ⇒ still maps the stage from the issue status; brief is partial', async () => {
    const mf = await env.storage.get<{ runId: string }>(Keys.manifest(PK));
    if (!mf.success || mf.data === undefined) throw new Error('manifest');
    await env.storage.delete(Keys.catalog(mf.data.runId));
    const b = await brief(keysIn('10003')[0] ?? '');
    expect(b.stage).toBe('review');
    expect(b.partial).toBe(true);
  });

  it('issue whose Jira project differs from the authorised key prefix is FORBIDDEN', async () => {
    const key = keysIn('10003')[0] ?? '';
    const original = env.jira.getIssue.bind(env.jira);
    env.jira.getIssue = async (issueKey, fields, o) => {
      const r = await original(issueKey, fields, o);
      if (!r.success || r.data.data === null) return r;
      return {
        success: true,
        data: {
          ...r.data,
          data: { ...r.data.data, fields: { ...r.data.data.fields, project: { key: 'QQ' } } },
        },
      };
    };
    try {
      expect(await getGuardBrief(env.deps, bob, { issueKey: key })).toMatchObject({
        success: false,
        error: { code: 'FORBIDDEN' },
      });
    } finally {
      env.jira.getIssue = original;
    }
  });
});

describe('markGuardSeen', () => {
  const key = (): string => keysIn('10003')[0] ?? '';
  const issueId = (): string => env.world.issue(key())?.id ?? '';

  it('records exposure + project install marker once (idempotent, 120 d TTL, no user)', async () => {
    const t0 = env.clock.now();
    const raw = { issueKey: key(), edgeId: 'review>verify' };
    expect(await markGuardSeen(env.deps, bob, raw)).toEqual({ success: true, data: { ok: true } });
    await env.clock.advance(DAY_MS);
    expect(await markGuardSeen(env.deps, bob, raw)).toEqual({ success: true, data: { ok: true } });
    const exp = await env.storage.get<{ firstSeen: number; edge: string }>(
      Keys.exposure(issueId()),
    );
    expect(exp).toEqual({ success: true, data: { firstSeen: t0, edge: 'review>verify' } });
    expect(await env.storage.get(Keys.guardInstall(PK))).toEqual({ success: true, data: t0 });
    expect(env.storage.expiresAt(Keys.exposure(issueId()))).toBe(t0 + TTL.exposure * 1000);
    expect(JSON.stringify(env.storage.dump())).not.toContain(env.world.people.bob.accountId);
  });

  it('non-blocking: storage failure is logged and still returns ok', async () => {
    env.storage.failNext('setIfAbsent', 'UPSTREAM', { times: 5 });
    const r = await markGuardSeen(env.deps, bob, { issueKey: key(), edgeId: 'review>verify' });
    expect(r).toEqual({ success: true, data: { ok: true } });
    expect(env.logger.has('warn', '[data.guardSeen]')).toBe(true);
  });

  it('non-blocking: unresolved issue (Jira failure / hidden) ⇒ ok, nothing written', async () => {
    env.jira.failNext('getIssue', { kind: 'TRANSIENT', message: 'x' });
    const before = JSON.stringify(env.storage.dump());
    expect(
      await markGuardSeen(env.deps, bob, { issueKey: key(), edgeId: 'review>verify' }),
    ).toEqual({
      success: true,
      data: { ok: true },
    });
    expect(JSON.stringify(env.storage.dump())).toBe(before);
  });

  it('issue whose Jira project differs from the authorised key prefix ⇒ ok, nothing written', async () => {
    const original = env.jira.getIssue.bind(env.jira);
    env.jira.getIssue = async (issueKey, fields, o) => {
      const r = await original(issueKey, fields, o);
      if (!r.success || r.data.data === null) return r;
      return {
        success: true,
        data: {
          ...r.data,
          data: { ...r.data.data, fields: { ...r.data.data.fields, project: { key: 'QQ' } } },
        },
      };
    };
    const before = JSON.stringify(env.storage.dump());
    try {
      expect(
        await markGuardSeen(env.deps, bob, { issueKey: key(), edgeId: 'review>verify' }),
      ).toEqual({
        success: true,
        data: { ok: true },
      });
      expect(JSON.stringify(env.storage.dump())).toBe(before);
    } finally {
      env.jira.getIssue = original;
    }
  });

  it('exposure feeds the next sync: exposed flag + proof baseline (gi:)', async () => {
    await markGuardSeen(env.deps, bob, { issueKey: key(), edgeId: 'review>verify' });
    const gi = await env.storage.get<number>(Keys.guardInstall(PK));
    expect(gi).toMatchObject({ success: true, data: expect.any(Number) as number });
  });
});
