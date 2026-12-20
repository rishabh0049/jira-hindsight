import { describe, expect, it } from 'vitest';
import { SettingsInputSchema } from '@/shared/schemas';
import type { SettingsInput } from '@/shared/schemas';
import { Keys } from '@/app/keys';
import {
  applySettingsInput,
  defaultSettings,
  enableProject,
  loadEnabledProjects,
  loadSettings,
  saveSettings,
  setProjectIndexed,
  settingsHash,
  toSettingsInput,
  toSettingsRecord,
} from '@/app/settings/service';
import { createTestApp } from '@tests/support/harness';
import { JiraWorld } from '@tests/support/fakes';

const mk = () => createTestApp({ world: new JiraWorld() });
const valid = (): SettingsInput => toSettingsInput(defaultSettings());

describe('settings service', () => {
  it('defaults: disabled, version 0, plan constants', () => {
    const d = defaultSettings();
    expect(d).toMatchObject({
      version: 0,
      enabled: false,
      windowHours: 72,
      lossThreshold: 25,
      lookbackDays: 90,
      sampleMode: false,
    });
    expect(d.issueTypes).toEqual(['Story', 'Task', 'Bug', 'Improvement']);
    expect(toSettingsRecord(d)).toEqual(d);
  });

  it('loadSettings on a fresh install returns defaults; corrupt record => CORRUPT_BLOCK', async () => {
    const a = mk();
    const s = await loadSettings(a.deps, 'PK');
    expect(s.success && s.data).toEqual(defaultSettings());
    await a.storage.set(Keys.cfg('PK'), { version: 'x' });
    const bad = await loadSettings(a.deps, 'PK');
    expect(!bad.success && bad.error.code).toBe('CORRUPT_BLOCK');
    a.storage.clearFaults();
    a.storage.failNext('get');
    expect((await loadSettings(a.deps, 'PK')).success).toBe(false);
  });

  it('enable: sets enabled, bumps version, writes index; enable is idempotent', async () => {
    const a = mk();
    const e1 = await enableProject(a.deps, 'PK');
    expect(e1.success && [e1.data.enabled, e1.data.version]).toEqual([true, 1]);
    const e2 = await enableProject(a.deps, 'PK');
    expect(e2.success && e2.data.version).toBe(1);
    const idx = await loadEnabledProjects(a.deps);
    expect(idx.success && idx.data).toEqual(['PK']);
  });

  it('index self-heal: saving settings of an enabled project re-adds it to cfg:index', async () => {
    const a = mk();
    await enableProject(a.deps, 'PK');
    await a.storage.delete(Keys.cfgIndex);
    const s = await saveSettings(a.deps, 'PK', 1, { ...valid(), windowHours: 48 });
    expect(s.success).toBe(true);
    const idx = await loadEnabledProjects(a.deps);
    expect(idx.success && idx.data).toEqual(['PK']);
  });

  it('enable self-heals the index even when the settings already say enabled', async () => {
    const a = mk();
    await enableProject(a.deps, 'PK');
    await a.storage.delete(Keys.cfgIndex);
    await enableProject(a.deps, 'PK');
    const idx = await loadEnabledProjects(a.deps);
    expect(idx.success && idx.data).toEqual(['PK']);
  });

  it('save: version conflict => CONFLICT with currentVersion; success bumps version and applies fields', async () => {
    const a = mk();
    await enableProject(a.deps, 'PK');
    const stale = await saveSettings(a.deps, 'PK', 0, valid());
    expect(!stale.success && stale.error.code).toBe('CONFLICT');
    expect(!stale.success && stale.error.details?.currentVersion).toBe(1);
    const ok = await saveSettings(a.deps, 'PK', 1, {
      ...valid(),
      windowHours: 24,
      issueTypes: ['Bug', 'Bug'],
      extraLexicon: ['Unclear', 'unclear'],
      agentAccountIds: ['agent-1', 'agent-1'],
    });
    expect(ok.success && ok.data.version).toBe(2);
    expect(ok.success && ok.data.enabled).toBe(true); // server-controlled field preserved
    expect(ok.success && ok.data.issueTypes).toEqual(['Bug']);
    expect(ok.success && ok.data.extraLexicon).toEqual(['unclear']);
  });

  it('AUD: mutating services re-validate their own inputs and touch no storage when invalid', async () => {
    const a = mk();
    const before = a.storage.calls.length;
    for (const bad of ['', 'pk', 'P', 'TOOLONGPROJECT1', 'PK; DROP', 'PK:1', '../x']) {
      const e = await enableProject(a.deps, bad);
      expect(!e.success && e.error.code).toBe('VALIDATION');
      const sv = await saveSettings(a.deps, bad, 0, valid());
      expect(!sv.success && sv.error.code).toBe('VALIDATION');
    }
    expect(a.storage.calls.length).toBe(before);
    await enableProject(a.deps, 'PK');
    const calls = a.storage.calls.length;
    for (const input of [
      { ...valid(), windowHours: 0 },
      { ...valid(), lossThreshold: 1000 },
      { ...valid(), extraLexicon: ['x'.repeat(500)] },
      { ...valid(), rogue: true },
    ] as unknown as SettingsInput[]) {
      const r = await saveSettings(a.deps, 'PK', 1, input);
      expect(!r.success && r.error.code).toBe('VALIDATION');
    }
    for (const v of [-1, 1.5, Number.NaN]) {
      const r = await saveSettings(a.deps, 'PK', v, valid());
      expect(!r.success && r.error.code).toBe('VALIDATION');
    }
    expect(a.storage.calls.length).toBe(calls);
    expect(a.storage.dump()[Keys.cfg('PK')]).toMatchObject({ version: 1 });
  });

  it('two concurrent saves from the same version: exactly one wins, the other CONFLICT (CAS)', async () => {
    for (let i = 0; i < 5; i++) {
      const a = mk();
      await enableProject(a.deps, 'PK');
      a.storage.latency(3);
      const [x, y] = await Promise.all([
        saveSettings(a.deps, 'PK', 1, { ...valid(), windowHours: 10 }),
        saveSettings(a.deps, 'PK', 1, { ...valid(), windowHours: 20 }),
      ]);
      const wins = [x, y].filter((r) => r.success);
      expect(wins).toHaveLength(1);
      const loser = [x, y].find((r) => !r.success);
      expect(loser?.success === false && loser.error.code).toBe('CONFLICT');
      const final = await loadSettings(a.deps, 'PK');
      expect(final.success && final.data.version).toBe(2);
      expect(final.success && final.data.windowHours).toBe(
        wins[0]?.success ? wins[0].data.windowHours : -1,
      );
    }
  });

  it('claim keys are TTL-limited so a crash between claim and write only blocks ~60 s', async () => {
    const a = mk();
    await enableProject(a.deps, 'PK');
    // crash after claim: claim exists, cfg not written
    await a.storage.setIfAbsent(Keys.cfgClaim('PK', 2), { at: 0 }, { ttlSeconds: 60 });
    const blocked = await saveSettings(a.deps, 'PK', 1, valid());
    expect(!blocked.success && blocked.error.code).toBe('CONFLICT');
    await a.clock.advance(61_000);
    expect((await saveSettings(a.deps, 'PK', 1, valid())).success).toBe(true);
  });

  it('storage failures are surfaced (never reported as saved)', async () => {
    const a = mk();
    await enableProject(a.deps, 'PK');
    a.storage.failWhen((c) => c.op === 'set' && c.keys[0] === Keys.cfg('PK'), 'UPSTREAM');
    const r = await saveSettings(a.deps, 'PK', 1, valid());
    expect(r.success).toBe(false);
    a.storage.clearFaults();
    a.storage.failNext('setIfAbsent');
    expect((await saveSettings(a.deps, 'PK', 1, valid())).success).toBe(false);
  });

  it('index: cap at 50 projects; remove works; failures propagate', async () => {
    const a = mk();
    for (let i = 0; i < 50; i++)
      expect(
        (await setProjectIndexed(a.deps, `P${String(i).padStart(2, '0')}`, true)).success,
      ).toBe(true);
    const over = await setProjectIndexed(a.deps, 'OVERFLOW', true);
    expect(!over.success && over.error.code).toBe('VALIDATION');
    expect((await setProjectIndexed(a.deps, 'P00', false)).success).toBe(true);
    expect((await setProjectIndexed(a.deps, 'P00', false)).success).toBe(true);
    const idx = await loadEnabledProjects(a.deps);
    expect(idx.success && idx.data).toHaveLength(49);
    await a.storage.set(Keys.cfgIndex, { projects: 'x' });
    expect((await setProjectIndexed(a.deps, 'P00', true)).success).toBe(false);
  });

  it('index: lost-update race is detected by write-then-verify and retried', async () => {
    const a = mk();
    let injected = false;
    const base = a.deps.storage;
    const storage = new Proxy(base, {
      get(t, p, r) {
        if (p !== 'set') return Reflect.get(t, p, r) as unknown;
        return async (k: string, v: unknown, o?: object) => {
          const res = await base.set(k, v, o);
          if (k === Keys.cfgIndex && !injected) {
            injected = true;
            await base.set(Keys.cfgIndex, { projects: ['ZZ'] }); // a concurrent writer overwrote us
          }
          return res;
        };
      },
    });
    const r = await setProjectIndexed({ storage }, 'PK', true);
    expect(r.success).toBe(true);
    const idx = await loadEnabledProjects(a.deps);
    expect(idx.success && idx.data).toContain('PK');
  });
});

