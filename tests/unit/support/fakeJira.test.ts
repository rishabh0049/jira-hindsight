import { describe, expect, it } from 'vitest';
import type { JiraCallOptions, JiraResult } from '@/app/ports';
import { FakeClock, FakeJira, JiraWorld } from '@tests/support/fakes';

const APP: JiraCallOptions = { as: 'app', timeoutMs: 20_000 };
const USER: JiraCallOptions = { as: 'user', timeoutMs: 10_000 };
const HOUR = 3_600_000;

function setup(issues = 200, opts: ConstructorParameters<typeof FakeJira>[1] = {}) {
  const clock = new FakeClock();
  const world = new JiraWorld();
  const summary = world.generate({ seed: 21, issues });
  const jira = new FakeJira(world, { clock, ...opts });
  return { clock, world, summary, jira };
}
const data = <T>(r: JiraResult<T>): T => {
  if (!r.success) throw new Error(`expected success, got ${r.error.kind}: ${r.error.message}`);
  return r.data.data;
};
const kind = <T>(r: JiraResult<T>): string => (r.success ? 'ok' : r.error.kind);

async function allIds(
  jira: FakeJira,
  jql: string,
  o = APP,
  maxResults?: number,
): Promise<string[]> {
  const ids: string[] = [];
  let token: string | undefined;
  for (let guard = 0; guard < 1000; guard += 1) {
    const r = data(
      await jira.searchIssueIds(
        {
          jql,
          ...(token === undefined ? {} : { pageToken: token }),
          ...(maxResults === undefined ? {} : { maxResults }),
        },
        o,
      ),
    );
    ids.push(...r.ids);
    token = r.nextPageToken;
    if (!token) return ids;
  }
  throw new Error('pagination did not terminate');
}

