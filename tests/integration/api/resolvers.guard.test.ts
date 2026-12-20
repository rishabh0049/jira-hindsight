/**
 * FR-17 / plan/08 §4: every resolver function × {no principal, no browse, non-admin on admin fns, invalid payload, ok}.
 * Guard order is auth → permission → validation → business rules, and failures never call Jira before the principal
 * is known (SEC-01) nor throw.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { USE_CASES } from '@/app/queries';
import type { Caller } from '@/app/queries';
import type { DefName } from '@/shared/defs';
import type { StorageSnapshot } from '@tests/support/fakes';
import { loadSettings, makeEnv, toSettingsInput } from './support';
import type { ApiEnv } from './support';

interface Case {
  name: DefName;
  admin: boolean;
  ok: () => Record<string, unknown>;
  /** key that is routed on (projectKey / issueKey) */
  keyField: 'projectKey' | 'issueKey';
  extraInvalid?: () => Record<string, unknown>[];
}

let env: ApiEnv;
let synced: StorageSnapshot;
let okSettings: Record<string, unknown>;

const PK = 'PK';
const CASES: Case[] = [
  { name: 'getBootstrap', admin: false, keyField: 'projectKey', ok: () => ({ projectKey: PK }) },
  {
    name: 'getOverview',
    admin: false,
    keyField: 'projectKey',
    ok: () => ({ projectKey: PK, mode: 'live' }),
    extraInvalid: () => [
      { projectKey: PK, mode: 'nope' },
      { projectKey: PK, mode: 'live', ifSeq: -1 },
      { projectKey: PK, mode: 'live', ifSeq: '1' },
    ],
  },
  {
    name: 'getEdgeDetail',
    admin: false,
    keyField: 'projectKey',
    ok: () => ({ projectKey: PK, edgeId: 'define>build', mode: 'live' }),
    extraInvalid: () => [
      { projectKey: PK, edgeId: 'build>define', mode: 'live' },
      { projectKey: PK, edgeId: 'x', mode: 'live' },
    ],
  },
  {
    name: 'getTrends',
    admin: false,
    keyField: 'projectKey',
    ok: () => ({ projectKey: PK, mode: 'live', weeks: 8 }),
    extraInvalid: () => [
      { projectKey: PK, mode: 'live', weeks: 3 },
      { projectKey: PK, mode: 'live', weeks: 27 },
      { projectKey: PK, mode: 'live', weeks: 8.5 },
    ],
  },
  {
    name: 'getReplay',
    admin: false,
    keyField: 'projectKey',
    ok: () => ({ projectKey: PK, mode: 'live', days: 30 }),
    extraInvalid: () => [
      { projectKey: PK, mode: 'live', days: 6 },
      { projectKey: PK, mode: 'live', days: 91 },
    ],
  },
  { name: 'getGuardBrief', admin: false, keyField: 'issueKey', ok: () => ({ issueKey: 'PK-5' }) },
  {
    name: 'markGuardSeen',
    admin: false,
    keyField: 'issueKey',
    ok: () => ({ issueKey: 'PK-5', edgeId: 'build>review' }),
    extraInvalid: () => [{ issueKey: 'PK-5', edgeId: 'nope' }, { issueKey: 'PK-5' }],
  },
  { name: 'startSync', admin: true, keyField: 'projectKey', ok: () => ({ projectKey: PK }) },
  { name: 'getSyncStatus', admin: false, keyField: 'projectKey', ok: () => ({ projectKey: PK }) },
  { name: 'getRunHistory', admin: false, keyField: 'projectKey', ok: () => ({ projectKey: PK }) },
  {
    name: 'saveSettings',
    admin: true,
    keyField: 'projectKey',
    ok: () => ({ projectKey: PK, expectedVersion: 1, settings: okSettings }),
    extraInvalid: () => [
      { projectKey: PK, expectedVersion: 1, settings: { ...okSettings, windowHours: 0 } },
      { projectKey: PK, expectedVersion: 1, settings: { ...okSettings, hacked: true } },
      { projectKey: PK, expectedVersion: 1, settings: { ...okSettings, agentAccountIds: ['x'] } },
      {
        projectKey: PK,
        expectedVersion: 1,
        settings: { ...okSettings, statusOverrides: { abc: 'build' } },
      },
      { projectKey: PK, expectedVersion: -1, settings: okSettings },
    ],
  },
  { name: 'enableProject', admin: true, keyField: 'projectKey', ok: () => ({ projectKey: PK }) },
  {
    name: 'purgeData',
    admin: true,
    keyField: 'projectKey',
    ok: () => ({ projectKey: PK, confirm: 'DELETE' }),
    extraInvalid: () => [
      { projectKey: PK, confirm: 'delete' },
      { projectKey: PK, confirm: true },
      { projectKey: PK },
    ],
  },
];