describe('settingsHash', () => {
  const crypto = mk().deps;
  const base = defaultSettings();
  it('is stable across ordering, version, enabled and sampleMode', () => {
    const h = settingsHash(base, crypto);
    expect(h).toMatch(/^[0-9a-f]{32}$/);
    expect(settingsHash({ ...base, issueTypes: [...base.issueTypes].reverse() }, crypto)).toBe(h);
    expect(settingsHash({ ...base, version: 9, enabled: true, sampleMode: true }, crypto)).toBe(h);
    expect(
      settingsHash({ ...base, statusOverrides: { '1': 'build', '2': 'review' } }, crypto),
    ).toBe(settingsHash({ ...base, statusOverrides: { '2': 'review', '1': 'build' } }, crypto));
    expect(
      settingsHash(
        { ...base, excludedResolutions: base.excludedResolutions.map((r) => r.toUpperCase()) },
        crypto,
      ),
    ).toBe(h);
  });
  it('changes with every analysis-relevant field', () => {
    const h = settingsHash(base, crypto);
    const variants = [
      { windowHours: 48 },
      { lossThreshold: 30 },
      { lookbackDays: 30 },
      { issueTypes: ['Bug'] },
      { agentAccountIds: ['abc'] },
      { extraLexicon: ['huh'] },
      { excludedResolutions: ['Done'] },
      { statusOverrides: { '10': 'done' as const } },
    ];
    const hashes = new Set([h]);
    for (const v of variants) {
      const x = settingsHash({ ...base, ...v }, crypto);
      expect(x).not.toBe(h);
      hashes.add(x);
    }
    expect(hashes.size).toBe(variants.length + 1);
  });
  it('applySettingsInput preserves server-controlled fields', () => {
    const next = applySettingsInput(
      { ...base, enabled: true, version: 4, excludedResolutions: ['X'] },
      valid(),
    );
    expect(next).toMatchObject({ enabled: true, version: 5, excludedResolutions: ['X'] });
  });
});

