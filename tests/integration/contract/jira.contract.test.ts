import { describe, expect, it } from 'vitest';
import { createJiraClient } from '@/adapters/forge/jiraClient';
import {
  changelogBulkResponseSchema,
  commentsPageSchema,
  fieldListSchema,
  myPermissionsSchema,
  projectStatusesSchema,
  rawIssueSchema,
  searchIdsResponseSchema,
  searchIssuesResponseSchema,
  statusListSchema,
} from '@/adapters/forge/jiraSchemas';
import type { RawHistory, RawIssue } from '@/core/raw';
import { OPTS_APP, createFakeJira, loadFixture } from '@tests/unit/adapters/support/fakeJiraSdk';

describe('fixtures are labelled synthetic', () => {
  it('README.json carries the provenance note', () => {
    expect(loadFixture('README.json')).toMatchObject({
      source: 'synthetic-from-openapi',
      replaceWith: 'sanitised recordings from spike S2',
    });
  });
});

describe('fixtures satisfy the zod schemas (shape contract, SPIKE S2)', () => {
  const cases: [string, { safeParse: (v: unknown) => { success: boolean } }][] = [
    ['search-jql-ids.page1.json', searchIdsResponseSchema],
    ['search-jql-ids.page2.json', searchIdsResponseSchema],
    ['search-jql-issues.json', searchIssuesResponseSchema],
    ['changelog-bulkfetch.page1.json', changelogBulkResponseSchema],
    ['changelog-bulkfetch.page2.json', changelogBulkResponseSchema],
    ['issue-comments.json', commentsPageSchema],
    ['status.json', statusListSchema],
    ['field.json', fieldListSchema],
    ['project-statuses.json', projectStatusesSchema],
    ['mypermissions.json', myPermissionsSchema],
    ['mypermissions.admin.json', myPermissionsSchema],
    ['issue.json', rawIssueSchema],
  ];
  it.each(cases)('%s', (file, schema) => {
    expect(schema.safeParse(loadFixture(file)).success).toBe(true);
  });

  it('changelog bulkfetch accepts epoch created values and normalises them to strings', () => {
    const seconds = changelogBulkResponseSchema.safeParse({
      issueChangeLogs: [
        {
          issueId: '1',
          changeHistories: [{ id: '10', created: 1_492_070_429, items: [] }],
        },
      ],
    });
    expect(seconds.success).toBe(true);
    if (seconds.success) {
      expect(seconds.data.issueChangeLogs[0]?.changeHistories?.[0]?.created).toBe(
        '2017-04-13T08:00:29.000Z',
      );
    }

    const millis = changelogBulkResponseSchema.safeParse({
      issueChangeLogs: [
        {
          issueId: '1',
          changeHistories: [{ id: '10', created: 1_492_070_429_000, items: [] }],
        },
      ],
    });
    expect(millis.success).toBe(true);
    if (millis.success) {
      expect(millis.data.issueChangeLogs[0]?.changeHistories?.[0]?.created).toBe(
        '2017-04-13T08:00:29.000Z',
      );
    }
  });

  it('comment pages parse when the array is named `values` (Jira OpenAPI PageBeanComment)', () => {
    const parsed = commentsPageSchema.safeParse({
      startAt: 0,
      maxResults: 50,
      total: 1,
      values: [{ id: '1', created: '2026-01-01T00:00:00.000+0000' }],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.comments).toHaveLength(1);
  });

  it('comment pages without comments or values fail the contract', () => {
    expect(commentsPageSchema.safeParse({ startAt: 0, maxResults: 50, total: 0 }).success).toBe(
      false,
    );
    expect(
      commentsPageSchema.safeParse({ comments: null, values: null, startAt: 0, total: 0 }).success,
    ).toBe(false);
  });
});

describe('fixtures flow through the adapter into core/raw types', () => {
  it('issues -> RawIssue[]', async () => {
    const { sdk } = createFakeJira(() => ({ json: loadFixture('search-jql-issues.json') }));
    const r = await createJiraClient({ sdk }).searchIssues(
      { ids: ['10001', '10002', '10003'], fields: ['status'] },
      OPTS_APP,
    );
    expect(r.success).toBe(true);
    if (!r.success) return;
    const issues: RawIssue[] = r.data.data.issues;
    expect(issues[0]?.fields.assignee?.accountType).toBe('atlassian');
    expect(issues[1]?.fields.resolution?.name).toBe('Done');
    expect(issues[1]?.fields.assignee).toBeNull();
  });

  it('changelog -> RawHistory[] with own toString on every item', async () => {
    const { sdk } = createFakeJira((c) => ({
      json: loadFixture(
        (c.body as { nextPageToken?: string }).nextPageToken
          ? 'changelog-bulkfetch.page2.json'
          : 'changelog-bulkfetch.page1.json',
      ),
    }));
    const r = await createJiraClient({ sdk }).fetchChangelogs(['10001', '10002'], OPTS_APP);
    expect(r.success).toBe(true);
    if (!r.success) return;
    const h: RawHistory[] = r.data.data.get('10001') ?? [];
    const status = h[0]?.items[0];
    expect(Object.getOwnPropertyDescriptor(status, 'toString')?.value).toBe('In Progress');
    expect(status?.fromString).toBe('To Do');
    for (const hist of [...r.data.data.values()].flat()) {
      for (const item of hist.items) expect(Object.hasOwn(item, 'toString')).toBe(true);
    }
  });
});
