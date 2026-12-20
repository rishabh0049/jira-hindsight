import { describe, expect, it, vi } from 'vitest';
import {
  CHANGELOG_ID_CHUNK,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  SEARCH_ID_CHUNK,
  buildIdInJql,
  chunk,
  compareIssueIds,
  createJiraClient,
  hasControlChars,
  normaliseIssueIds,
} from '@/adapters/forge/jiraClient';
import { POINT_COSTS } from '@/adapters/forge/jiraPoints';
import type { JiraPort } from '@/app/ports';
import {
  OPTS_APP,
  OPTS_USER,
  createFakeJira,
  loadFixture,
  manualTimeout,
} from './support/fakeJiraSdk';
import type { FakeHandler } from './support/fakeJiraSdk';

function make(
  handler: FakeHandler,
  extra: Parameters<typeof createJiraClient>[0] extends infer D
    ? Partial<Omit<D & object, 'sdk'>>
    : never = {},
) {
  const fake = createFakeJira(handler);
  const warn = vi.fn();
  const jira: JiraPort = createJiraClient({
    sdk: fake.sdk,
    logger: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
    now: () => Date.parse('2026-12-17T12:00:00Z'),
    ...extra,
  });
  return { ...fake, jira, warn };
}

const failureOf = <T>(r: { success: boolean; error?: T; data?: unknown }): T => {
  expect(r.success).toBe(false);
  return r.error as T;
};

describe('pure helpers', () => {
  it('compareIssueIds orders numeric strings without BigInt', () => {
    expect(['100', '9', '1000', '10', '2'].sort(compareIssueIds)).toEqual([
      '2',
      '9',
      '10',
      '100',
      '1000',
    ]);
    expect(compareIssueIds('5', '5')).toBe(0);
    expect(compareIssueIds('12345678901234567890', '12345678901234567891')).toBeLessThan(0);
  });

  it('normaliseIssueIds validates, de-duplicates and sorts', () => {
    expect(normaliseIssueIds('op', ['10', '2', '10'])).toEqual({
      success: true,
      data: ['2', '10'],
    });
    expect(normaliseIssueIds('op', [])).toEqual({ success: true, data: [] });
  });

  it.each([
    '',
    '1a',
    ' 1',
    '1 ',
    '-1',
    '1.5',
    '1e3',
    '0x10',
    '1,2',
    '1) OR (project = X',
    '1)--',
    '١٢٣',
    '1'.repeat(20),
    'DEMO-1',
  ])('normaliseIssueIds rejects %j', (bad) => {
    expect(normaliseIssueIds('op', ['1', bad]).success).toBe(false);
  });

  it('buildIdInJql only ever interpolates validated digits', () => {
    expect(buildIdInJql(['1', '22', '333'])).toBe('id in (1,22,333)');
  });

  it('chunk splits evenly with a remainder', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
  });

  it('hasControlChars tolerates tab/CR/LF unless strict', () => {
    expect(hasControlChars('a\tb\nc\r')).toBe(false);
    expect(hasControlChars('a\u0000b')).toBe(true);
    expect(hasControlChars('a\nb', true)).toBe(true);
  });
});