describe('SettingsInputSchema validation boundaries', () => {
  const v = valid();
  const bad = (patch: Record<string, unknown>): boolean =>
    !SettingsInputSchema.safeParse({ ...v, ...patch }).success;
  it('window 1..336, threshold 5..60, lookback 14..365, integers only', () => {
    expect([
      bad({ windowHours: 0 }),
      bad({ windowHours: 1 }),
      bad({ windowHours: 336 }),
      bad({ windowHours: 337 }),
    ]).toEqual([true, false, false, true]);
    expect([
      bad({ lossThreshold: 4 }),
      bad({ lossThreshold: 5 }),
      bad({ lossThreshold: 60 }),
      bad({ lossThreshold: 61 }),
    ]).toEqual([true, false, false, true]);
    expect([
      bad({ lookbackDays: 13 }),
      bad({ lookbackDays: 14 }),
      bad({ lookbackDays: 365 }),
      bad({ lookbackDays: 366 }),
    ]).toEqual([true, false, false, true]);
    expect([
      bad({ windowHours: 1.5 }),
      bad({ windowHours: '72' }),
      bad({ windowHours: Number.NaN }),
    ]).toEqual([true, true, true]);
  });
  it('collections: sizes, formats, unknown keys rejected', () => {
    expect(bad({ issueTypes: Array.from({ length: 31 }, (_, i) => `T${String(i)}`) })).toBe(true);
    expect(bad({ issueTypes: ['  '] })).toBe(true);
    expect(bad({ agentAccountIds: Array.from({ length: 21 }, (_, i) => `acc${String(i)}`) })).toBe(
      true,
    );
    expect(bad({ agentAccountIds: ['bad id!'] })).toBe(true);
    expect(bad({ extraLexicon: ['x'] })).toBe(true);
    expect(bad({ extraLexicon: ['ok term'] })).toBe(false);
    expect(bad({ statusOverrides: { 'not-an-id': 'build' } })).toBe(true);
    expect(bad({ statusOverrides: { '10001': 'bogus' } })).toBe(true);
    expect(bad({ statusOverrides: { '10001': 'build' } })).toBe(false);
    expect(bad({ extra: 1 })).toBe(true);
    expect(SettingsInputSchema.safeParse({}).success).toBe(false);
  });
});