describe('searchIssueIds', () => {
  it('collecting every page equals all matching issues (several orders)', async () => {
    const { jira, world, clock } = setup(250, { idPageSize: 37 });
    const all = world.issues.map((i) => i.id).sort((a, b) => Number(a) - Number(b));
    expect(await allIds(jira, 'project = "PK" ORDER BY id ASC')).toEqual(all);
    expect(await allIds(jira, 'project = "PK" ORDER BY id DESC')).toEqual([...all].reverse());
    const byCreated = await allIds(jira, 'project = PK ORDER BY created ASC');
    expect(new Set(byCreated)).toEqual(new Set(all));
    expect(byCreated).toHaveLength(all.length);
    expect(await allIds(jira, 'project = PK ORDER BY key DESC')).toHaveLength(all.length);
    expect(await allIds(jira, 'project = PK ORDER BY updated DESC')).toHaveLength(all.length);

    const stories = world.issues
      .filter((i) => ['Story', 'Task'].includes(i.issueType))
      .map((i) => i.id);
    expect(
      new Set(
        await allIds(jira, 'project = "PK" AND issuetype in ("Story","Task") ORDER BY id ASC'),
      ),
    ).toEqual(new Set(stories));
    const recent = world.issues.filter((i) => i.updated >= clock.now() - 3 * 24 * HOUR).length;
    expect(await allIds(jira, 'project = "PK" AND updated >= -3d ORDER BY id ASC')).toHaveLength(
      recent,
    );
    expect(recent).toBeLessThan(all.length);
    expect(jira.violations).toEqual([]);
  });

  it('honours maxResults, id in (...), and mutation between pages (no dups, new issues appear)', async () => {
    const { jira, world } = setup(60);
    const first = data(await jira.searchIssueIds({ jql: 'project = PK', maxResults: 5 }, APP));
    expect(first.ids).toHaveLength(5);
    expect(first.nextPageToken).toBeDefined();
    const added = world.createIssue({ at: world.now - 1000 });
    const rest = await allIds(jira, 'project = PK', APP, 5);
    expect(rest).toContain(added.id);
    const ids = world.issues.slice(0, 3).map((i) => i.id);
    expect(await allIds(jira, `id in (${ids.join(',')})`)).toEqual(ids);
    let token = first.nextPageToken;
    const seen = new Set(first.ids);
    while (token !== undefined) {
      const page = data(
        await jira.searchIssueIds({ jql: 'project = PK', pageToken: token, maxResults: 5 }, APP),
      );
      for (const id of page.ids) {
        expect(seen.has(id)).toBe(false);
        seen.add(id);
      }
      token = page.nextPageToken;
    }
  });

  it('rejects bad JQL, bad tokens, mismatched tokens and bad page sizes', async () => {
    const { jira } = setup(30, { idPageSize: 5 });
    expect(kind(await jira.searchIssueIds({ jql: 'foo = 1' }, APP))).toBe('PERMANENT_ITEM');
    expect(jira.violations.length).toBe(1);
    expect(
      kind(await jira.searchIssueIds({ jql: 'project = PK', pageToken: 'garbage' }, APP)),
    ).toBe('PERMANENT_ITEM');
    const page = data(await jira.searchIssueIds({ jql: 'project = PK' }, APP));
    expect(
      kind(
        await jira.searchIssueIds(
          { jql: 'project = PK AND issuetype = Bug', pageToken: page.nextPageToken ?? '' },
          APP,
        ),
      ),
    ).toBe('PERMANENT_ITEM');
    expect(kind(await jira.searchIssueIds({ jql: 'project = PK', maxResults: 0 }, APP))).toBe(
      'PERMANENT_ITEM',
    );
    const bad = Buffer.from(JSON.stringify({ v: [], i: 1, h: 'x' })).toString('base64url');
    expect(kind(await jira.searchIssueIds({ jql: 'project = PK', pageToken: bad }, APP))).toBe(
      'PERMANENT_ITEM',
    );
    expect(kind(await jira.searchIssueIds({ jql: 'project = NOPE' }, APP))).toBe(
      'PROJECT_INACCESSIBLE',
    );
  });

  it('permission model: no-browse and anonymous users get PROJECT_INACCESSIBLE; app sees everything', async () => {
    const { jira, world } = setup(40);
    const { erin, bob } = world.people;
    jira.setUser(erin);
    const r = await jira.searchIssueIds({ jql: 'project = PK' }, USER);
    expect(r.success ? 'ok' : r.error).toMatchObject({ kind: 'PROJECT_INACCESSIBLE', status: 400 });
    expect(
      data(await jira.searchIssueIds({ jql: 'project = PK' }, APP)).ids.length,
    ).toBeGreaterThan(0);
    expect(data(await jira.searchIssueIds({ jql: 'issuetype = Story' }, USER)).ids).toEqual([]);
    jira.setUser(null);
    expect(jira.user).toBeNull();
    const anon = await jira.searchIssueIds({ jql: 'project = PK' }, USER);
    expect(!anon.success && anon.error.status).toBe(401);
    expect(kind(await jira.searchIssueIds({ jql: 'issuetype = Story' }, USER))).toBe(
      'PROJECT_INACCESSIBLE',
    );
    jira.setUser(bob.accountId);
    expect(
      data(await jira.searchIssueIds({ jql: 'project = PK' }, USER)).ids.length,
    ).toBeGreaterThan(0);
  });

  it('issue-level security hides issues from other users but not from the app', async () => {
    const { jira, world } = setup(20);
    const secret = world.createIssue({
      at: world.now - 1000,
      restrictedTo: [world.people.alice.accountId],
    });
    jira.setUser(world.people.bob);
    expect(await allIds(jira, 'project = PK', USER)).not.toContain(secret.id);
    expect(await allIds(jira, 'project = PK', APP)).toContain(secret.id);
    expect(data(await jira.getIssue(secret.key, ['summary'], USER))).toBeNull();
    expect(data(await jira.getIssue(secret.key, ['summary'], APP))?.id).toBe(secret.id);
    expect(
      data(await jira.resolveKeys([secret.id, world.issues[0]!.id], USER)).map((x) => x.id),
    ).toEqual([world.issues[0]!.id]);
    expect(data(await jira.resolveKeys([secret.id, 'nope'], APP))).toEqual([
      { id: secret.id, key: secret.key },
    ]);
    expect(kind(await jira.fetchComments(secret.id, USER))).toBe('PERMANENT_ITEM');
  });
});

