import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  getEdgeDetail,
  getOverview,
  getReplay,
  getRunHistory,
  getSyncStatus,
  getTrends,
  saveSettings,
  startSyncCommand,
  enableProject,
  getBootstrap,
} from '@/app/queries';
import type { Caller } from '@/app/queries';
import { STALE_MS } from '@/app/queries';
import { startSync } from '@/app/sync/orchestrator';
import { HOUR_MS } from '@/shared/vocab';
import type { OverviewDTO } from '@/shared/defs';
import type { StorageSnapshot } from '@tests/support/fakes';
import { Keys, loadSettings, makeEnv, toSettingsInput } from './support';
import type { ApiEnv } from './support';

let env: ApiEnv;
let snap: StorageSnapshot;
let bob: Caller;
/** Switches the acting Jira user (FakeJira is stateful) and returns the caller. */
const asAlice = (): Caller => env.as(env.world.people.alice);
const PK = 'PK';

beforeAll(async () => {
  env = makeEnv({ issues: 400 });
  await env.sync();
  snap = env.storage.snapshot();
});
beforeEach(() => {
  env.storage.restore(snap);
  env.jira.resetStats();
  env.jira.clearFailures();
  bob = env.as(env.world.people.bob);
  for (const i of env.world.issuesIn(PK)) env.world.restrictIssue(i.key, null);
});

const live = { projectKey: PK, mode: 'live' } as const;
const overview = async (raw: unknown = live): Promise<OverviewDTO> => {
  const r = await getOverview(env.deps, bob, raw);
  if (!r.success || 'notModified' in r.data) throw new Error(JSON.stringify(r));
  return r.data;
};

describe('getOverview', () => {
  it('maps the published snapshot (kpis, stages, edges, coverage, unmapped)', async () => {
    const o = await overview();
    const mf = await getBootstrap(env.deps, bob, { projectKey: PK });
    expect(mf.success).toBe(true);
    expect(mf.success && mf.data.rovo).toEqual({ available: true });
    expect(o.source).toBe('live');
    expect(o.seq).toBe(1);
    expect(o.stale).toBe(false);
    expect(o.settingsChanged).toBe(false);
    expect(o.coverage.pct).toBe(100);
    expect(o.edges.reduce((n, e) => n + e.n, 0)).toBe(o.kpis.handoffs);
    const ranked = o.edges.filter((e) => e.rank > 0).sort((a, b) => a.rank - b.rank);
    expect(o.kpis.leakiest?.edgeId).toBe(ranked[0]?.id);
    expect(o.stages.map((s) => s.id)).toEqual(
      expect.arrayContaining(['define', 'build', 'review', 'verify', 'release', 'done']),
    );
    expect(o.unmappedStatuses.map((s) => s.name)).toContain('Blocked');
    expect(o.edges.every((e) => e.lowVolume === (e.rank === 0))).toBe(true);
  });

  it('NOT_SYNCED when nothing was published (live) — and sample still works', async () => {
    const fresh = makeEnv({ issues: 20 });
    const caller = fresh.as(fresh.world.people.bob);
    const r = await getOverview(fresh.deps, caller, live);
    expect(r).toMatchObject({ success: false, error: { code: 'NOT_SYNCED' } });
    const s = await getOverview(fresh.deps, caller, { projectKey: PK, mode: 'sample' });
    expect(s.success).toBe(true);
  });

  it('EC-70: corrupt manifest ⇒ NOT_SYNCED; corrupt agg blob ⇒ CORRUPT_BLOCK (never a crash)', async () => {
    await env.storage.set(Keys.manifest(PK), { garbage: true });
    expect(await getOverview(env.deps, bob, live)).toMatchObject({
      success: false,
      error: { code: 'NOT_SYNCED' },
    });
    env.storage.restore(snap);
    const mf = await env.storage.get<{ keys: { agg: string } }>(Keys.manifest(PK));
    if (!mf.success || mf.data === undefined) throw new Error('manifest');
    await env.storage.set(mf.data.keys.agg, 'not-a-blob');
    expect(await getOverview(env.deps, bob, live)).toMatchObject({
      success: false,
      error: { code: 'CORRUPT_BLOCK' },
    });
  });

  it('sample mode is deterministic, labelled, and never touches storage', async () => {
    env.storage.resetStats();
    const a = await overview({ projectKey: PK, mode: 'sample' });
    const b = await overview({ projectKey: PK, mode: 'sample' });
    expect(env.storage.calls).toHaveLength(0);
    expect(a.source).toBe('sample');
    expect(a.stale).toBe(false);
    expect(a.edges.length).toBeGreaterThan(3);
    expect(a.kpis.overallRate.n).toBeGreaterThan(500);
    expect(a.edges.map((e) => e.id)).toEqual(b.edges.map((e) => e.id));
    expect(a.stages.some((s) => s.id === 'agent')).toBe(true);
  });

  it('EC-88: stale only after 24 h; ifSeq ⇒ notModified while fresh', async () => {
    await env.clock.advance(STALE_MS - HOUR_MS);
    expect((await overview()).stale).toBe(false);
    expect(await getOverview(env.deps, bob, { ...live, ifSeq: 1 })).toEqual({
      success: true,
      data: { notModified: true },
    });
    const other = await overview({ ...live, ifSeq: 0 });
    expect(other.seq).toBe(1);
    await env.clock.advance(2 * HOUR_MS);
    const stale = await overview({ ...live, ifSeq: 1 });
    expect(stale.stale).toBe(true);
  });

  it('settingsChanged flips when analysis-relevant settings differ from the snapshot (EC-44)', async () => {
    const s = await loadSettings(env.deps, PK);
    if (!s.success) throw new Error('settings');
    const saved = await saveSettings(env.deps, asAlice(), {
      projectKey: PK,
      expectedVersion: s.data.version,
      settings: { ...toSettingsInput(s.data), windowHours: 48 },
    });
    expect(saved.success).toBe(true);
    bob = env.as(env.world.people.bob);
    expect((await overview()).settingsChanged).toBe(true);
    expect(await getOverview(env.deps, bob, { ...live, ifSeq: 1 })).toMatchObject({
      data: { settingsChanged: true },
    });
  });
});

