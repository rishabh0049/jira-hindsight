/**
 * normalizeIssue must NEVER throw and must always return a JSON-serialisable NormIssue with sorted event lists,
 * whatever junk Jira (or a buggy adapter) hands it (plan/08 §3; brief requirement 12).
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkProperty } from '@tests/support/prop';
import {
  AC_FIELD,
  EPIC_FIELD,
  EST_FIELD,
  FLAG_FIELD,
  T0,
  DAY,
  jiraTime,
  makeContext,
} from '@tests/support/builders';
import { isSortedEvents, normalizeIssue } from '@/core/changelog';
import { featureMasksAt, featureMasksNow } from '@/core/changelog';
import type { NormIssue } from '@/core/types';
import type { RawComment, RawHistory, RawIssue } from '@/core/raw';

const junk: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 3, arbitrary: fc.constant(null) },
  { weight: 2, arbitrary: fc.constant(undefined) },
  fc.string({ maxLength: 12 }),
  fc.integer(),
  fc.double(),
  fc.boolean(),
  fc.jsonValue({ maxDepth: 2 }),
);

const maybe = (a: fc.Arbitrary<unknown>): fc.Arbitrary<unknown> =>
  fc.oneof({ weight: 6, arbitrary: a }, { weight: 1, arbitrary: junk });

const timestamp = maybe(
  fc.oneof(
    fc.integer({ min: -3 * DAY, max: 3 * DAY }).map((d) => jiraTime(T0 + d)),
    fc
      .integer({ min: 0, max: 120 })
      .map((i) => jiraTime(T0 + i * 3_600_000, i % 2 === 0 ? '+0000' : '+0530')),
    fc.constantFrom('2026-02-30T00:00:00Z', 'garbage', '', '2026-01-05'),
  ),
);

const fieldIds = [
  'status',
  'assignee',
  'description',
  'summary',
  'resolution',
  'labels',
  'components',
  'fixVersions',
  'issuelinks',
  'attachment',
  'parent',
  'project',
  'issuekey',
  EST_FIELD,
  AC_FIELD,
  FLAG_FIELD,
  EPIC_FIELD,
  'customfield_1',
];
const fieldNames = [
  'status',
  'Status',
  'assignee',
  'description',
  'summary',
  'resolution',
  'labels',
  'Component',
  'Fix Version',
  'Link',
  'Attachment',
  'Parent',
  'Epic Link',
  'IssueParentAssociation',
  'Flagged',
  'Key',
  'project',
  'Story Points',
  'x',
];

const idish = maybe(
  fc.oneof(
    fc.integer({ min: 0, max: 20 }).map(String),
    fc.constantFrom('1', '2', '10', '9', '', 'abc', 'a', 'b', 'bot'),
  ),
);
const strish = maybe(fc.string({ maxLength: 30 }));
const item = fc.record(
  {
    field: maybe(fc.constantFrom(...fieldNames)),
    fieldId: maybe(fc.constantFrom(...fieldIds)),
    fieldtype: maybe(fc.constantFrom('jira', 'custom')),
    from: idish,
    fromString: strish,
    to: idish,
    toString: strish,
  },
  { requiredKeys: [] },
);
const user = maybe(
  fc.record(
    {
      accountId: maybe(fc.constantFrom('a', 'b', 'bot', 'c')),
      accountType: maybe(fc.constantFrom('atlassian', 'app', 'customer')),
    },
    { requiredKeys: [] },
  ),
);
const historyArb = fc.record(
  {
    id: idish,
    created: timestamp,
    author: user,
    items: maybe(fc.array(item, { maxLength: 6 })),
  },
  { requiredKeys: [] },
);
const commentArb = fc.record(
  { id: idish, created: timestamp, author: user, body: junk },
  { requiredKeys: [] },
);
const arrayish = maybe(fc.array(fc.constant({ id: '1' }), { maxLength: 4 }));
const fieldsArb = fc.record(
  {
    status: maybe(fc.record({ id: idish, name: strish }, { requiredKeys: [] })),
    created: timestamp,
    issuetype: maybe(fc.record({ name: strish }, { requiredKeys: [] })),
    resolution: maybe(fc.record({ name: strish }, { requiredKeys: [] })),
    assignee: user,
    description: junk,
    components: arrayish,
    fixVersions: arrayish,
    labels: arrayish,
    issuelinks: arrayish,
    attachment: arrayish,
    parent: junk,
    comment: maybe(
      fc.record({ comments: maybe(fc.array(commentArb, { maxLength: 4 })) }, { requiredKeys: [] }),
    ),
    [EST_FIELD]: junk,
    [AC_FIELD]: junk,
    [EPIC_FIELD]: junk,
  },
  { requiredKeys: [] },
);
const issueArb = maybe(
  fc.record({ id: idish, key: strish, fields: maybe(fieldsArb) }, { requiredKeys: [] }),
);

const ctx = makeContext({
  fields: {
    estimateFieldIds: [EST_FIELD],
    acFieldId: AC_FIELD,
    flaggedFieldId: FLAG_FIELD,
    epicLinkFieldId: EPIC_FIELD,
  },
  agentAccountIds: new Set(['bot']),
});

function assertWellFormed(n: NormIssue): void {
  // JSON-serialisable: a round trip is lossless (NaN/Infinity/undefined-in-arrays would break equality)
  expect(JSON.parse(JSON.stringify(n))).toEqual(n);
  for (const list of [n.statusEvents, n.assigneeEvents, n.scopeEvents, n.flagEvents]) {
    expect(isSortedEvents(list)).toBe(true);
    for (const e of list) {
      expect(Number.isFinite(e.at) && Number.isFinite(e.hid)).toBe(true);
    }
  }
  for (let i = 1; i < n.comments.length; i += 1) {
    expect((n.comments[i - 1]?.at ?? 0) <= (n.comments[i]?.at ?? 0)).toBe(true);
  }
  for (const c of n.comments) {
    expect(c.questions >= 0 && c.questions <= 5 && Number.isInteger(c.questions)).toBe(true);
  }
  for (const tl of Object.values(n.features)) {
    if (tl.kind === 'ac') {
      for (const t of tl.field ? [tl.field, tl.description] : [tl.description])
        expect(isSortedEvents(t.events)).toBe(true);
    } else {
      expect(isSortedEvents(tl.events)).toBe(true);
    }
  }
  expect(typeof n.currentStatusId).toBe('string');
  expect(typeof n.initialStatusId).toBe('string');
  expect(Number.isFinite(n.createdAt)).toBe(true);
  expect(typeof n.moved).toBe('boolean');
  expect(typeof n.truncated).toBe('boolean');
  // reconstruction is total on whatever was produced
  for (const t of [n.createdAt - 1, n.createdAt, T0, Number.POSITIVE_INFINITY]) {
    const m = featureMasksAt(n, t);
    expect(Number.isInteger(m.present) && Number.isInteger(m.detect)).toBe(true);
    expect(m.present & ~m.detect).toBe(0); // present ⊆ detect
  }
  expect(featureMasksNow(n).present & ~featureMasksNow(n).detect).toBe(0);
}

describe('normalizeIssue fuzz (never throws, always well-formed)', () => {
  it('arbitrary junk raw payloads', async () => {
    await checkProperty(
      fc.property(
        issueArb,
        maybe(fc.array(historyArb, { maxLength: 12 })),
        fc.option(maybe(fc.array(commentArb, { maxLength: 5 })), { nil: undefined }),
        (raw, histories, comments) => {
          const input = structuredClone({ raw, histories, comments });
          const n = normalizeIssue(
            raw as RawIssue,
            histories as RawHistory[],
            comments as RawComment[] | undefined,
            ctx,
          );
          assertWellFormed(n);
          // pure: inputs untouched, same output twice
          expect({ raw, histories, comments }).toEqual(input);
          expect(
            normalizeIssue(
              raw as RawIssue,
              histories as RawHistory[],
              comments as RawComment[] | undefined,
              ctx,
            ),
          ).toEqual(n);
        },
      ),
      { numRuns: 1500 },
    );
  });

  it('the junk generator is effective: it reaches real events in every category (not only the reject paths)', async () => {
    const samples = await fc.sample(
      fc.tuple(
        issueArb,
        maybe(fc.array(historyArb, { maxLength: 12 })),
        maybe(fc.array(commentArb, { maxLength: 5 })),
      ),
      {
        numRuns: 600,
        seed: 7,
      },
    );
    const tally = {
      status: 0,
      assignee: 0,
      scope: 0,
      flag: 0,
      comments: 0,
      moved: 0,
      parent: 0,
      estimate: 0,
      agent: 0,
    };
    for (const [raw, histories, comments] of samples) {
      const n = normalizeIssue(
        raw as RawIssue,
        histories as RawHistory[],
        comments as RawComment[],
        ctx,
      );
      if (n.statusEvents.length > 0) tally.status += 1;
      if (n.assigneeEvents.length > 0) tally.assignee += 1;
      if (n.scopeEvents.length > 0) tally.scope += 1;
      if (n.flagEvents.length > 0) tally.flag += 1;
      if (n.comments.length > 0) tally.comments += 1;
      if (n.moved) tally.moved += 1;
      if (n.features.parent_link) tally.parent += 1;
      if (n.features.estimate) tally.estimate += 1;
      if (n.assigneeEvents.some((e) => e.toIsAgent)) tally.agent += 1;
    }
    for (const [name, count] of Object.entries(tally)) {
      expect(count, name).toBeGreaterThan(name === 'agent' ? 0 : 5); // agent assignment is the rarest combination
    }
  });

  it('mostly-valid payloads (lots of real events) stay well-formed', async () => {
    const goodTs = fc.integer({ min: 0, max: 240 }).map((i) => jiraTime(T0 + i * 1_800_000));
    const goodItem = fc.record({
      field: fc.constantFrom(...fieldNames),
      fieldId: fc.constantFrom(...fieldIds),
      fieldtype: fc.constantFrom('jira', 'custom'),
      from: fc.option(fc.integer({ min: 0, max: 9 }).map(String), { nil: null }),
      fromString: fc.option(fc.string({ maxLength: 40 }), { nil: null }),
      to: fc.option(fc.integer({ min: 0, max: 9 }).map(String), { nil: null }),
      toString: fc.option(fc.string({ maxLength: 40 }), { nil: null }),
    });
    const goodHistory = fc.record({
      id: fc.integer({ min: 1, max: 300 }).map(String),
      created: goodTs,
      author: fc.record({
        accountId: fc.constantFrom('a', 'b', 'bot'),
        accountType: fc.constantFrom('atlassian', 'app'),
      }),
      items: fc.array(goodItem, { minLength: 1, maxLength: 5 }),
    });
    await checkProperty(
      fc.property(fc.array(goodHistory, { maxLength: 40 }), (histories) => {
        const n = normalizeIssue(
          { id: '1', key: 'P-1', fields: { status: { id: '1' }, created: jiraTime(T0 - DAY) } },
          histories,
          [],
          ctx,
        );
        assertWellFormed(n);
      }),
      { numRuns: 400 },
    );
  });

  it('a huge history list (3000 entries) is truncated, not slow or crashing', () => {
    const histories = Array.from({ length: 3000 }, (_, i) => ({
      id: String(i + 1),
      created: jiraTime(T0 + i * 1000),
      author: { accountId: 'a', accountType: 'atlassian' },
      items: [{ field: 'status', fieldId: 'status', from: String(i), to: String(i + 1) }],
    }));
    const n = normalizeIssue(
      { id: '1', key: 'P-1', fields: { status: { id: '3000' } } },
      histories as unknown as RawHistory[],
      [],
      ctx,
    );
    expect(n.truncated).toBe(true);
    expect(n.statusEvents).toHaveLength(1000);
    assertWellFormed(n);
  });
});