describe('searchIssueIds (discovery)', () => {
  const page1 = loadFixture('search-jql-ids.page1.json');
  const page2 = loadFixture('search-jql-ids.page2.json');

  it('POSTs /search/jql asking for ids only and returns ids + the opaque cursor', async () => {
    const { jira, calls } = make(() => ({
      json: page1,
      headers: { 'X-RateLimit-NearLimit': 'true' },
    }));
    const r = await jira.searchIssueIds(
      { jql: 'project = "DEMO" ORDER BY id ASC', maxResults: 3 },
      OPTS_APP,
    );
    expect(r).toMatchObject({
      success: true,
      data: {
        data: {
          ids: ['10001', '10002', '10003'],
          nextPageToken: 'CiNzeW50aGV0aWMtcGFnZS10b2tlbi0x',
        },
        meta: { nearLimit: true, pointsEst: 1 + 3 },
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      as: 'app',
      method: 'POST',
      url: '/rest/api/3/search/jql',
      body: { jql: 'project = "DEMO" ORDER BY id ASC', fields: ['id'], maxResults: 3 },
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    });
    expect(calls[0]?.body).not.toHaveProperty('nextPageToken');
  });

  it('follows the cursor and ends when isLast is true (even if a token were present)', async () => {
    const { jira, calls } = make((c) => ({
      json: (c.body as { nextPageToken?: string }).nextPageToken ? page2 : page1,
    }));
    const a = await jira.searchIssueIds({ jql: 'project = DEMO' }, OPTS_APP);
    const token = a.success ? a.data.data.nextPageToken : undefined;
    expect(token).toBeDefined();
    const b = await jira.searchIssueIds(
      { jql: 'project = DEMO', ...(token !== undefined ? { pageToken: token } : {}) },
      OPTS_APP,
    );
    expect(b).toMatchObject({ success: true, data: { data: { ids: ['10004', '10005'] } } });
    expect(b.success && 'nextPageToken' in b.data.data).toBe(false);
    expect(calls[1]?.body).toMatchObject({ nextPageToken: token });
    const withTokenButLast = make(() => ({
      json: { issues: [{ id: '1' }], nextPageToken: 'x', isLast: true },
    }));
    const c = await withTokenButLast.jira.searchIssueIds({ jql: 'project = DEMO' }, OPTS_APP);
    expect(c.success && c.data.data.nextPageToken).toBeUndefined();
  });

  it.each([
    [undefined, 1000],
    [0, 1],
    [-4, 1],
    [7.9, 7],
    [100_000, 5000],
    [Number.NaN, 1000],
  ])('maxResults %s is clamped to %s', async (requested, sent) => {
    const { jira, calls } = make(() => ({ json: { issues: [] } }));
    await jira.searchIssueIds(
      { jql: 'project = DEMO', ...(requested !== undefined ? { maxResults: requested } : {}) },
      OPTS_APP,
    );
    expect((calls[0]?.body as { maxResults: number }).maxResults).toBe(sent);
  });

  it('de-duplicates ids, tolerates numeric ids and empty pages', async () => {
    const { jira } = make(() => ({ json: { issues: [{ id: 5 }, { id: '5' }, { id: '6' }] } }));
    const r = await jira.searchIssueIds({ jql: 'project = DEMO' }, OPTS_APP);
    expect(r.success && r.data.data.ids).toEqual(['5', '6']);
  });

  it.each(['', '   ', 'a'.repeat(8001), 'project = X\u0000', 'x\u0007'])(
    'rejects invalid JQL %j without a request',
    async (jql) => {
      const { jira, calls } = make(() => ({ json: { issues: [] } }));
      expect(failureOf(await jira.searchIssueIds({ jql }, OPTS_APP)).kind).toBe('PERMANENT_ITEM');
      expect(calls).toHaveLength(0);
    },
  );

  it('rejects an invalid page cursor', async () => {
    const { jira, calls } = make(() => ({ json: { issues: [] } }));
    for (const pageToken of ['', 'x'.repeat(4097), 'a\nb']) {
      expect(
        failureOf(await jira.searchIssueIds({ jql: 'project = DEMO', pageToken }, OPTS_APP)).kind,
      ).toBe('PERMANENT_ITEM');
    }
    expect(calls).toHaveLength(0);
  });

  it('FT-11: 403/404/400 on discovery is PROJECT_INACCESSIBLE', async () => {
    for (const status of [400, 401, 403, 404]) {
      const { jira } = make(() => ({ status }));
      expect(
        failureOf(await jira.searchIssueIds({ jql: 'project = DEMO' }, OPTS_APP)),
      ).toMatchObject({ kind: 'PROJECT_INACCESSIBLE', status });
    }
  });
});

describe('searchIssues', () => {
  const issuesFx = loadFixture('search-jql-issues.json');

  it('requests `id in (…)` with the validated field list and maps the payload to RawIssue[] sorted by id', async () => {
    const { jira, calls } = make(() => ({ json: issuesFx }));
    const r = await jira.searchIssues(
      {
        ids: ['10003', '10001', '10002', '10001'],
        fields: ['issuetype', 'status', 'comment', 'customfield_10016'],
      },
      OPTS_APP,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({
      jql: 'id in (10001,10002,10003)',
      fields: ['issuetype', 'status', 'comment', 'customfield_10016'],
      maxResults: SEARCH_ID_CHUNK,
    });
    expect(r.success).toBe(true);
    if (!r.success) return;
    const issues = r.data.data.issues;
    expect(issues.map((i) => i.key)).toEqual(['DEMO-1', 'DEMO-2', 'DEMO-3']);
    expect(issues[0]?.fields.status?.name).toBe('In Progress');
    expect(issues[0]?.fields.customfield_10016).toBe(3);
    expect(issues[0]?.fields.comment?.comments?.[0]?.created).toBe('2026-11-03T10:00:00.000+0000');
    expect(issues[2]?.fields).toEqual({}); // `fields: {}` stays empty
    expect(r.data.meta.pointsEst).toBe(POINT_COSTS.search.base + POINT_COSTS.search.perObject * 3);
  });

  it('an issue bean without `fields` becomes `fields: {}`', async () => {
    const { jira } = make(() => ({ json: { issues: [{ id: '7', key: 'DEMO-7' }] } }));
    const r = await jira.searchIssues({ ids: ['7'], fields: [] }, OPTS_APP);
    expect(r.success && r.data.data.issues).toEqual([{ id: '7', key: 'DEMO-7', fields: {} }]);
  });

  it('defaults an empty field list to ["id"] and de-duplicates fields', async () => {
    const { jira, calls } = make(() => ({ json: { issues: [] } }));
    await jira.searchIssues({ ids: ['1'], fields: [] }, OPTS_APP);
    await jira.searchIssues({ ids: ['1'], fields: ['status', 'status'] }, OPTS_APP);
    expect((calls[0]?.body as { fields: string[] }).fields).toEqual(['id']);
    expect((calls[1]?.body as { fields: string[] }).fields).toEqual(['status']);
  });

  it('chunks more than 50 ids into sequential requests of <= 50 ids and merges the results', async () => {
    const ids = Array.from({ length: 120 }, (_, i) => String(20_000 + i));
    const { jira, calls } = make((c) => {
      const jql = (c.body as { jql: string }).jql;
      const inIds = /\(([\d,]+)\)/.exec(jql)?.[1]?.split(',') ?? [];
      return { json: { issues: inIds.map((id) => ({ id, key: `DEMO-${id}`, fields: {} })) } };
    });
    const r = await jira.searchIssues({ ids, fields: ['status'] }, OPTS_APP);
    expect(
      calls.map(
        (c) => /\(([\d,]+)\)/.exec((c.body as { jql: string }).jql)?.[1]?.split(',').length,
      ),
    ).toEqual([50, 50, 20]);
    expect(r.success && r.data.data.issues.length).toBe(120);
    expect(r.success && r.data.meta.pointsEst).toBe(
      3 * POINT_COSTS.search.base + 120 * POINT_COSTS.search.perObject,
    );
  });

  it('SEC: JQL-injection attempts in ids are rejected before ANY request (adapter never builds JQL from unvalidated text)', async () => {
    const attacks = [
      '1) OR (project = X',
      '1 OR 1=1',
      '1); DROP',
      '10001) ORDER BY created --',
      '1,2',
      'project = SECRET',
      '"1"',
      '1\n2',
      '1%29',
    ];
    for (const attack of attacks) {
      const { jira, calls } = make(() => ({ json: { issues: [] } }));
      const f = failureOf(
        await jira.searchIssues({ ids: ['10001', attack], fields: ['status'] }, OPTS_APP),
      );
      expect(f.kind).toBe('PERMANENT_ITEM');
      expect(calls).toHaveLength(0);
    }
  });

  it('SEC: field names are validated too (no comma/space/operator smuggling)', async () => {
    for (const bad of [
      'status,description',
      'a b',
      'status)',
      '',
      '1abc',
      'x'.repeat(65),
      '-comment',
      '*all',
    ]) {
      const { jira, calls } = make(() => ({ json: { issues: [] } }));
      expect((await jira.searchIssues({ ids: ['1'], fields: [bad] }, OPTS_APP)).success).toBe(
        false,
      );
      expect(calls).toHaveLength(0);
    }
    const { jira } = make(() => ({ json: { issues: [] } }));
    expect(
      (
        await jira.searchIssues(
          { ids: ['1'], fields: Array.from({ length: 51 }, (_, i) => `f${i}`) },
          OPTS_APP,
        )
      ).success,
    ).toBe(false);
  });

  it('empty id list returns an empty result without a request', async () => {
    const { jira, calls } = make(() => ({ json: { issues: [] } }));
    expect(await jira.searchIssues({ ids: [], fields: ['status'] }, OPTS_APP)).toMatchObject({
      success: true,
      data: { data: { issues: [] }, meta: { pointsEst: 0 } },
    });
    expect(calls).toHaveLength(0);
  });

  it('follows nextPageToken inside a chunk when Jira returns fewer rows than asked (no silently dropped issues)', async () => {
    const { jira, calls } = make((c) => {
      const t = (c.body as { nextPageToken?: string }).nextPageToken;
      return t === undefined
        ? { json: { issues: [{ id: '1', key: 'D-1' }], nextPageToken: 'p2', isLast: false } }
        : { json: { issues: [{ id: '2', key: 'D-2' }], isLast: true } };
    });
    const r = await jira.searchIssues({ ids: ['1', '2'], fields: ['status'] }, OPTS_APP);
    expect(calls).toHaveLength(2);
    expect(r.success && r.data.data.issues.map((i) => i.id)).toEqual(['1', '2']);
  });

  it('a repeated pagination cursor is a CONTRACT failure, not an infinite loop', async () => {
    const { jira, calls } = make(() => ({
      json: { issues: [{ id: '1', key: 'D-1' }], nextPageToken: 'same' },
    }));
    expect(
      failureOf(await jira.searchIssues({ ids: ['1'], fields: ['status'] }, OPTS_APP)).kind,
    ).toBe('CONTRACT');
    expect(calls).toHaveLength(2);
  });

  it('hard page cap: endless distinct cursors stop at maxPages with CONTRACT', async () => {
    let n = 0;
    const { jira, calls } = make(() => ({ json: { issues: [], nextPageToken: `c${(n += 1)}` } }), {
      limits: { maxPages: 7 },
    });
    const f = failureOf(await jira.searchIssues({ ids: ['1'], fields: ['status'] }, OPTS_APP));
    expect(f).toMatchObject({ kind: 'CONTRACT' });
    expect(f.message).toContain('pagination cap (7 pages)');
    expect(calls).toHaveLength(7);
  });

  it('a failure on a later chunk fails the whole call (never a silently partial result)', async () => {
    const ids = Array.from({ length: 60 }, (_, i) => String(100 + i));
    const { jira } = make((_c, i) => (i === 1 ? { status: 503 } : { json: { issues: [] } }));
    expect(failureOf(await jira.searchIssues({ ids, fields: ['status'] }, OPTS_APP)).kind).toBe(
      'TRANSIENT',
    );
  });
});

describe('fetchChangelogs', () => {
  const p1 = loadFixture('changelog-bulkfetch.page1.json');
  const p2 = loadFixture('changelog-bulkfetch.page2.json');
  const paged: FakeHandler = (c) => ({
    json: (c.body as { nextPageToken?: string }).nextPageToken ? p2 : p1,
  });

  it('follows nextPageToken, merges per issue and de-duplicates histories repeated across pages', async () => {
    const { jira, calls } = make(paged);
    const r = await jira.fetchChangelogs(['10003', '10001', '10002'], OPTS_APP);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: '/rest/api/3/changelog/bulkfetch',
      body: { issueIdsOrKeys: ['10001', '10002', '10003'] },
    });
    expect(calls[1]?.body).toMatchObject({
      nextPageToken: 'CiNzeW50aGV0aWMtY2hhbmdlbG9nLXBhZ2UtMg',
    });
    expect(r.success).toBe(true);
    if (!r.success) return;
    const m = r.data.data;
    expect(m.get('10001')?.map((h) => h.id)).toEqual(['40001', '40002']);
    expect(m.get('10002')?.map((h) => h.id)).toEqual(['40010', '40011']); // 40010 appeared on both pages
    expect(m.get('10003')).toEqual([]);
    expect(r.data.meta.pointsEst).toBe(
      2 * POINT_COSTS.changelogBulk.base + 4 * POINT_COSTS.changelogBulk.perObject,
    );
  });

  it('normalises changelog bulkfetch epoch created values to timestamp strings', async () => {
    const { jira } = make(() => ({
      json: {
        issueChangeLogs: [
          {
            issueId: '1',
            changeHistories: [{ id: 'h', created: 1_492_070_429_000, items: [] }],
          },
        ],
      },
    }));
    const r = await jira.fetchChangelogs(['1'], OPTS_APP);
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.data.get('1')?.[0]?.created).toBe('2017-04-13T08:00:29.000Z');
  });

  it('keeps `toString` as an own property of change items, even when Jira omits it (core/raw.ts gotcha)', async () => {
    const { jira } = make(() => ({
      json: {
        issueChangeLogs: [
          {
            issueId: '1',
            changeHistories: [
              {
                id: 'h',
                created: '2026-01-01T00:00:00.000+0000',
                items: [{ field: 'status', toString: 'Done' }, { field: 'x' }],
              },
            ],
          },
        ],
      },
    }));
    const r = await jira.fetchChangelogs(['1'], OPTS_APP);
    const items = r.success ? (r.data.data.get('1')?.[0]?.items ?? []) : [];
    expect(Object.getOwnPropertyDescriptor(items[0], 'toString')?.value).toBe('Done');
    expect(Object.getOwnPropertyDescriptor(items[1], 'toString')?.value).toBeNull();
  });

  it('exposes author.accountType (agent detection) and tolerates a missing author', async () => {
    const { jira } = make(paged);
    const r = await jira.fetchChangelogs(['10001', '10002'], OPTS_APP);
    const m = r.success ? r.data.data : new Map();
    expect(m.get('10002')?.[1]?.author?.accountType).toBe('app');
    expect(m.get('10002')?.[0]?.author).toBeUndefined();
  });

  it('chunks > 1000 ids into separate bulkfetch requests', async () => {
    const ids = Array.from({ length: 2500 }, (_, i) => String(1 + i));
    const { jira, calls } = make(() => ({ json: { issueChangeLogs: [] } }));
    await jira.fetchChangelogs(ids, OPTS_APP);
    expect(
      calls.map((c) => (c.body as { issueIdsOrKeys: string[] }).issueIdsOrKeys.length),
    ).toEqual([CHANGELOG_ID_CHUNK, CHANGELOG_ID_CHUNK, 500]);
  });

  it('rejects invalid ids (keys are not accepted either) with no request; empty input is a no-op', async () => {
    const { jira, calls } = make(paged);
    expect((await jira.fetchChangelogs(['DEMO-1'], OPTS_APP)).success).toBe(false);
    expect((await jira.fetchChangelogs(['1', '2) OR (project = X'], OPTS_APP)).success).toBe(false);
    expect(await jira.fetchChangelogs([], OPTS_APP)).toMatchObject({
      success: true,
      data: { data: new Map() },
    });
    expect(calls).toHaveLength(0);
  });

  it('hard page cap and repeated-cursor detection', async () => {
    let n = 0;
    const endless = make(() => ({ json: { issueChangeLogs: [], nextPageToken: `t${(n += 1)}` } }), {
      limits: { maxPages: 5 },
    });
    const f = failureOf(await endless.jira.fetchChangelogs(['1'], OPTS_APP));
    expect(f).toMatchObject({ kind: 'CONTRACT' });
    expect(endless.calls).toHaveLength(5);
    const loop = make(() => ({ json: { issueChangeLogs: [], nextPageToken: 'same' } }));
    expect(failureOf(await loop.jira.fetchChangelogs(['1'], OPTS_APP)).message).toContain(
      'cursor repeated',
    );
    expect(loop.calls).toHaveLength(2);
  });

  it('FT-08/FT-10: 429 burst, 429 quota, 403 and 5xx are classified with their headers', async () => {
    const mk = (reply: Parameters<typeof make>[0]) =>
      make(reply).jira.fetchChangelogs(['1'], OPTS_APP);
    expect(
      failureOf(
        await mk(() => ({
          status: 429,
          headers: { 'RateLimit-Reason': 'jira-burst-based', 'Retry-After': '4' },
        })),
      ),
    ).toMatchObject({ kind: 'RATE_LIMIT_BURST', retryAfterSec: 4, status: 429 });
    expect(
      failureOf(
        await mk(() => ({
          status: 429,
          headers: {
            'RateLimit-Reason': 'jira-quota-tenant-based',
            'Retry-After': '1800',
            'X-RateLimit-Reset': '2026-12-17T12:30:00Z',
          },
        })),
      ),
    ).toMatchObject({
      kind: 'RATE_LIMIT_QUOTA',
      retryAfterSec: 1800,
      resetAtMs: Date.parse('2026-12-17T12:30:00Z'),
    });
    expect(failureOf(await mk(() => ({ status: 403 })))).toMatchObject({
      kind: 'PROJECT_INACCESSIBLE',
    });
    expect(failureOf(await mk(() => ({ status: 500 })))).toMatchObject({ kind: 'TRANSIENT' });
  });
});

