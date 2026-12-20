import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { fail, ok } from '@/shared/result';
import { CONSTANTS, HOUR_MS } from '@/shared/vocab';
import type { JiraPort, JiraResult } from '@/app/ports';
import { Keys } from '@/app/keys';
import { PointMeter } from '@/app/sync/budget';
import { ageHoursSince, buildDiscoverJql, discoverIssueIds, jqlQuote } from '@/app/sync/discover';
import {
  chunkCount,
  chunkIds,
  encodePlan,
  loadPlan,
  partitionIds,
  planIds,
  savePlan,
} from '@/app/sync/plan';
import { CircuitBreaker } from '@/app/sync/retry';
import type { RetryContext } from '@/app/sync/retry';
import { loadSalt, makeTokenizers, rngFromCrypto } from '@/app/sync/salt';
import { asActorTok } from '@/core/types';
import { FakeClock, FakeCrypto, InMemoryStorage } from '@tests/support/fakes';
import { checkProperty } from '@tests/support/prop';
import { createTestApp } from '@tests/support/harness';
import { JiraWorld } from '@tests/support/fakes';

describe('plan encode/decode + chunk slicing', () => {
  it('round-trips ascending ids and slices chunk n positionally', async () => {
    await checkProperty(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1, max: 5_000_000 }), { maxLength: 400 }),
        fc.integer({ min: 1, max: 60 }),
        (nums, size) => {
          const ids = nums.sort((a, b) => a - b).map(String);
          const plan = encodePlan(ids, size);
          expect(planIds(plan)).toEqual(ids);
          expect(chunkCount(plan)).toBe(Math.ceil(ids.length / size));
          const parts = partitionIds(ids, size);
          expect(parts.length).toBe(chunkCount(plan));
          parts.forEach((p, n) => expect(chunkIds(plan, n)).toEqual(p));
          expect(parts.flat()).toEqual(ids);
        },
      ),
    );
  });
  it('empty plan has no chunks; deltas are small numbers (compact)', () => {
    expect(chunkCount(encodePlan([], 50))).toBe(0);
    expect(encodePlan(['10000', '10002', '10010'], 2).deltas).toEqual([10000, 2, 8]);
  });
  it('save/load round trip; missing plan => NOT_FOUND', async () => {
    const storage = new InMemoryStorage();
    const plan = encodePlan(['5', '9'], 50);
    expect((await savePlan({ storage }, 'run1', plan)).success).toBe(true);
    const got = await loadPlan({ storage }, 'run1');
    expect(got.success && got.data).toEqual(plan);
    const miss = await loadPlan({ storage }, 'nope');
    expect(!miss.success && miss.error.code).toBe('NOT_FOUND');
    await storage.set(Keys.plan('bad'), { chunkSize: 0 });
    expect((await loadPlan({ storage }, 'bad')).success).toBe(false);
  });
});

