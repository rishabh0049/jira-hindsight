/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/restrict-plus-operands -- loosely typed Result access in a test helper */
import { describe, expect, it } from 'vitest';
import { SettingsInputSchema } from '@shared/schemas';
import { EdgeIdSchema } from '@shared/schemas';
import { appError } from '@shared/result';
import { ensureHindsightMock, invoke, makeInvoke, requestJira, router, view } from './bridge';
import {
  BRIEF_TIERS,
  briefFixture,
  edgeDetailFixture,
  overviewFixture,
  replayFixture,
  trendsFixture,
  wilson,
} from './fixtures';

const mock = () => ensureHindsightMock();
const call = async (
  name: string,
  arg: unknown,
): Promise<{ success: boolean; data?: any; error?: any }> => (await invoke(name, arg)) as never;

describe('fixtures are internally consistent', () => {
  it('overview: 6 edges incl. build>agent and one lowVolume; ranks follow n x meanScore; rates = k/n', () => {
    const o = overviewFixture();
    expect(o.edges).toHaveLength(6);
    expect(o.edges.some((e) => e.id === 'build>agent')).toBe(true);
    expect(o.edges.filter((e) => e.lowVolume)).toHaveLength(1);
    const ranked = o.edges.filter((e) => e.rank > 0).sort((a, b) => a.rank - b.rank);
    for (let i = 1; i < ranked.length; i++)
      expect((ranked[i - 1]?.n ?? 0) * (ranked[i - 1]?.meanScore ?? 0)).toBeGreaterThan(
        (ranked[i]?.n ?? 0) * (ranked[i]?.meanScore ?? 0),
      );
    for (const e of o.edges) {
      expect(EdgeIdSchema.safeParse(e.id).success).toBe(true);
      expect(Math.abs(e.rate - e.k / e.n)).toBeLessThan(0.001);
    }
    expect(o.kpis.handoffs).toBe(o.edges.reduce((s, e) => s + e.n, 0));
    expect(o.unmappedStatuses.length).toBeGreaterThan(0);
    expect(overviewFixture({ empty: true }).edges).toEqual([]);
    expect(overviewFixture({ stale: true }).stale).toBe(true);
  });
  it('edge detail evidence uses the backend format', () => {
    const d = edgeDetailFixture('define>build');
    expect(d?.learned[0]?.evidence).toMatch(
      /^[\w ()+/-]+ missing → \d+% lost context vs \d+% when present \(n=\d+\/\d+ vs \d+\/\d+\)$/,
    );
    expect(edgeDetailFixture('define>review')?.baseline).toBe(true);
    expect(edgeDetailFixture('nope')).toBeNull();
  });
  it('trends: 16 weeks default, partial last week, proof; replay: 400 sorted events', () => {
    const t = trendsFixture({ mode: 'live' });
    expect(t.overall).toHaveLength(16);
    expect(t.overall.at(-1)?.partial).toBe(true);
    expect(t.overall.slice(0, -1).every((p) => !p.partial)).toBe(true);
    expect(t.proof?.kind).toBe('association');
    expect(trendsFixture({ mode: 'live', weeks: 4 }).overall).toHaveLength(4);
    expect(trendsFixture({ mode: 'live', edgeId: 'build>agent' }).byEdge).toHaveLength(1);
    expect(trendsFixture({ mode: 'live', empty: true }).overall).toEqual([]);
    const r = replayFixture({ mode: 'live' });
    expect(r.events).toHaveLength(400);
    expect(r.events.every((e, i, a) => i === 0 || (a[i - 1]?.at ?? 0) <= e.at)).toBe(true);
    expect(replayFixture({ mode: 'live' })).toEqual(r);
    expect(replayFixture({ mode: 'sample', empty: true }).events).toEqual([]);
  });
  it('briefs cover every tier', () => {
    for (const [tier, key] of Object.entries(BRIEF_TIERS))
      expect(briefFixture(key).tier).toBe(tier);
    expect(briefFixture('PROJ-12').agentEdge?.edgeId).toBe('build>agent');
    expect(briefFixture('PROJ-6').partial).toBe(true);
    expect(briefFixture('PROJ-1').items[0]?.present).toBe(false);
    expect(briefFixture('PROJ-1').estimate.missingRate).toBeGreaterThan(0.4);
  });
  it('wilson edge cases', () => {
    expect(wilson(0, 0)).toEqual([0, 1]);
  });
});