describe('batch reads', () => {
  it('searchIssues: fields, ordering, cap on ids, comment cap, forbidden omitted', async () => {
    const { jira, world } = setup(80, { commentCap: 1 });
    const ids = world.issues
      .slice(0, 10)
      .map((i) => i.id)
      .reverse();
    const r = data(await jira.searchIssues({ ids, fields: ['status', 'comment'] }, APP));
    expect(r.issues.map((i) => i.id)).toEqual([...ids].reverse());
    expect(Object.keys(r.issues[0]!.fields).sort()).toEqual(['comment', 'status']);
    const withMany = world.issues.find((i) => i.comments.length > 1);
    if (withMany) {
      const c = data(await jira.searchIssues({ ids: [withMany.id], fields: ['comment'] }, APP))
        .issues[0]!.fields.comment;
      expect(c?.comments).toHaveLength(1);
      expect(c?.total).toBeGreaterThan(1);
    }
    jira.forbidIssue(ids[0]!);
    expect(data(await jira.searchIssues({ ids, fields: ['status'] }, APP)).issues).toHaveLength(9);
    jira.allowIssue(ids[0]!);
    expect(data(await jira.searchIssues({ ids, fields: ['status'] }, APP)).issues).toHaveLength(10);
    const tooMany = world.issues.slice(0, 51).map((i) => i.id);
    expect(kind(await jira.searchIssues({ ids: tooMany, fields: ['status'] }, APP))).toBe(
      'PERMANENT_ITEM',
    );
    expect(kind(await jira.searchIssues({ ids: ['abc'], fields: ['status'] }, APP))).toBe(
      'PERMANENT_ITEM',
    );
    expect(jira.violations).toHaveLength(2);
    expect(kind(await jira.resolveKeys(tooMany, APP))).toBe('PERMANENT_ITEM');
  });

  it('fetchChangelogs: keyed by id, Jira-shaped, order variants, limit', async () => {
    const { jira, world } = setup(60);
    const ids = world.issues.slice(0, 20).map((i) => i.id);
    const m = data(await jira.fetchChangelogs(ids, APP));
    expect([...m.keys()]).toEqual(ids);
    const sample = [...m.values()].find((h) => h.length > 1)!;
    expect(sample[0]).toHaveProperty('items');
    const desc = new FakeJira(world, { historyOrder: 'desc' });
    const shuf = new FakeJira(world, { historyOrder: 'shuffled', seed: 3 });
    for (const j of [desc, shuf]) {
      const other = data(await j.fetchChangelogs(ids, APP));
      for (const id of ids) {
        expect(new Set(other.get(id)!.map((h) => h.id))).toEqual(
          new Set(m.get(id)!.map((h) => h.id)),
        );
      }
    }
    const withHistory = ids.find((id) => m.get(id)!.length > 2)!;
    expect(data(await desc.fetchChangelogs([withHistory], APP)).get(withHistory)![0]!.id).toBe(
      m.get(withHistory)!.at(-1)!.id,
    );
    const big = Array.from({ length: 1001 }, (_, i) => String(i));
    expect(kind(await jira.fetchChangelogs(big, APP))).toBe('PERMANENT_ITEM');
    jira.forbidIssue(ids[1]!, { failBatches: true });
    expect(kind(await jira.fetchChangelogs(ids, APP))).toBe('PERMANENT_ITEM');
    expect(kind(await jira.searchIssues({ ids, fields: ['status'] }, APP))).toBe('PERMANENT_ITEM');
    jira.allowIssue(ids[1]!);
    const paged = new FakeJira(world, { bulkChangelogPageSize: 5 });
    const pr = await paged.fetchChangelogs(ids, APP);
    expect(pr.success && pr.data.meta.pointsEst).toBeGreaterThan(ids.length + 1);
  });

  it('fetchComments / getIssue incl. per-issue 403 and not found', async () => {
    const { jira, world } = setup(60);
    const withComments = world.issues.find((i) => i.comments.length > 0)!;
    expect(data(await jira.fetchComments(withComments.id, APP))).toHaveLength(
      withComments.comments.length,
    );
    expect(kind(await jira.fetchComments('999999', APP))).toBe('PERMANENT_ITEM');
    jira.forbidIssue(withComments.key);
    const f = await jira.fetchComments(withComments.id, APP);
    expect(!f.success && f.error).toMatchObject({ kind: 'PERMANENT_ITEM', status: 403 });
    expect(kind(await jira.getIssue(withComments.key, ['summary'], APP))).toBe('PERMANENT_ITEM');
    expect(data(await jira.getIssue('PK-99999', ['summary'], APP))).toBeNull();
    jira.allowIssue(withComments.key);
    expect(data(await jira.getIssue(withComments.key, ['summary'], APP))?.key).toBe(
      withComments.key,
    );
  });
});