describe('fetchComments', () => {
  const fx = loadFixture<{ comments: unknown[]; total: number }>('issue-comments.json');

  it('GETs the paged comment endpoint (orderBy=created) and returns RawComment[] incl. ADF and string bodies', async () => {
    const { jira, calls } = make(() => ({ json: fx }));
    const r = await jira.fetchComments('10001', OPTS_APP);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'GET',
      url: '/rest/api/3/issue/10001/comment?orderBy=created&maxResults=100&startAt=0',
    });
    expect(r.success && r.data.data.map((c) => c.id)).toEqual(['20001', '20002']);
    expect(r.success && typeof r.data.data[1]?.body).toBe('string');
    expect(r.success && r.data.meta.pointsEst).toBe(
      POINT_COSTS.comments.base + 2 * POINT_COSTS.comments.perObject,
    );
  });

  it('accepts the OpenAPI PageBeanComment `values` array as well as the REST example `comments` array', async () => {
    const { jira } = make(() => ({
      json: {
        startAt: 0,
        maxResults: 100,
        total: 1,
        values: [{ id: '9', created: '2026-01-01T00:00:00.000+0000', body: 'ok?' }],
      },
    }));
    const r = await jira.fetchComments('1', OPTS_APP);
    expect(r.success && r.data.data.map((c) => c.id)).toEqual(['9']);
  });

  it('pages with startAt until total is reached', async () => {
    const mkComment = (i: number) => ({ id: String(i), created: '2026-01-01T00:00:00.000+0000' });
    const { jira, calls } = make((c) => {
      const startAt = Number(/startAt=(\d+)/.exec(c.url)?.[1]);
      return {
        json: {
          startAt,
          maxResults: 100,
          total: 230,
          comments: Array.from({ length: Math.min(100, 230 - startAt) }, (_, i) =>
            mkComment(startAt + i),
          ),
        },
      };
    });
    const r = await jira.fetchComments('1', OPTS_APP);
    expect(calls.map((c) => /startAt=(\d+)/.exec(c.url)?.[1])).toEqual(['0', '100', '200']);
    expect(r.success && r.data.data).toHaveLength(230);
  });

  it('stops on an empty page even if total lies, and falls back to page size when total is absent', async () => {
    const lying = make((_c, i) => ({
      json: { total: 999, comments: i === 0 ? [{ id: '1', created: 'x' }] : [] },
    }));
    expect((await lying.jira.fetchComments('1', OPTS_APP)).success).toBe(true);
    expect(lying.calls).toHaveLength(2);
    const noTotal = make(() => ({ json: { comments: [{ id: '1', created: 'x' }] } }));
    expect((await noTotal.jira.fetchComments('1', OPTS_APP)).success).toBe(true);
    expect(noTotal.calls).toHaveLength(1);
  });

  it('hard page cap', async () => {
    const { jira, calls } = make(
      () => ({ json: { total: 1e9, comments: [{ id: '1', created: 'x' }] } }),
      { limits: { maxCommentPages: 4 } },
    );
    expect(failureOf(await jira.fetchComments('1', OPTS_APP)).kind).toBe('CONTRACT');
    expect(calls).toHaveLength(4);
  });

  it('invalid ids are rejected; 404/403 on one issue is PERMANENT_ITEM (skip the item)', async () => {
    const bad = make(() => ({ json: fx }));
    for (const id of ['DEMO-1', '1/../../2', '1?x=1', ''])
      expect((await bad.jira.fetchComments(id, OPTS_APP)).success).toBe(false);
    expect(bad.calls).toHaveLength(0);
    for (const status of [400, 403, 404]) {
      expect(
        failureOf(await make(() => ({ status })).jira.fetchComments('1', OPTS_APP)),
      ).toMatchObject({ kind: 'PERMANENT_ITEM', status });
    }
  });
});