describe('mock bridge control surface', () => {
  it('covers every Defs function with default fixtures', async () => {
    const calls: [string, unknown][] = [
      ['getBootstrap', { projectKey: 'PROJ' }],
      ['getOverview', { projectKey: 'PROJ', mode: 'live' }],
      ['getEdgeDetail', { projectKey: 'PROJ', edgeId: 'define>build', mode: 'live' }],
      ['getTrends', { projectKey: 'PROJ', mode: 'live' }],
      ['getReplay', { projectKey: 'PROJ', mode: 'sample' }],
      ['getGuardBrief', { issueKey: 'PROJ-1' }],
      ['markGuardSeen', { issueKey: 'PROJ-1', edgeId: 'build>review' }],
      ['getSyncStatus', { projectKey: 'PROJ' }],
      ['getRunHistory', { projectKey: 'PROJ' }],
      ['purgeData', { projectKey: 'PROJ', confirm: 'DELETE' }],
      ['enableProject', { projectKey: 'PROJ' }],
    ];
    for (const [name, arg] of calls) expect((await call(name, arg)).success, name).toBe(true);
    expect((await call('nope', {})).error.code).toBe('NOT_FOUND');
    expect(
      (await call('getEdgeDetail', { projectKey: 'PROJ', edgeId: 'x>y', mode: 'live' })).error.code,
    ).toBe('NOT_FOUND');
    expect((await call('getGuardBrief', { issueKey: 'bad' })).error.code).toBe('VALIDATION');
    expect((await call('purgeData', { projectKey: 'PROJ', confirm: 'no' })).error.code).toBe(
      'VALIDATION',
    );
    expect(mock().calls.length).toBeGreaterThan(10);
  });
  it('states change behaviour', async () => {
    for (const [state, fn, arg, code] of [
      ['notSynced', 'getOverview', { projectKey: 'PROJ', mode: 'live' }, 'NOT_SYNCED'],
      ['notEnabled', 'getGuardBrief', { issueKey: 'PROJ-1' }, 'NOT_SYNCED'],
      ['error', 'getOverview', { projectKey: 'PROJ', mode: 'live' }, 'UPSTREAM'],
      [
        'conflict',
        'saveSettings',
        { projectKey: 'PROJ', expectedVersion: 7, settings: {} },
        'CONFLICT',
      ],
    ] as const) {
      mock().setState(state);
      expect((await call(fn, arg)).error.code, state).toBe(code);
    }
    mock().setState('notSynced');
    expect((await call('getOverview', { projectKey: 'PROJ', mode: 'sample' })).success).toBe(true);
    mock().setState('empty');
    expect((await call('getGuardBrief', { issueKey: 'PROJ-1' })).data.tier).toBe('None');
    expect((await call('getOverview', { projectKey: 'PROJ', mode: 'live' })).data.edges).toEqual(
      [],
    );
    mock().setState('stale');
    expect((await call('getBootstrap', { projectKey: 'PROJ' })).data.manifest.stale).toBe(true);
    mock().reset();
    mock().setState('notEnabled');
    expect((await call('getBootstrap', { projectKey: 'PROJ' })).data.settings.enabled).toBe(false);
    expect((await call('enableProject', { projectKey: 'PROJ' })).data.enabled).toBe(true);
    mock().setState('ratelimited');
    expect((await call('getSyncStatus', { projectKey: 'PROJ' })).data.status).toBe(
      'paused_rate_limit',
    );
    expect((await call('startSync', { projectKey: 'PROJ' })).error.code).toBe('RATE_LIMITED');
  });
  it('settings save validates, bumps version, detects stale versions; members are forbidden', async () => {
    const base = (await call('getBootstrap', { projectKey: 'PROJ' })).data.settings;
    const { version } = base;
    const input = Object.fromEntries(
      Object.entries(base).filter(
        ([k]) => !['version', 'enabled', 'statuses', 'estimatedStorageBytes'].includes(k),
      ),
    );
    expect(SettingsInputSchema.safeParse(input).success).toBe(true);
    const ok = await call('saveSettings', {
      projectKey: 'PROJ',
      expectedVersion: version,
      settings: { ...input, windowHours: 48 },
    });
    expect(ok.data.version).toBe(version + 1);
    expect(
      (
        await call('saveSettings', {
          projectKey: 'PROJ',
          expectedVersion: version,
          settings: input,
        })
      ).error.code,
    ).toBe('CONFLICT');
    const bad = await call('saveSettings', {
      projectKey: 'PROJ',
      expectedVersion: version + 1,
      settings: { ...input, windowHours: 9999 },
    });
    expect(bad.error.code).toBe('VALIDATION');
    expect(bad.error.details.fieldErrors.windowHours).toBeDefined();
    mock().setPerms('member');
    for (const fn of ['startSync', 'saveSettings', 'enableProject', 'purgeData'])
      expect((await call(fn, { projectKey: 'PROJ', confirm: 'DELETE' })).error.code, fn).toBe(
        'FORBIDDEN',
      );
  });
  it('simulates a sync: queued -> ... -> completed, then ALREADY_RUNNING while active', async () => {
    expect((await call('startSync', { projectKey: 'PROJ' })).data.runId).toBe('run-0004');
    expect((await call('startSync', { projectKey: 'PROJ' })).error.code).toBe('ALREADY_RUNNING');
    const seen: string[] = [];
    for (let i = 0; i < 7; i++)
      seen.push((await call('getSyncStatus', { projectKey: 'PROJ' })).data.status);
    expect(seen.slice(0, 5)).toEqual([
      'queued',
      'discovering',
      'processing',
      'processing',
      'finalizing',
    ]);
    expect(seen.at(-1)).toBe('completed');
    expect((await call('getBootstrap', { projectKey: 'PROJ' })).data.manifest.seq).toBe(43);
  });
  it('faults, handlers, latency and reset', async () => {
    mock().setHandler('getOverview', () => ({ success: false, error: appError('INTERNAL', 'x') }));
    expect((await call('getOverview', {})).error.code).toBe('INTERNAL');
    mock().fail('*', {
      code: 'RATE_LIMITED',
      message: 'm',
      retryable: true,
      details: { retryAfterSec: 1 },
    });
    expect((await call('getBootstrap', {})).error.details).toEqual({ retryAfterSec: 1 });
    mock().clearFaults();
    mock().setLatency(1);
    expect((await call('getBootstrap', {})).success).toBe(true);
    window.history.replaceState(
      null,
      '',
      '/?state=error&perms=member&latency=2&theme=dark&locale=fr-FR&tz=Europe/Paris&surface=guard&issueKey=ZZ-3&projectKey=ZZ',
    );
    mock().reset();
    expect(mock().calls).toHaveLength(0);
    expect((await call('getOverview', { mode: 'live' })).error.code).toBe('UPSTREAM');
    const ctx = (await view.getContext()) as {
      locale: string;
      timezone: string;
      extension: { type: string; issue: { key: string }; project: { key: string } };
    };
    expect(ctx).toMatchObject({
      locale: 'fr-FR',
      timezone: 'Europe/Paris',
      extension: { type: 'jira:issuePanel', issue: { key: 'ZZ-3' }, project: { key: 'ZZ' } },
    });
    await view.theme.enable();
    expect(document.documentElement.dataset.colorMode).toBe('dark');
    await view.refresh();
    expect(mock().refreshCalls).toBe(1);
  });
  it('theme variants, router and Jira recording', async () => {
    window.history.replaceState(null, '', '/?theme=auto');
    await view.theme.enable();
    expect(document.documentElement.dataset.colorMode).toBe('auto');
    mock().setContext({ failTheme: true });
    await expect(view.theme.enable()).rejects.toThrow();
    await router.open('https://x');
    await router.navigate('/y');
    await router.reload();
    expect(await router.getUrl('z')).toBeNull();
    expect(mock().routerCalls.map((c) => c.method)).toEqual([
      'open',
      'navigate',
      'reload',
      'getUrl',
    ]);
    expect((await requestJira({ path: '/rest/api/3/issue/PROJ-57' })).status).toBe(200);
    expect((await requestJira('/rest/api/3/issue/PROJ-999')).status).toBe(404);
    expect((await requestJira('/other')).status).toBe(404);
    expect(makeInvoke()).toBe(invoke);
  });
  it('loading state never resolves; reject/malformed faults', async () => {
    mock().setState('loading');
    const winner = await Promise.race([
      invoke('getOverview', {}).then(() => 'resolved'),
      new Promise((r) =>
        setTimeout(() => {
          r('pending');
        }, 20),
      ),
    ]);
    expect(winner).toBe('pending');
    mock().setState(null);
    mock().reject('getOverview', 'str');
    await expect(invoke('getOverview', {})).rejects.toThrow('str');
    mock().malformed('getOverview');
    expect(await invoke('getOverview', {})).toEqual({ unexpected: true });
  });
});