describe('getEdgeDetail', () => {
  const edge = { projectKey: PK, edgeId: 'define>build', mode: 'live' } as const;

  it('maps rate, signals, learned/baseline and permission-filtered example keys (≤5)', async () => {
    const r = await getEdgeDetail(env.deps, bob, edge);
    if (!r.success) throw new Error(JSON.stringify(r));
    expect(r.data.edgeId).toBe('define>build');
    expect(r.data.label).toBe('Define → Build');
    expect(r.data.n).toBeGreaterThan(0);
    expect(r.data.signals.length).toBeGreaterThan(0);
    expect(r.data.exampleKeys.length).toBeLessThanOrEqual(5);
    expect(r.data.exampleKeys.length).toBeGreaterThan(0);
    for (const k of r.data.exampleKeys) expect(k).toMatch(/^PK-\d+$/);
    expect(env.jira.calls.resolveKeys).toBe(1);
  });

  it('SEC-05 / EC-61: examples the viewer cannot browse are dropped (and ids never leak)', async () => {
    const all = await getEdgeDetail(env.deps, bob, edge);
    if (!all.success) throw new Error('detail');
    const hiddenKey = all.data.exampleKeys[0];
    if (hiddenKey === undefined) throw new Error('need an example');
    env.world.restrictIssue(hiddenKey, [env.world.people.alice.accountId]);
    const r = await getEdgeDetail(env.deps, bob, edge);
    if (!r.success) throw new Error('detail2');
    expect(r.data.exampleKeys).not.toContain(hiddenKey);
    const hiddenId = env.world.issue(hiddenKey)?.id ?? 'x';
    expect(JSON.stringify(r)).not.toContain(`"${hiddenId}"`);
    const asAlice = await getEdgeDetail(env.deps, env.as(env.world.people.alice), edge);
    if (!asAlice.success) throw new Error('detail3');
    expect(asAlice.data.exampleKeys).toContain(hiddenKey);
  });

  it('example resolution failure degrades to no examples (non-blocking)', async () => {
    env.jira.failNext('resolveKeys', { kind: 'TRANSIENT', message: 'boom' });
    const r = await getEdgeDetail(env.deps, bob, edge);
    expect(r).toMatchObject({ success: true, data: { exampleKeys: [] } });
  });

  it('legal edge without data ⇒ NOT_FOUND; unknown edge id ⇒ VALIDATION', async () => {
    expect(await getEdgeDetail(env.deps, bob, { ...edge, edgeId: 'define>release' })).toMatchObject(
      {
        success: false,
        error: { code: 'NOT_FOUND' },
      },
    );
    expect(await getEdgeDetail(env.deps, bob, { ...edge, edgeId: 'done>define' })).toMatchObject({
      success: false,
      error: { code: 'VALIDATION' },
    });
  });

  it('sample mode returns detail without keys and without Jira resolution', async () => {
    env.jira.resetStats();
    const r = await getEdgeDetail(env.deps, bob, { ...edge, mode: 'sample' });
    if (!r.success) throw new Error('sample');
    expect(r.data.source).toBe('sample');
    expect(r.data.exampleKeys).toEqual([]);
    expect(env.jira.calls.resolveKeys).toBe(0);
    expect(r.data.learned.length + r.data.baselineFeatures.length).toBeGreaterThan(0);
  });
});