describe('catalogue + permissions endpoints', () => {
  it('statuses, fields, project statuses, my permissions', async () => {
    const { jira, world } = setup(5);
    expect(data(await jira.getStatuses(APP)).map((s) => s.statusCategory?.key)).toContain('done');
    expect(data(await jira.getFields(APP)).some((f) => f.name === 'Flagged')).toBe(true);
    expect(data(await jira.getProjectStatuses('PK', APP)).length).toBe(8);
    expect(kind(await jira.getProjectStatuses('NOPE', APP))).toBe('PROJECT_INACCESSIBLE');
    expect(data(await jira.getMyPermissions('PK', USER))).toEqual({ browse: true, admin: true });
    jira.setUser(world.people.bob);
    expect(data(await jira.getMyPermissions('PK', USER))).toEqual({ browse: true, admin: false });
    expect(kind(await jira.getProjectStatuses('PK', USER))).toBe('ok');
    jira.setUser(world.people.erin);
    expect(data(await jira.getMyPermissions('PK', USER))).toEqual({ browse: false, admin: false });
    expect(kind(await jira.getProjectStatuses('PK', USER))).toBe('PROJECT_INACCESSIBLE');
    expect(data(await jira.getMyPermissions('PK', APP))).toEqual({ browse: true, admin: false });
    expect(kind(await jira.getMyPermissions('NOPE', USER))).toBe('PROJECT_INACCESSIBLE');
    jira.setUser(null);
    expect(kind(await jira.getStatuses(USER))).toBe('PROJECT_INACCESSIBLE');
    expect(kind(await jira.getFields(USER))).toBe('PROJECT_INACCESSIBLE');
    expect(kind(await jira.getProjectStatuses('PK', USER))).toBe('PROJECT_INACCESSIBLE');
    jira.inaccessibleProject('PK');
    expect(kind(await jira.getMyPermissions('PK', APP))).toBe('PROJECT_INACCESSIBLE');
    expect(kind(await jira.getProjectStatuses('PK', APP))).toBe('PROJECT_INACCESSIBLE');
    expect(kind(await jira.searchIssueIds({ jql: 'project = PK' }, APP))).toBe(
      'PROJECT_INACCESSIBLE',
    );
    expect(data(await jira.getIssue(world.issues[0]!.key, ['summary'], APP))).toBeNull();
    jira.restoreProject('PK');
    expect(kind(await jira.searchIssueIds({ jql: 'project = PK' }, APP))).toBe('ok');
  });
});