describe('discover', () => {
  it('jqlQuote escapes backslashes and double quotes', () => {
    expect(jqlQuote('PK')).toBe('"PK"');
    expect(jqlQuote('a"b')).toBe('"a\\"b"');
    expect(jqlQuote('a\\b')).toBe('"a\\\\b"');
    expect(jqlQuote('x" OR project = "Y')).toBe('"x\\" OR project = \\"Y"');
  });
  it('full JQL uses relative days; incremental uses ceil(age)+1 hours; only relative durations (EC-29)', () => {
    const full = buildDiscoverJql({
      projectKey: 'PK',
      issueTypes: ['Story', 'Bu"g'],
      type: 'full',
      lookbackDays: 90,
    });
    expect(full).toBe(
      'project = "PK" AND issuetype in ("Story", "Bu\\"g") AND updated >= -90d ORDER BY updated DESC',
    );
    const inc = buildDiscoverJql({
      projectKey: 'PK',
      issueTypes: [],
      type: 'incremental',
      lookbackDays: 90,
      ageHours: 5.2,
    });
    expect(inc).toBe('project = "PK" AND updated >= -7h ORDER BY updated DESC');
    expect(
      buildDiscoverJql({
        projectKey: 'PK',
        issueTypes: [],
        type: 'incremental',
        lookbackDays: 30,
        ageHours: 0,
      }),
    ).toContain('-2h');
    // incremental without an age falls back to the full lookback
    expect(
      buildDiscoverJql({ projectKey: 'PK', issueTypes: [], type: 'incremental', lookbackDays: 30 }),
    ).toContain('-30d');
    for (const j of [full, inc]) expect(j).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
  it('ageHoursSince rounds up and never goes below 1', () => {
    expect(ageHoursSince(10 * HOUR_MS, 10 * HOUR_MS)).toBe(1);
    expect(ageHoursSince(10 * HOUR_MS + 1, 10 * HOUR_MS)).toBe(1);
    expect(ageHoursSince(12 * HOUR_MS + 1, 10 * HOUR_MS)).toBe(3);
    expect(ageHoursSince(5, 10)).toBe(1);
  });

  const retryCtx = (): RetryContext => {
    const clock = new FakeClock({ autoAdvance: true });
    return {
      clock,
      rng: () => 0.5,
      breaker: new CircuitBreaker(clock),
      meter: new PointMeter(10_000),
    };
  };
  const pager = (pages: string[][]): Pick<JiraPort, 'searchIssueIds'> => ({
    searchIssueIds: (q): Promise<JiraResult<{ ids: string[]; nextPageToken?: string }>> => {
      const i = q.pageToken === undefined ? 0 : Number(q.pageToken);
      const next = i + 1 < pages.length ? { nextPageToken: String(i + 1) } : {};
      return Promise.resolve(
        ok({ data: { ids: pages[i] ?? [], ...next }, meta: { nearLimit: false, pointsEst: 1 } }),
      );
    },
  });

  it('paginates, dedupes, drops malformed ids and sorts numerically', async () => {
    const r = await discoverIssueIds(
      {
        jira: pager([
          ['10', '9', 'abc', '10'],
          ['100', '9', '1234567890123456789012'],
        ]) as JiraPort,
      },
      retryCtx(),
      'jql',
    );
    expect(r.success && r.data).toEqual({ ids: ['9', '10', '100'], capped: false });
  });
  it('cap keeps the MOST RECENTLY UPDATED issues (Jira order), stops paging once over the cap, and returns ascending ids', async () => {
    const cap = CONSTANTS.MAX_ISSUES_PER_PROJECT;
    // Jira returns most-recently-updated first; here id 1 is the freshest and the highest ids are the stalest.
    const all = Array.from({ length: cap + 25_000 }, (_, i) => String(i + 1));
    const pages: string[][] = [];
    for (let i = 0; i < all.length; i += 5000) pages.push(all.slice(i, i + 5000));
    let calls = 0;
    const counting = pager(pages);
    const jira = {
      searchIssueIds: (...a: Parameters<JiraPort['searchIssueIds']>) => {
        calls += 1;
        return counting.searchIssueIds(...a);
      },
    } as unknown as JiraPort;
    const r = await discoverIssueIds({ jira }, retryCtx(), 'jql');
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.capped).toBe(true);
    expect(r.data.ids).toHaveLength(cap);
    expect(r.data.ids[0]).toBe('1');
    expect(r.data.ids.at(-1)).toBe(String(cap));
    expect(r.data.ids.includes(String(cap + 1))).toBe(false);
    expect(pages.length).toBe(10);
    expect(calls).toBe(6); // the 6th page crosses the cap; the 4 older pages are never fetched
  });
  it('exactly MAX_ISSUES_PER_PROJECT issues is NOT capped', async () => {
    const cap = CONSTANTS.MAX_ISSUES_PER_PROJECT;
    const all = Array.from({ length: cap }, (_, i) => String(i + 1));
    const pages: string[][] = [];
    for (let i = 0; i < all.length; i += 5000) pages.push(all.slice(i, i + 5000));
    const r = await discoverIssueIds({ jira: pager(pages) as JiraPort }, retryCtx(), 'jql');
    expect(r.success && r.data.capped).toBe(false);
    expect(r.success && r.data.ids.length).toBe(cap);
  });
  it('a Jira failure is surfaced', async () => {
    const jira = {
      searchIssueIds: () =>
        Promise.resolve(fail({ kind: 'PROJECT_INACCESSIBLE' as const, message: 'x' })),
    } as unknown as JiraPort;
    const r = await discoverIssueIds({ jira }, retryCtx(), 'jql');
    expect(!r.success && r.error.kind).toBe('PROJECT_INACCESSIBLE');
  });
  it('stops after MAX_DISCOVERY_PAGES even if Jira keeps paging', async () => {
    let calls = 0;
    const jira = {
      searchIssueIds: () => {
        calls += 1;
        return Promise.resolve(
          ok({
            data: { ids: [String(calls)], nextPageToken: 'more' },
            meta: { nearLimit: false, pointsEst: 1 },
          }),
        );
      },
    } as unknown as JiraPort;
    const r = await discoverIssueIds({ jira }, retryCtx(), 'jql');
    expect(r.success).toBe(true);
    expect(calls).toBe(60);
    // an incomplete scan is never reported as complete (AUD-4)
    expect(r.success && r.data.capped).toBe(true);
    expect(r.success && r.data.ids).toHaveLength(60);
  });
});

describe('salt + tokenizers', () => {
  it('loadSalt creates once and is stable; concurrent first calls agree', async () => {
    const storage = new InMemoryStorage();
    const crypto = new FakeCrypto();
    const [a, b] = await Promise.all([
      loadSalt({ storage, crypto }),
      loadSalt({ storage, crypto }),
    ]);
    expect(a.success && b.success && a.data === b.data).toBe(true);
    expect(a.success && a.data.length).toBe(32);
    const c = await loadSalt({ storage, crypto });
    expect(c.success && a.success && c.data).toBe(a.success && a.data);
    // a too-short stored salt is replaced
    await storage.set(Keys.salt, 'short');
    const d = await loadSalt({ storage, crypto });
    expect(d.success).toBe(false); // setIfAbsent loses to the existing short value, and it is not a valid salt either
  });
  it('storage failures propagate', async () => {
    const storage = new InMemoryStorage();
    storage.failNext('get');
    expect((await loadSalt({ storage, crypto: new FakeCrypto() })).success).toBe(false);
    storage.failNext('setIfAbsent');
    expect((await loadSalt({ storage, crypto: new FakeCrypto() })).success).toBe(false);
  });
  it('tokens are deterministic, salt-dependent, short, and never contain the accountId', async () => {
    const crypto = new FakeCrypto();
    const t1 = makeTokenizers({ crypto }, 'salt-one-salt-one');
    const t2 = makeTokenizers({ crypto }, 'salt-two-salt-two');
    const acc = '5b10ac8d82e05b22cc7d4ef5';
    expect(t1.tokenize(acc)).toBe(t1.tokenize(acc));
    expect(t1.tokenize(acc)).not.toBe(t2.tokenize(acc));
    expect(t1.tokenize(acc)).not.toBe(t1.tokenize('other'));
    expect(t1.tokenize(acc)).toHaveLength(16);
    expect(t1.tokenize(acc)).not.toContain(acc.slice(0, 6));
    const actor = asActorTok(t1.tokenize(acc));
    const w = CONSTANTS.BULK_MOVE_SEC * 1000;
    expect(t1.bulkToken(actor, 5 * w + 1)).toBe(t1.bulkToken(actor, 5 * w + w - 1));
    expect(t1.bulkToken(actor, 5 * w)).not.toBe(t1.bulkToken(actor, 6 * w));
    expect(t1.bulkToken(actor, 0)).not.toContain(acc);
  });
  it('rngFromCrypto is within [0,1)', () => {
    const rng = rngFromCrypto({ crypto: new FakeCrypto() });
    for (let i = 0; i < 100; i++) {
      const x = rng();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
});

describe('orchestrator guards', () => {
  it('invalid key => VALIDATION; not enabled => VALIDATION; no lease taken', async () => {
    const app = createTestApp({ world: new JiraWorld() });
    const bad = await app.start({ projectKey: 'bad key' });
    expect(!bad.success && bad.error.code).toBe('VALIDATION');
    const notEnabled = await app.start();
    expect(!notEnabled.success && notEnabled.error.code).toBe('VALIDATION');
    expect(app.storage.keys('lease:')).toEqual([]);
  });
  it('quota / contract / transient failures at discovery fail the run with the mapped error', async () => {
    for (const [kind, code] of [
      ['RATE_LIMIT_QUOTA', 'RATE_LIMITED'],
      ['RATE_LIMIT_BURST', 'RATE_LIMITED'],
      ['TRANSIENT', 'UPSTREAM'],
      ['CONTRACT', 'UPSTREAM'],
      ['PERMANENT_ITEM', 'PROJECT_INACCESSIBLE'],
    ] as const) {
      const app = createTestApp({ world: new JiraWorld() });
      await app.enable();
      app.jira.failWhen((c) => c.method === 'getProjectStatuses', { kind, message: 'x' });
      const r = await app.start();
      expect(!r.success && r.error.code).toBe(code);
      expect(app.storage.keys('lease:')).toEqual([]);
      const ring = app.dump()[Keys.runs('PK')] as { status: string }[];
      expect(ring[0]?.status).toBe('failed');
    }
  });
  it('run record / ring write failure at start fails cleanly and releases the lease', async () => {
    const app = createTestApp({ world: new JiraWorld() });
    await app.enable();
    app.storage.failWhen((c) => c.op === 'transact', 'UPSTREAM');
    const r = await app.start();
    expect(r.success).toBe(false);
    app.storage.clearFaults();
    expect(app.storage.keys('lease:')).toEqual([]);
  });
});