describe('getTrends / getReplay', () => {
  it('limits to the requested weeks and maps proof/by-edge points', async () => {
    const r = await getTrends(env.deps, bob, { ...live, weeks: 4 });
    if (!r.success) throw new Error('trends');
    expect(r.data.weeks).toBe(4);
    expect(r.data.overall.length).toBeLessThanOrEqual(4);
    expect(r.data.byEdge.length).toBeLessThanOrEqual(6);
    expect(r.data.byEdge.length).toBeGreaterThan(0);
    for (const e of r.data.byEdge) expect(e.points.length).toBeLessThanOrEqual(4);
    const def = await getTrends(env.deps, bob, live);
    if (def.success) expect(def.data.weeks).toBe(12);
  });

  it('edge filter returns one series; edge without data ⇒ NOT_FOUND', async () => {
    const one = await getTrends(env.deps, bob, { ...live, edgeId: 'define>build' });
    if (!one.success) throw new Error('trend');
    expect(one.data.byEdge.map((e) => e.edgeId)).toEqual(['define>build']);
    expect(await getTrends(env.deps, bob, { ...live, edgeId: 'define>release' })).toMatchObject({
      success: false,
      error: { code: 'NOT_FOUND' },
    });
  });

  it('sample trends carry an association proof', async () => {
    const r = await getTrends(env.deps, bob, { projectKey: PK, mode: 'sample', weeks: 16 });
    if (!r.success) throw new Error('sample trends');
    expect(r.data.proof?.kind).toBe('association');
    expect(r.data.source).toBe('sample');
  });

  it('replay honours the days window and caps events', async () => {
    const wide = await getReplay(env.deps, bob, { ...live, days: 90 });
    const narrow = await getReplay(env.deps, bob, { ...live, days: 7 });
    if (!wide.success || !narrow.success) throw new Error('replay');
    expect(narrow.data.events.length).toBeLessThan(wide.data.events.length);
    expect(
      narrow.data.events.every((e) => e.at >= narrow.data.from && e.at <= narrow.data.to),
    ).toBe(true);
    expect(wide.data.events.length).toBeLessThanOrEqual(2000);
    const sample = await getReplay(env.deps, bob, { projectKey: PK, mode: 'sample', days: 90 });
    if (!sample.success) throw new Error('replay sample');
    expect(sample.data.source).toBe('sample');
    expect(sample.data.events.length).toBeGreaterThan(0);
  });
});