describe('points, quota, counters', () => {
  it('charges 1+N and tracks per method', async () => {
    const { jira } = setup(30, { idPageSize: 10 });
    const r = await jira.searchIssueIds({ jql: 'project = PK' }, APP);
    expect(r.success && r.data.meta).toEqual({ nearLimit: false, pointsEst: 11 });
    await jira.getStatuses(APP);
    expect(jira.pointsUsed).toBe(12);
    expect(jira.pointsByMethod.searchIssueIds).toBe(11);
    expect(jira.calls).toMatchObject({ searchIssueIds: 1, getStatuses: 1 });
    expect(jira.totalCalls).toBe(2);
    expect(jira.callLog.map((c) => c.points)).toEqual([11, 1]);
    jira.resetStats();
    expect(jira.pointsUsed).toBe(0);
    expect(jira.callLog).toEqual([]);
  });

  it('hourly quota => 429 quota with reset at the top of the hour; recovers next hour; nearLimit', async () => {
    const { jira, clock } = setup(30, { idPageSize: 10, pointsQuotaPerHour: 30 });
    const start = clock.now();
    const a = await jira.searchIssueIds({ jql: 'project = PK' }, APP); // 11
    expect(a.success && a.data.meta.nearLimit).toBe(false);
    const b = await jira.searchIssueIds({ jql: 'project = PK' }, APP); // 22 (>=24 near? no)
    const c = await jira.searchIssueIds({ jql: 'project = PK' }, APP); // 33 > quota
    expect(c.success && c.data.meta.nearLimit).toBe(true);
    expect(b.success).toBe(true);
    expect(jira.pointsThisHour).toBe(33);
    const d = await jira.searchIssueIds({ jql: 'project = PK' }, APP);
    const resetAt = Math.floor(start / HOUR) * HOUR + HOUR;
    expect(!d.success && d.error).toMatchObject({
      kind: 'RATE_LIMIT_QUOTA',
      status: 429,
      resetAtMs: resetAt,
    });
    expect(!d.success && d.error.retryAfterSec).toBe(Math.ceil((resetAt - start) / 1000));
    await clock.advanceTo(resetAt);
    expect(jira.pointsThisHour).toBe(0);
    expect(kind(await jira.searchIssueIds({ jql: 'project = PK' }, APP))).toBe('ok');
    jira.setQuota(Infinity);
  });
});