describe('metadata calls', () => {
  it('getStatuses maps /status', async () => {
    const { jira, calls } = make(() => ({ json: loadFixture('status.json') }));
    const r = await jira.getStatuses(OPTS_APP);
    expect(calls[0]).toMatchObject({ method: 'GET', url: '/rest/api/3/status', as: 'app' });
    expect(r.success && r.data.data.map((s) => [s.id, s.name, s.statusCategory?.key])).toEqual([
      ['10000', 'To Do', 'new'],
      ['10001', 'In Progress', 'indeterminate'],
      ['10002', 'Done', 'done'],
      ['10003', 'Legacy status without category', undefined],
    ]);
  });

  it('getFields maps /field', async () => {
    const { jira, calls } = make(() => ({ json: loadFixture('field.json') }));
    const r = await jira.getFields(OPTS_APP);
    expect(calls[0]?.url).toBe('/rest/api/3/field');
    expect(r.success && r.data.data.map((f) => f.id)).toEqual([
      'summary',
      'customfield_10016',
      'customfield_10021',
      'labels',
    ]);
    expect(r.success && r.data.data[1]?.schema?.custom).toContain('float');
  });

  it('getProjectStatuses flattens per-issue-type lists, de-duplicates by id and orders deterministically', async () => {
    const { jira, calls } = make(() => ({ json: loadFixture('project-statuses.json') }));
    const r = await jira.getProjectStatuses('DEMO', OPTS_USER);
    expect(calls[0]).toMatchObject({ as: 'user', url: '/rest/api/3/project/DEMO/statuses' });
    expect(r.success && r.data.data.map((s) => s.id)).toEqual(['10000', '10001', '10002', '10004']);
  });

  it.each([
    'demo',
    'D',
    'DEMO/../admin',
    'DEMO?x=1',
    'DEMO#',
    'DE MO',
    'A'.repeat(11),
    '1ABC',
    '',
    'DEMO\n',
  ])('project key %j is rejected without a request', async (key) => {
    const { jira, calls } = make(() => ({ json: [] }));
    expect((await jira.getProjectStatuses(key, OPTS_USER)).success).toBe(false);
    expect((await jira.getMyPermissions(key, OPTS_USER)).success).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('getMyPermissions maps havePermission for BROWSE and ADMINISTER and queries both (asUser)', async () => {
    const { jira, calls } = make(() => ({ json: loadFixture('mypermissions.json') }));
    const r = await jira.getMyPermissions('DEMO', OPTS_USER);
    expect(calls[0]).toMatchObject({
      as: 'user',
      url: '/rest/api/3/mypermissions?projectKey=DEMO&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS',
    });
    expect(r.success && r.data.data).toEqual({ browse: true, admin: false });
    const admin = await make(() => ({
      json: loadFixture('mypermissions.admin.json'),
    })).jira.getMyPermissions('DEMO', OPTS_USER);
    expect(admin.success && admin.data.data).toEqual({ browse: true, admin: true });
  });

  it('SEC: a missing / null / non-true permission is denied (fail closed)', async () => {
    for (const json of [
      { permissions: {} },
      { permissions: { BROWSE_PROJECTS: { havePermission: null } } },
      { permissions: { BROWSE_PROJECTS: {} } },
    ]) {
      const r = await make(() => ({ json })).jira.getMyPermissions('DEMO', OPTS_USER);
      expect(r.success && r.data.data).toEqual({ browse: false, admin: false });
    }
  });

  it('project-level 403/404 are PROJECT_INACCESSIBLE', async () => {
    for (const status of [401, 403, 404]) {
      expect(
        failureOf(await make(() => ({ status })).jira.getMyPermissions('DEMO', OPTS_USER)).kind,
      ).toBe('PROJECT_INACCESSIBLE');
      expect(failureOf(await make(() => ({ status })).jira.getStatuses(OPTS_APP)).kind).toBe(
        'PROJECT_INACCESSIBLE',
      );
    }
  });
});

describe('getIssue', () => {
  it('GETs /issue/{key}?fields=… asUser and returns a RawIssue', async () => {
    const { jira, calls } = make(() => ({ json: loadFixture('issue.json') }));
    const r = await jira.getIssue('DEMO-1', ['status', 'labels', 'components'], OPTS_USER);
    expect(calls[0]).toMatchObject({
      as: 'user',
      url: '/rest/api/3/issue/DEMO-1?fields=status%2Clabels%2Ccomponents',
    });
    expect(r.success && r.data.data).toMatchObject({
      id: '10001',
      key: 'DEMO-1',
      fields: { labels: ['backend'] },
    });
  });

  it('404 and 403 mean "not found or not visible": ok(null), not an error', async () => {
    for (const status of [404, 403]) {
      const r = await make(() => ({ status })).jira.getIssue('DEMO-1', ['status'], OPTS_USER);
      expect(r).toMatchObject({ success: true, data: { data: null } });
    }
  });

  it('400 is PERMANENT_ITEM, 401 PROJECT_INACCESSIBLE, 5xx TRANSIENT, 429 rate-limit', async () => {
    expect(
      failureOf(await make(() => ({ status: 400 })).jira.getIssue('DEMO-1', ['status'], OPTS_USER))
        .kind,
    ).toBe('PERMANENT_ITEM');
    expect(
      failureOf(await make(() => ({ status: 401 })).jira.getIssue('DEMO-1', ['status'], OPTS_USER))
        .kind,
    ).toBe('PROJECT_INACCESSIBLE');
    expect(
      failureOf(await make(() => ({ status: 502 })).jira.getIssue('DEMO-1', ['status'], OPTS_USER))
        .kind,
    ).toBe('TRANSIENT');
    expect(
      failureOf(
        await make(() => ({
          status: 429,
          headers: { 'RateLimit-Reason': 'jira-burst-based' },
        })).jira.getIssue('DEMO-1', ['status'], OPTS_USER),
      ).kind,
    ).toBe('RATE_LIMIT_BURST');
  });

  it.each([
    'demo-1',
    'DEMO-',
    'DEMO-1/comment',
    'DEMO-1?expand=changelog',
    '../DEMO-1',
    'DEMO-1 ',
    '10001',
    'DEMO-1#x',
  ])('SEC: issue key %j is rejected with no request', async (key) => {
    const { jira, calls } = make(() => ({ json: loadFixture('issue.json') }));
    expect((await jira.getIssue(key, ['status'], OPTS_USER)).success).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('rejects invalid field names', async () => {
    const { jira, calls } = make(() => ({ json: loadFixture('issue.json') }));
    expect((await jira.getIssue('DEMO-1', ['status&expand=changelog'], OPTS_USER)).success).toBe(
      false,
    );
    expect(calls).toHaveLength(0);
  });
});

describe('resolveKeys (permission filtered, asUser)', () => {
  it('maps id -> key, only for rows Jira returned (forbidden ids are simply absent)', async () => {
    const { jira, calls } = make(() => ({
      json: {
        issues: [
          { id: '10002', key: 'DEMO-2' },
          { id: '10001', key: 'DEMO-1' },
        ],
      },
    }));
    const r = await jira.resolveKeys(['10001', '10002', '10003'], OPTS_USER);
    expect(calls[0]).toMatchObject({
      as: 'user',
      // `fields` defaults to ids only (search/jql OpenAPI), so `key` must be requested explicitly.
      body: { jql: 'id in (10001,10002,10003)', fields: ['id', 'key'] },
    });
    expect(r.success && r.data.data).toEqual([
      { id: '10001', key: 'DEMO-1' },
      { id: '10002', key: 'DEMO-2' },
    ]);
  });

  it('chunks by 50, validates ids, no-ops on empty', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => String(500 + i));
    const { jira, calls } = make(() => ({ json: { issues: [] } }));
    await jira.resolveKeys(ids, OPTS_USER);
    expect(calls).toHaveLength(3);
    expect((await jira.resolveKeys(['1) OR (project = X'], OPTS_USER)).success).toBe(false);
    expect((await jira.resolveKeys([], OPTS_USER)).success).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it('SPIKE S2: a bean without `key` is a CONTRACT failure (so the spike notices)', async () => {
    const { jira } = make(() => ({ json: { issues: [{ id: '1' }] } }));
    expect(failureOf(await jira.resolveKeys(['1'], OPTS_USER)).kind).toBe('CONTRACT');
  });
});

describe('principal selection (asApp vs asUser)', () => {
  it('uses the principal requested in the call options', async () => {
    const { jira, calls } = make(() => ({ json: { issues: [] } }));
    await jira.searchIssues({ ids: ['1'], fields: ['status'] }, OPTS_APP);
    await jira.searchIssues({ ids: ['1'], fields: ['status'] }, OPTS_USER);
    expect(calls.map((c) => c.as)).toEqual(['app', 'user']);
  });
});

describe('timeouts, aborts and transport failures', () => {
  it('passes an AbortSignal and the normalised timeout to every request', async () => {
    const t = manualTimeout();
    const { jira, calls } = make(() => ({ json: { issues: [] } }), {
      timeoutSignal: t.signalFactory,
    });
    await jira.searchIssueIds({ jql: 'project = DEMO' }, { as: 'app', timeoutMs: 10_000 });
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(t.lastMs()).toBe(10_000);
  });

  it.each([
    [0, DEFAULT_TIMEOUT_MS],
    [-1, DEFAULT_TIMEOUT_MS],
    [Number.NaN, DEFAULT_TIMEOUT_MS],
    [Number.POSITIVE_INFINITY, DEFAULT_TIMEOUT_MS],
    [1500.2, 1501],
    [99_999_999, MAX_TIMEOUT_MS],
  ])('timeoutMs %s -> %s', async (given, used) => {
    const t = manualTimeout();
    const { jira } = make(() => ({ json: { issues: [] } }), { timeoutSignal: t.signalFactory });
    await jira.searchIssueIds({ jql: 'project = DEMO' }, { as: 'app', timeoutMs: given });
    expect(t.lastMs()).toBe(used);
  });

  it('a hung request is abandoned when the signal fires and classified TRANSIENT (timeout)', async () => {
    const t = manualTimeout();
    const { jira } = make(() => ({ hang: true }), { timeoutSignal: t.signalFactory });
    const pending = jira.searchIssueIds({ jql: 'project = DEMO' }, OPTS_APP);
    await Promise.resolve();
    t.abort();
    const f = failureOf(await pending);
    expect(f.kind).toBe('TRANSIENT');
    expect(f.message).toContain('timed out');
  });

  it('a real AbortSignal.timeout also ends a hung request', async () => {
    const { jira } = make(() => ({ hang: true }));
    const f = failureOf(
      await jira.searchIssueIds({ jql: 'project = DEMO' }, { as: 'app', timeoutMs: 25 }),
    );
    expect(f).toMatchObject({ kind: 'TRANSIENT' });
  });

  it('an already-aborted signal fails immediately', async () => {
    const c = new AbortController();
    c.abort();
    const { jira } = make(() => ({ json: { issues: [] } }), { timeoutSignal: () => c.signal });
    expect(failureOf(await jira.searchIssueIds({ jql: 'project = DEMO' }, OPTS_APP)).kind).toBe(
      'TRANSIENT',
    );
  });

  it('network errors / SDK throws are TRANSIENT and never propagate as exceptions', async () => {
    for (const throws of [new TypeError('fetch failed'), new Error('boom'), 'str', null]) {
      const { jira } = make(() => ({ throws }));
      expect(failureOf(await jira.getStatuses(OPTS_APP)).kind).toBe('TRANSIENT');
    }
  });

  it('SPIKE S6: missing asUser consent (SDK NeedsAuthenticationError) is PROJECT_INACCESSIBLE', async () => {
    class NeedsAuthenticationError extends Error {}
    const { jira } = make(() => ({ throws: new NeedsAuthenticationError('consent') }));
    expect(failureOf(await jira.getMyPermissions('DEMO', OPTS_USER)).kind).toBe(
      'PROJECT_INACCESSIBLE',
    );
  });

  it('the SDK throwing while asUser()/asApp() is constructed is also contained', async () => {
    const fake = createFakeJira(() => ({ json: [] }));
    const jira = createJiraClient({
      sdk: {
        ...fake.sdk,
        asUser: () => {
          throw new Error('no context');
        },
      },
    });
    expect(failureOf(await jira.getStatuses(OPTS_USER)).kind).toBe('TRANSIENT');
  });

  it('a 200 with an unparsable body is TRANSIENT (truncated), not a thrown SyntaxError', async () => {
    const { jira } = make(() => ({ badJson: true }));
    expect(failureOf(await jira.getStatuses(OPTS_APP))).toMatchObject({
      kind: 'TRANSIENT',
      status: 200,
    });
  });

  it('route() rejecting its parameters (path-manipulation guard) is contained', async () => {
    const fake = createFakeJira(() => ({ json: [] }));
    const jira = createJiraClient({
      sdk: {
        ...fake.sdk,
        route: () => {
          throw new Error('Disallowing path manipulation attempt');
        },
      },
    });
    expect(failureOf(await jira.getStatuses(OPTS_APP)).kind).toBe('PERMANENT_ITEM');
    expect(fake.calls).toHaveLength(0);
  });

  it('defaults: real Date.now for Retry-After dates and real AbortSignal.timeout', async () => {
    const fake = createFakeJira(() => ({
      status: 429,
      headers: { 'Retry-After': new Date(Date.now() + 60_000).toUTCString() },
    }));
    const jira = createJiraClient({ sdk: fake.sdk });
    const f = failureOf(await jira.getStatuses(OPTS_APP));
    expect(f.retryAfterSec).toBeGreaterThan(50);
    expect(f.retryAfterSec).toBeLessThanOrEqual(61);
  });
});

describe('schema drift -> CONTRACT (never retried, never thrown)', () => {
  const cases: readonly (readonly [
    string,
    (j: JiraPort) => Promise<{ success: boolean; error?: { kind: string } }>,
    unknown,
  ])[] = [
    [
      'search ids: issues is not an array',
      (j) => j.searchIssueIds({ jql: 'project = D' }, OPTS_APP),
      { issues: 'nope' },
    ],
    [
      'search ids: id is not numeric',
      (j) => j.searchIssueIds({ jql: 'project = D' }, OPTS_APP),
      { issues: [{ id: '1) OR (project = X' }] },
    ],
    ['search ids: body is an array', (j) => j.searchIssueIds({ jql: 'project = D' }, OPTS_APP), []],
    ['search ids: null body', (j) => j.searchIssueIds({ jql: 'project = D' }, OPTS_APP), null],
    [
      'issues: missing key',
      (j) => j.searchIssues({ ids: ['1'], fields: ['status'] }, OPTS_APP),
      { issues: [{ id: '1', fields: {} }] },
    ],
    [
      'issues: created is a number',
      (j) => j.searchIssues({ ids: ['1'], fields: ['created'] }, OPTS_APP),
      { issues: [{ id: '1', key: 'D-1', fields: { created: 12345 } }] },
    ],
    [
      'issues: labels contain a non-string',
      (j) => j.searchIssues({ ids: ['1'], fields: ['labels'] }, OPTS_APP),
      { issues: [{ id: '1', key: 'D-1', fields: { labels: [1] } }] },
    ],
    [
      'issues: comment without created',
      (j) => j.searchIssues({ ids: ['1'], fields: ['comment'] }, OPTS_APP),
      { issues: [{ id: '1', key: 'D-1', fields: { comment: { comments: [{ id: '1' }] } } }] },
    ],
    [
      'changelog: history without id',
      (j) => j.fetchChangelogs(['1'], OPTS_APP),
      { issueChangeLogs: [{ issueId: '1', changeHistories: [{ created: 'x', items: [] }] }] },
    ],
    [
      'changelog: items not an array',
      (j) => j.fetchChangelogs(['1'], OPTS_APP),
      {
        issueChangeLogs: [
          { issueId: '1', changeHistories: [{ id: '1', created: 'x', items: {} }] },
        ],
      },
    ],
    [
      'changelog: wrong envelope key',
      (j) => j.fetchChangelogs(['1'], OPTS_APP),
      { changelogs: [] },
    ],
    [
      'changelog: item field is an object',
      (j) => j.fetchChangelogs(['1'], OPTS_APP),
      {
        issueChangeLogs: [
          {
            issueId: '1',
            changeHistories: [{ id: '1', created: 'x', items: [{ field: { a: 1 } }] }],
          },
        ],
      },
    ],
    ['comments: comments missing', (j) => j.fetchComments('1', OPTS_APP), { total: 1 }],
    ['statuses: object instead of array', (j) => j.getStatuses(OPTS_APP), { statuses: [] }],
    ['statuses: id is a number', (j) => j.getStatuses(OPTS_APP), [{ id: 1, name: 'x' }]],
    ['fields: missing name', (j) => j.getFields(OPTS_APP), [{ id: 'x' }]],
    ['project statuses: no statuses', (j) => j.getProjectStatuses('DEMO', OPTS_APP), [{ id: '1' }]],
    ['permissions: not a map', (j) => j.getMyPermissions('DEMO', OPTS_APP), { permissions: [] }],
    [
      'permissions: havePermission is a string',
      (j) => j.getMyPermissions('DEMO', OPTS_APP),
      { permissions: { BROWSE_PROJECTS: { havePermission: 'yes' } } },
    ],
    ['issue: id missing', (j) => j.getIssue('DEMO-1', ['status'], OPTS_USER), { key: 'DEMO-1' }],
  ];
  it.each(cases)('%s', async (_name, op, json) => {
    const { jira } = make(() => ({ json }));
    const r = await op(jira);
    expect(r.success).toBe(false);
    expect(r.error?.kind).toBe('CONTRACT');
  });

  it('logs only the drifting path and code (never values) and not the body', async () => {
    const { jira, warn } = make(() => ({
      json: {
        issues: [{ id: '1', key: 'D-1', fields: { summary: 12345, description: 'SECRET TEXT' } }],
      },
    }));
    await jira.searchIssues({ ids: ['1'], fields: ['summary'] }, OPTS_APP);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toEqual({
      op: 'searchIssues',
      path: 'issues.0.fields.summary',
      code: 'invalid_type',
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET TEXT');
  });

  it('tolerates unknown extra keys everywhere (Jira adds fields freely)', async () => {
    const { jira } = make(() => ({
      json: {
        brandNew: 1,
        issues: [
          {
            id: '1',
            key: 'D-1',
            newThing: { a: 1 },
            fields: {
              customfield_99999: { deep: [1, 2] },
              status: { id: '1', name: 's', futureProp: true },
            },
          },
        ],
      },
    }));
    const r = await jira.searchIssues({ ids: ['1'], fields: ['status'] }, OPTS_APP);
    expect(r.success).toBe(true);
  });

  it('SEC: a hostile `__proto__` key in a response cannot pollute Object.prototype', async () => {
    const hostile = JSON.parse(
      '{"issues":[{"id":"1","key":"D-1","fields":{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted2":true}}}}]}',
    ) as unknown;
    const { jira } = make(() => ({ json: hostile }));
    await jira.searchIssues({ ids: ['1'], fields: ['status'] }, OPTS_APP);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted2).toBeUndefined();
  });
});

describe('meta', () => {
  it('nearLimit is sticky across the pages of a multi-call operation', async () => {
    const { jira } = make((c) => ({
      json: (c.body as { nextPageToken?: string }).nextPageToken
        ? { issueChangeLogs: [] }
        : { issueChangeLogs: [], nextPageToken: 'n2' },
      headers: (c.body as { nextPageToken?: string }).nextPageToken
        ? {}
        : { 'X-RateLimit-NearLimit': 'true' },
    }));
    const r = await jira.fetchChangelogs(['1'], OPTS_APP);
    expect(r.success && r.data.meta.nearLimit).toBe(true);
  });

  it('is not near the limit without the header', async () => {
    const { jira } = make(() => ({ json: [] }));
    const r = await jira.getFields(OPTS_APP);
    expect(r.success && r.data.meta).toEqual({
      nearLimit: false,
      pointsEst: POINT_COSTS.metadata.base,
    });
  });
});