describe('sync status, history, settings, commands', () => {
  it('getSyncStatus reports the latest run; getRunHistory the ring', async () => {
    const st = await getSyncStatus(env.deps, bob, { projectKey: PK });
    expect(st).toMatchObject({ success: true, data: { status: 'completed', finalSeq: 1 } });
    if (st.success && st.data) expect(st.data.chunkDone).toBe(st.data.chunkTotal);
    const h = await getRunHistory(env.deps, bob, { projectKey: PK });
    if (!h.success) throw new Error('history');
    expect(h.data).toHaveLength(1);
    expect(h.data[0]).toMatchObject({ status: 'completed', coveragePct: 100 });
  });

  it('getSyncStatus: no runs ⇒ null; active run merges best-effort progress', async () => {
    const fresh = makeEnv({ issues: 60 });
    const c = fresh.as(fresh.world.people.alice);
    expect(await getSyncStatus(fresh.deps, c, { projectKey: PK })).toEqual({
      success: true,
      data: null,
    });
    await enableProject(fresh.deps, c, { projectKey: PK });
    const started = await startSyncCommand(fresh.deps, c, { projectKey: PK });
    if (!started.success) throw new Error(JSON.stringify(started));
    await fresh.storage.set(Keys.progress(started.data.runId), {
      chunksDone: 1,
      pointsUsed: 77,
      at: 1,
    });
    const st = await getSyncStatus(fresh.deps, c, { projectKey: PK });
    expect(st).toMatchObject({
      success: true,
      data: { status: 'processing', chunkDone: 1, pointsUsed: 77 },
    });
    // a second click while the first run holds the lease
    expect(await startSyncCommand(fresh.deps, c, { projectKey: PK })).toMatchObject({
      success: false,
      error: { code: 'ALREADY_RUNNING' },
    });
  });

  it('startSync on a project that is not enabled ⇒ VALIDATION (business rule after guards)', async () => {
    const fresh = makeEnv({ issues: 10 });
    const c = fresh.as(fresh.world.people.alice);
    expect(await startSyncCommand(fresh.deps, c, { projectKey: PK })).toMatchObject({
      success: false,
      error: { code: 'VALIDATION' },
    });
  });

  it('saveSettings: CONFLICT on a stale version, version bump on success, status overrides reflected', async () => {
    const s = await loadSettings(env.deps, PK);
    if (!s.success) throw new Error('settings');
    const input = toSettingsInput(s.data);
    const stale = await saveSettings(env.deps, asAlice(), {
      projectKey: PK,
      expectedVersion: s.data.version - 1,
      settings: input,
    });
    expect(stale).toMatchObject({
      success: false,
      error: { code: 'CONFLICT', details: { currentVersion: 1 } },
    });
    const saved = await saveSettings(env.deps, asAlice(), {
      projectKey: PK,
      expectedVersion: s.data.version,
      settings: { ...input, statusOverrides: { '10007': 'review' } },
    });
    if (!saved.success) throw new Error(JSON.stringify(saved));
    expect(saved.data.version).toBe(s.data.version + 1);
    const blocked = saved.data.statuses.find((x) => x.id === '10007');
    expect(blocked).toMatchObject({ stage: 'review', overridden: true, unmapped: false });
    // the old version can no longer be used
    expect(
      await saveSettings(env.deps, asAlice(), {
        projectKey: PK,
        expectedVersion: s.data.version,
        settings: input,
      }),
    ).toMatchObject({ error: { code: 'CONFLICT' } });
  });

  it('enableProject is idempotent and returns the settings DTO with the status table', async () => {
    const r = await enableProject(env.deps, asAlice(), { projectKey: PK });
    if (!r.success) throw new Error('enable');
    expect(r.data.enabled).toBe(true);
    expect(r.data.statuses.length).toBeGreaterThan(5);
    expect(r.data.estimatedStorageBytes).toBeNull();
    const again = await enableProject(env.deps, asAlice(), { projectKey: PK });
    if (again.success) expect(again.data.version).toBe(r.data.version);
  });

  it('project statuses unavailable ⇒ settings still returned with an empty table (non-blocking)', async () => {
    env.jira.failNext('getProjectStatuses', { kind: 'TRANSIENT', message: 'x' });
    const r = await getBootstrap(env.deps, bob, { projectKey: PK });
    expect(r).toMatchObject({ success: true, data: { settings: { statuses: [] } } });
  });

  it('SEC-02: corrupt stored settings ⇒ failure Result, never a crash', async () => {
    await env.storage.set(Keys.cfg(PK), { version: 'NaN', enabled: 'yes' });
    for (const r of [
      await getBootstrap(env.deps, bob, { projectKey: PK }),
      await saveSettings(env.deps, asAlice(), {
        projectKey: PK,
        expectedVersion: 1,
        settings: toSettingsInput((await import('@/app/settings/service')).defaultSettings()),
      }),
      await getOverview(env.deps, bob, live),
    ]) {
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.code).toBe('CORRUPT_BLOCK');
    }
  });

  it('startSync resumes as incremental over an existing snapshot', async () => {
    const r = await startSync(env.deps, { projectKey: PK, trigger: 'manual' });
    expect(r.success).toBe(true);
  });
});