describe('failure injection', () => {
  it('rateLimit: quota and burst shapes, untilMs, calls, methods', async () => {
    const { jira, clock } = setup(10);
    const until = clock.now() + 90_000;
    const h = jira.rateLimit({ reason: 'jira-quota-global-based', untilMs: until });
    const q = await jira.getStatuses(APP);
    expect(!q.success && q.error).toMatchObject({
      kind: 'RATE_LIMIT_QUOTA',
      status: 429,
      retryAfterSec: 90,
      resetAtMs: until,
    });
    await clock.advance(91_000);
    expect(kind(await jira.getStatuses(APP))).toBe('ok');
    expect(h.hits).toBe(1);

    jira.rateLimit({
      reason: 'jira-burst-based',
      retryAfterSec: 3,
      calls: 2,
      methods: ['getFields'],
    });
    const b = await jira.getFields(APP);
    expect(!b.success && b.error).toMatchObject({ kind: 'RATE_LIMIT_BURST', retryAfterSec: 3 });
    expect(!b.success && b.error.resetAtMs).toBeUndefined();
    expect(kind(await jira.getStatuses(APP))).toBe('ok');
    await jira.getFields(APP);
    expect(kind(await jira.getFields(APP))).toBe('ok');
    jira.rateLimit({ reason: 'jira-quota-tenant-based' });
    const t = await jira.getStatuses(APP);
    expect(!t.success && t.error.retryAfterSec).toBe(2);
    jira.clearFailures();
    expect(kind(await jira.getStatuses(APP))).toBe('ok');
  });

  it('burstLimit sliding window', async () => {
    const { jira, clock } = setup(5);
    jira.burstLimit(2, 1000, 1);
    await jira.getStatuses(APP);
    await jira.getStatuses(APP);
    const r = await jira.getStatuses(APP);
    expect(!r.success && r.error).toMatchObject({ kind: 'RATE_LIMIT_BURST', status: 429 });
    await clock.advance(1001);
    expect(kind(await jira.getStatuses(APP))).toBe('ok');
  });

  it('serverErrors / timeouts are seeded and probabilistic', async () => {
    const run = async (seed: number): Promise<string[]> => {
      const { jira } = setup(5);
      jira.serverErrors(0.5, seed);
      const out: string[] = [];
      for (let i = 0; i < 30; i += 1) {
        const r = await jira.getStatuses(APP);
        out.push(r.success ? 'ok' : String(r.error.status));
      }
      return out;
    };
    const a = await run(2);
    expect(a).toEqual(await run(2));
    expect(a).toContain('ok');
    expect(a.some((x) => x !== 'ok')).toBe(true);
    const { jira } = setup(5);
    jira.serverErrors(1, 1, { status: 503, methods: ['getFields'] });
    expect(kind(await jira.getStatuses(APP))).toBe('ok');
    const f = await jira.getFields(APP);
    expect(!f.success && f.error).toMatchObject({ kind: 'TRANSIENT', status: 503 });
    jira.clearFailures();
    jira.timeouts(1, 4);
    const t = await jira.getStatuses(APP);
    expect(!t.success && t.error.kind).toBe('TRANSIENT');
    expect(!t.success && t.error.status).toBeUndefined();
  });

  it('failNext / failWhen / contractDrift', async () => {
    const { jira } = setup(5);
    const h = jira.failNext(
      'getStatuses',
      { kind: 'TRANSIENT', status: 502, message: 'bad gateway' },
      2,
    );
    expect(kind(await jira.getFields(APP))).toBe('ok');
    expect(kind(await jira.getStatuses(APP))).toBe('TRANSIENT');
    expect(kind(await jira.getStatuses(APP))).toBe('TRANSIENT');
    expect(kind(await jira.getStatuses(APP))).toBe('ok');
    expect(h.hits).toBe(2);
    const w = jira.failWhen((c) => c.as === 'user', { kind: 'PROJECT_INACCESSIBLE', message: 'x' });
    expect(kind(await jira.getStatuses(USER))).toBe('PROJECT_INACCESSIBLE');
    expect(kind(await jira.getStatuses(APP))).toBe('ok');
    w.cancel();
    const d = jira.contractDrift('getFields');
    const r = await jira.getFields(APP);
    expect(!r.success && r.error.kind).toBe('CONTRACT');
    d.cancel();
    jira.contractDrift('*');
    expect(kind(await jira.getStatuses(APP))).toBe('CONTRACT');
  });

  it('latency on the fake clock; exceeding timeoutMs => TRANSIENT after timeoutMs', async () => {
    const { jira, clock } = setup(5);
    jira.latency(500);
    const p = jira.getStatuses({ as: 'app', timeoutMs: 1000 });
    await clock.advance(500);
    expect(kind(await p)).toBe('ok');
    const slow = jira.getStatuses({ as: 'app', timeoutMs: 200 });
    const before = clock.now();
    await clock.advance(200);
    const r = await slow;
    expect(!r.success && r.error.kind).toBe('TRANSIENT');
    expect(clock.now()).toBe(before + 200);
    jira.latency((m) => (m === 'getFields' ? 1 : 0));
    jira.clearFailures();
    expect(kind(await jira.getStatuses(APP))).toBe('ok');
  });

  it('beforeCall hooks can mutate the world mid-sync; throwing hooks become CONTRACT failures', async () => {
    const { jira, world } = setup(5);
    let n = 0;
    const off = jira.beforeCall((ctx) => {
      n += 1;
      if (ctx.method === 'searchIssueIds') world.createIssue({ at: world.now - 1 });
    });
    const before = world.issues.length;
    await jira.searchIssueIds({ jql: 'project = PK' }, APP);
    expect(world.issues.length).toBe(before + 1);
    off();
    await jira.getStatuses(APP);
    expect(n).toBe(1);
    jira.beforeCall(() => {
      throw new Error('hook bug');
    });
    const r = await jira.getStatuses(APP);
    expect(!r.success && r.error.kind).toBe('CONTRACT');
    expect(jira.violations.at(-1)).toMatch(/hook bug/);
  });

  it('forced nearLimit flag shows in meta', async () => {
    const { jira } = setup(5);
    jira.nearLimit = true;
    const r = await jira.getStatuses(APP);
    expect(r.success && r.data.meta.nearLimit).toBe(true);
  });
});