beforeAll(async () => {
  env = makeEnv({ issues: 150 });
  await env.sync();
  synced = env.storage.snapshot();
  const s = await loadSettings(env.deps, PK);
  if (!s.success) throw new Error('settings');
  okSettings = { ...toSettingsInput(s.data) };
});

beforeEach(() => {
  env.storage.restore(synced);
  env.jira.resetStats();
  env.logger.clear();
});

describe.each(CASES)('resolver $name', (c) => {
  const run = (caller: Caller, raw: unknown) => USE_CASES[c.name](env.deps, caller, raw);
  const jiraCalls = (): number => env.jira.callLog.length;

  it('no principal ⇒ UNAUTHORIZED and no Jira call', async () => {
    for (const caller of [{}, { accountId: null }, { accountId: '' }, { accountId: '   ' }]) {
      const r = await run(caller, c.ok());
      expect(r).toMatchObject({ success: false, error: { code: 'UNAUTHORIZED' } });
    }
    expect(jiraCalls()).toBe(0);
  });

  it('no Browse ⇒ FORBIDDEN, no data', async () => {
    const r = await run(env.as(env.world.people.erin), c.ok());
    expect(r).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(JSON.stringify(r)).not.toContain('"data"');
  });

  it('anonymous customer (no browse) ⇒ FORBIDDEN', async () => {
    const r = await run(env.as(env.world.people.customer), c.ok());
    expect(r).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
  });

  if (c.admin) {
    it('non-admin member (Browse only) ⇒ FORBIDDEN (EC-62)', async () => {
      const before = JSON.stringify(env.storage.dump());
      const r = await run(env.as(env.world.people.bob), c.ok());
      expect(r).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
      expect(JSON.stringify(env.storage.dump())).toBe(before);
    });
  }

  it('invalid payloads ⇒ VALIDATION (extra keys, wrong types, bad key regex)', async () => {
    const alice = env.as(env.world.people.alice);
    const ok = c.ok();
    const bad: unknown[] = [
      { ...ok, evil: 1 },
      { ...ok, accountId: 'attacker' },
      { ...ok, [c.keyField]: 'not a key!' },
      { ...ok, [c.keyField]: 12345 },
      { ...ok, [c.keyField]: c.keyField === 'projectKey' ? 'pk' : 'PK-x' },
      {},
      null,
      [],
      'PK',
      ...(c.extraInvalid?.() ?? []),
    ];
    const before = JSON.stringify(env.storage.dump());
    for (const payload of bad) {
      const r = await run(alice, payload);
      expect(r.success, JSON.stringify(payload)).toBe(false);
      if (!r.success) expect(r.error.code).toBe('VALIDATION');
    }
    expect(JSON.stringify(env.storage.dump())).toBe(before);
  });

  it('ok ⇒ success for an authorised caller', async () => {
    const caller = env.as(c.admin ? env.world.people.alice : env.world.people.bob);
    const r = await run(caller, c.ok());
    expect(r.success, JSON.stringify(r)).toBe(true);
  });
});

describe('sample mode needs Browse only', () => {
  it('bob (non-admin) reads sample; erin (no browse) is refused', async () => {
    for (const [name, raw] of [
      ['getOverview', { projectKey: PK, mode: 'sample' }],
      ['getEdgeDetail', { projectKey: PK, edgeId: 'define>build', mode: 'sample' }],
      ['getTrends', { projectKey: PK, mode: 'sample' }],
      ['getReplay', { projectKey: PK, mode: 'sample' }],
    ] as const) {
      const ok = await USE_CASES[name](env.deps, env.as(env.world.people.bob), raw);
      expect(ok.success, name).toBe(true);
      const no = await USE_CASES[name](env.deps, env.as(env.world.people.erin), raw);
      expect(no, name).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    }
  });
});
