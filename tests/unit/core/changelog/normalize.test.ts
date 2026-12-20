import { describe, expect, it } from 'vitest';
import {
  AC_FIELD,
  EPIC_FIELD,
  EST_FIELD,
  FLAG_FIELD,
  HOUR,
  T0,
  acChange,
  adf,
  assigneeChange,
  attachmentChange,
  comment,
  componentChange,
  descriptionChange,
  estimateChange,
  fixVersionChange,
  flaggedChange,
  history,
  issue,
  jiraTime,
  labelsChange,
  linkChange,
  makeContext,
  moveChanges,
  parentChange,
  rawItem,
  resolutionChange,
  statusChange,
  summaryChange,
} from '@tests/support/builders';
import { isSortedEvents, normalizeIssue } from '@/core/changelog';
import { CONSTANTS } from '@/core/constants';
import type { NormalizeContext } from '@/core/types';
import type { RawChangeItem, RawComment, RawHistory, RawIssue } from '@/core/raw';

const baseCtx = (o: Partial<NormalizeContext> = {}): NormalizeContext =>
  makeContext({
    fields: {
      estimateFieldIds: [EST_FIELD],
      acFieldId: AC_FIELD,
      flaggedFieldId: FLAG_FIELD,
      epicLinkFieldId: EPIC_FIELD,
    },
    ...o,
  });

const run = (
  raw: RawIssue,
  histories: readonly RawHistory[] = [],
  comments?: readonly RawComment[],
  ctx: NormalizeContext = baseCtx(),
) => normalizeIssue(raw, histories, comments, ctx);

const h = (id: number | string, at: number, ...items: RawChangeItem[]) =>
  history(id)
    .at(at)
    .by('acc-1')
    .add(...items)
    .build();

describe('identity & EC-02 (no changelog)', () => {
  it('maps scalars and parses `created`', () => {
    const n = run(issue('42', 'PROJ-42').type('Bug').status('7').createdAt(T0).build());
    expect(n).toMatchObject({
      id: '42',
      key: 'PROJ-42',
      typeName: 'Bug',
      createdAt: T0,
      currentStatusId: '7',
      initialStatusId: '7',
      moved: false,
      truncated: false,
      statusEvents: [],
      assigneeEvents: [],
      scopeEvents: [],
      flagEvents: [],
      comments: [],
    });
  });

  it('EC-02: no histories (Guard "current state only" mode) still yields current-value feature timelines', () => {
    const raw = issue()
      .description('x'.repeat(100))
      .assignee('acc-9')
      .labels(['a'])
      .components(['Backend'])
      .fixVersions(['1.0'])
      .links(2)
      .attachments(1)
      .parent('PROJ-0')
      .field(EST_FIELD, 3)
      .build();
    const n = run(raw);
    expect(n.features.description_ok).toEqual({
      kind: 'len',
      current: { len: 100, hasAC: false },
      events: [],
    });
    expect(n.features.assignee_set).toEqual({ kind: 'presence', current: true, events: [] });
    expect(n.features.labels).toEqual({ kind: 'count', current: 1, events: [] });
    expect(n.features.component).toEqual({ kind: 'count', current: 1, events: [] });
    expect(n.features.fix_version).toEqual({ kind: 'count', current: 1, events: [] });
    expect(n.features.issue_links).toEqual({ kind: 'count', current: 2, events: [] });
    expect(n.features.attachment).toEqual({ kind: 'count', current: 1, events: [] });
    expect(n.features.parent_link).toEqual({ kind: 'presence', current: true, events: [] });
    expect(n.features.estimate).toEqual({ kind: 'presence', current: true, events: [] });
  });

  it('falls back for missing / junk identity fields without throwing', () => {
    const n = run({ id: 5, key: null, fields: null } as unknown as RawIssue);
    expect(n).toMatchObject({
      id: '5',
      key: '',
      typeName: '',
      createdAt: 0,
      currentStatusId: '',
      initialStatusId: '',
    });
    expect(run(null as unknown as RawIssue)).toMatchObject({ id: '', key: '' });
    expect(run('nope' as unknown as RawIssue)).toMatchObject({ id: '' });
    expect(run(issue().field('issuetype', 'Story').build()).typeName).toBe('');
  });

  it('missing `created` falls back to the earliest observed activity, then 0', () => {
    const raw = issue().field('created', null).build();
    expect(run(raw).createdAt).toBe(0);
    expect(run(raw, [h(1, T0 + HOUR, statusChange('1', '2'))]).createdAt).toBe(T0 + HOUR);
    const c = comment('1')
      .at(T0 - HOUR)
      .build();
    expect(run(raw, [h(1, T0 + HOUR, statusChange('1', '2'))], [c]).createdAt).toBe(T0 - HOUR);
    expect(run(raw, [], [c]).createdAt).toBe(T0 - HOUR);
    expect(run(issue().createdAt('garbage').build()).createdAt).toBe(0);
  });

  it('currentStatusId falls back to the last status event when the field is absent', () => {
    const raw = issue().without('status').build();
    const n = run(raw, [h(1, T0, statusChange('1', '2')), h(2, T0 + HOUR, statusChange('2', '5'))]);
    expect(n.currentStatusId).toBe('5');
    expect(run(issue().field('status', { id: 3 }).build()).currentStatusId).toBe('3'); // numeric id coerced
  });
});

describe('timestamps & ordering (EC-06)', () => {
  it('parses +0000, Z, +05:30 and millis to the same epoch ms', () => {
    const at = Date.UTC(2026, 0, 5, 10, 15, 30, 123);
    const mk = (id: number, created: string) => ({
      id: String(id),
      created,
      author: { accountId: 'a', accountType: 'atlassian' },
      items: [statusChange('1', '2')],
    });
    const n = run(issue().build(), [
      mk(1, '2026-01-05T10:15:30.123+0000'),
      mk(2, '2026-01-05T10:15:30.123Z'),
      mk(3, '2026-01-05T15:45:30.123+05:30'),
    ]);
    expect(n.statusEvents.map((e) => e.at)).toEqual([at, at, at]);
  });

  it('sorts shuffled histories by (at, numeric hid) — "9" < "10" < "100"', () => {
    const n = run(issue().build(), [
      h(100, T0, statusChange('3', '4')),
      h(9, T0, statusChange('1', '2')),
      h(10, T0, statusChange('2', '3')),
      h(5, T0 - HOUR, statusChange('0', '1')),
    ]);
    expect(n.statusEvents.map((e) => [e.hid, e.fromId, e.toId])).toEqual([
      [5, '0', '1'],
      [9, '1', '2'],
      [10, '2', '3'],
      [100, '3', '4'],
    ]);
    expect(isSortedEvents(n.statusEvents)).toBe(true);
  });

  it('identical timestamp AND hid keep input order (original index tie-break)', () => {
    const a = h(7, T0, statusChange('1', '2'));
    const b = { ...h(7, T0, statusChange('2', '3')), id: '7.0' }; // different string id, same numeric 7
    const n = run(issue().build(), [b, a]);
    expect(n.statusEvents.map((e) => e.toId)).toEqual(['3', '2']);
  });

  it('non-numeric history ids fall back to the original index and never throw', () => {
    const n = run(issue().build(), [
      h('abc', T0, statusChange('1', '2')),
      h('xyz', T0, statusChange('2', '3')),
      { ...h(1, T0, statusChange('3', '4')), id: 5 as unknown as string }, // numeric JSON id
    ]);
    expect(n.statusEvents.map((e) => e.toId)).toEqual(['2', '3', '4']);
    expect(n.statusEvents.map((e) => e.hid)).toEqual([0, 1, 5]);
    expect(Number.isFinite(n.statusEvents[0]?.hid)).toBe(true);
  });

  it('blank / null / NaN ids use the index; duplicates of the same history id are dropped (page overlap)', () => {
    const n = run(issue().build(), [
      { ...h(1, T0, statusChange('1', '2')), id: '' },
      { ...h(1, T0 + 1, statusChange('2', '3')), id: null as unknown as string },
      { ...h(1, T0 + 2, statusChange('3', '4')), id: 'NaN' },
      h(50, T0 + 3, statusChange('4', '5')),
      h(50, T0 + 3, statusChange('4', '5')), // exact duplicate from an overlapping page
    ]);
    expect(n.statusEvents.map((e) => e.toId)).toEqual(['2', '3', '4', '5']);
  });

  it('skips histories with unusable timestamps, keeps the rest', () => {
    const bad = (created: unknown) =>
      ({ ...h(1, T0, statusChange('1', '2')), created }) as unknown as RawHistory;
    const n = run(issue().build(), [
      bad(undefined),
      bad('not a date'),
      bad(12345),
      bad('2026-02-30T00:00:00Z'),
      h(2, T0, statusChange('2', '3')),
    ]);
    expect(n.statusEvents).toHaveLength(1);
    expect(n.statusEvents[0]?.toId).toBe('3');
  });
});

describe('status events & resolution carry-forward', () => {
  it('emits from/to ids with actor tokens, never raw account ids', () => {
    const n = run(issue().status('2').build(), [h(1, T0, statusChange('1', '2'))]);
    expect(n.statusEvents).toEqual([
      { at: T0, hid: 1, actor: 't:acc-1', fromId: '1', toId: '2', resolutionAfter: null },
    ]);
    expect(n.initialStatusId).toBe('1');
    expect(n.currentStatusId).toBe('2');
  });

  it('coerces numeric ids and skips status items with a missing end', () => {
    const numeric = {
      field: 'status',
      fieldId: 'status',
      from: 1,
      to: 2,
    } as unknown as RawChangeItem;
    const noTo = rawItem({ field: 'status', fieldId: 'status', from: '1', to: null });
    const noFrom = rawItem({ field: 'status', fieldId: 'status', from: null, to: '2' });
    const blank = rawItem({ field: 'status', fieldId: 'status', from: ' ', to: '' });
    const n = run(issue().build(), [h(1, T0, numeric, noTo, noFrom, blank)]);
    expect(n.statusEvents.map((e) => [e.fromId, e.toId])).toEqual([['1', '2']]);
  });

  it('matches status items by `field` name too (no fieldId) and is case-insensitive', () => {
    const item = rawItem({ field: 'Status', from: '1', to: '2' });
    expect(run(issue().build(), [h(1, T0, item)]).statusEvents).toHaveLength(1);
  });

  it('missing author / author without accountId → a stable anonymous token (never the raw id, never throws)', () => {
    const noAuthor = history(1).at(T0).noAuthor().status('1', '2').build();
    const nullAccount = history(2)
      .at(T0 + 1)
      .by(null, null)
      .status('2', '3')
      .build();
    const n = run(issue().build(), [noAuthor, nullAccount]);
    expect(n.statusEvents[0]?.actor).toBe(n.statusEvents[1]?.actor);
    expect(n.statusEvents[0]?.actor).toMatch(/^t:/);
    expect(n.statusEvents[0]?.actor).not.toContain('acc-');
  });

  it('tokenises each distinct account once per issue', () => {
    let calls = 0;
    const ctx = baseCtx({
      tokenize: (id) => {
        calls += 1;
        return `tok-${id}` as never;
      },
    });
    run(
      issue().build(),
      [
        h(1, T0, statusChange('1', '2')),
        h(2, T0 + 1, statusChange('2', '3')),
        h(3, T0 + 2, statusChange('3', '4')),
      ],
      undefined,
      ctx,
    );
    expect(calls).toBe(1);
  });

  it('resolutionAfter: resolution set in the SAME history as the transition applies to it', () => {
    const n = run(issue().status('9').resolution('Done').build(), [
      h(1, T0, statusChange('1', '9'), resolutionChange(null, 'Done')),
    ]);
    expect(n.statusEvents[0]?.resolutionAfter).toBe('Done');
  });

  it('resolutionAfter is order-independent within a history (resolution item listed AFTER the status item)', () => {
    const n = run(issue().build(), [
      h(1, T0, resolutionChange(null, "Won't Do"), statusChange('1', '9')),
    ]);
    expect(n.statusEvents[0]?.resolutionAfter).toBe("Won't Do");
  });

  it('carries the resolution forward and clears it on reopen', () => {
    const n = run(issue().status('3').build(), [
      h(1, T0, statusChange('1', '2')),
      h(2, T0 + HOUR, statusChange('2', '9'), resolutionChange(null, 'Done')),
      h(3, T0 + 2 * HOUR, statusChange('9', '3'), resolutionChange('Done', null)),
      h(4, T0 + 3 * HOUR, statusChange('3', '4')),
    ]);
    expect(n.statusEvents.map((e) => e.resolutionAfter)).toEqual([null, 'Done', null, null]);
  });

  it('a resolution set in a LATER history does not leak back into earlier status events', () => {
    const n = run(issue().build(), [
      h(1, T0, statusChange('1', '9')),
      h(2, T0 + HOUR, resolutionChange(null, 'Duplicate')),
      h(3, T0 + 2 * HOUR, statusChange('9', '1')),
    ]);
    expect(n.statusEvents.map((e) => e.resolutionAfter)).toEqual([null, 'Duplicate']);
  });

  it('initial resolution = first resolution event `from`; with no resolution events it is the CURRENT resolution', () => {
    const withEvent = run(issue().resolution(null).build(), [
      h(1, T0, statusChange('1', '2')),
      h(2, T0 + HOUR, statusChange('2', '9'), resolutionChange('Fixed', 'Done')),
    ]);
    expect(withEvent.statusEvents.map((e) => e.resolutionAfter)).toEqual(['Fixed', 'Done']);
    const noEvents = run(issue().resolution('Done').build(), [h(1, T0, statusChange('1', '9'))]);
    expect(noEvents.statusEvents[0]?.resolutionAfter).toBe('Done');
    const junk = run(issue().field('resolution', 'Done').build(), [
      h(1, T0, statusChange('1', '9')),
    ]);
    expect(junk.statusEvents[0]?.resolutionAfter).toBeNull();
  });

  it('blank resolution strings are "none"', () => {
    const n = run(issue().build(), [
      h(1, T0, statusChange('1', '2'), resolutionChange('  ', '   ')),
    ]);
    expect(n.statusEvents[0]?.resolutionAfter).toBeNull();
  });
});

describe('toString trap (RawChangeItem.toString is a real key)', () => {
  it('an item WITHOUT a toString key never leaks Object.prototype.toString', () => {
    const item = {
      field: 'description',
      fieldId: 'description',
      fromString: 'abc',
    } as RawChangeItem; // no toString key
    expect(typeof item.toString).toBe('function'); // the trap itself
    const n = run(issue().build(), [h(1, T0, item)]);
    expect(n.scopeEvents).toEqual([{ at: T0, hid: 1, kind: 'description', fromLen: 3, toLen: 0 }]);
    expect(JSON.stringify(n)).not.toContain('function');
  });

  it('non-string / inherited toString values are treated as absent; strings are honoured', () => {
    const numeric = {
      field: 'summary',
      fieldId: 'summary',
      toString: 5,
    } as unknown as RawChangeItem;
    const inherited = Object.create({ toString: 'inherited-value' }) as RawChangeItem;
    Object.assign(inherited, { field: 'summary', fieldId: 'summary' });
    const real: RawChangeItem = { field: 'summary', fieldId: 'summary', toString: 'real' };
    const n = run(issue().build(), [
      h(1, T0, numeric),
      h(2, T0 + 1, inherited),
      h(3, T0 + 2, real),
    ]);
    expect(n.scopeEvents.map((e) => e.toLen)).toEqual([0, 0, 4]);
  });

  it('flag/estimate/labels/component logic is also immune (no toString key)', () => {
    const items: RawChangeItem[] = [
      rawItem({ field: 'Flagged', fieldtype: 'custom', fieldId: FLAG_FIELD, from: '', to: '' }),
      rawItem({ field: 'labels', fieldId: 'labels' }),
      rawItem({ field: 'Component', fieldId: 'components', from: null, to: '10' }),
      rawItem({ field: 'Story Points', fieldtype: 'custom', fieldId: EST_FIELD }),
    ];
    const n = run(issue().build(), [h(1, T0, ...items)]);
    expect(n.flagEvents).toEqual([{ at: T0, hid: 1, set: false }]);
    expect(n.features.component).toMatchObject({ events: [{ delta: 1 }] });
    expect(n.features.labels).toMatchObject({ events: [] });
  });
});

describe('assignee events & agent identity (EC-24, EC-25)', () => {
  it('records new assignee token, unassign and reassign; skips null→null', () => {
    const n = run(issue().build(), [
      h(1, T0, assigneeChange(null, 'acc-a')),
      h(2, T0 + HOUR, assigneeChange('acc-a', 'acc-b')),
      h(3, T0 + 2 * HOUR, assigneeChange('acc-b', null)),
      h(4, T0 + 3 * HOUR, assigneeChange(null, null)),
    ]);
    expect(n.assigneeEvents.map((e) => [e.toId, e.toIsAgent, e.actor])).toEqual([
      ['t:acc-a', false, 't:acc-1'],
      ['t:acc-b', false, 't:acc-1'],
      [null, false, 't:acc-1'],
    ]);
  });

  it('flags toIsAgent from ctx.agentAccountIds (accountType absent on the changelog item)', () => {
    const ctx = baseCtx({ agentAccountIds: new Set(['agent-1']) });
    const n = run(issue().build(), [h(1, T0, assigneeChange('human', 'agent-1'))], undefined, ctx);
    expect(n.assigneeEvents[0]).toMatchObject({ toIsAgent: true, toId: 't:agent-1' });
  });

  it('flags toIsAgent when the accountId was seen as accountType "app" as a history author', () => {
    const n = run(issue().build(), [
      history(1)
        .at(T0)
        .by('bot-9', 'app')
        .add({ field: 'labels', fieldId: 'labels', toString: 'x' })
        .build(),
      h(2, T0 + HOUR, assigneeChange('human', 'bot-9')),
    ]);
    expect(n.assigneeEvents[0]?.toIsAgent).toBe(true);
  });

  it('...or as a comment author, or as the current assignee', () => {
    const viaComment = run(
      issue().build(),
      [h(1, T0, assigneeChange(null, 'bot-9'))],
      [
        comment('1')
          .at(T0 + 1)
          .by('bot-9', 'app')
          .text('hello')
          .build(),
      ],
    );
    expect(viaComment.assigneeEvents[0]?.toIsAgent).toBe(true);
    const viaAssignee = run(issue().assignee('bot-9', 'app').build(), [
      h(1, T0, assigneeChange(null, 'bot-9')),
    ]);
    expect(viaAssignee.assigneeEvents[0]?.toIsAgent).toBe(true);
  });

  it('is case-insensitive about accountType and ignores "atlassian"/"customer"/missing', () => {
    const n = run(issue().build(), [
      history(1).at(T0).by('bot-1', 'APP').add(assigneeChange(null, 'bot-1')).build(),
      history(2)
        .at(T0 + 1)
        .by('human', 'atlassian')
        .add(assigneeChange(null, 'human'))
        .build(),
      history(3)
        .at(T0 + 2)
        .by('cust', 'customer')
        .add(assigneeChange(null, 'cust'))
        .build(),
      history(4)
        .at(T0 + 3)
        .by('x', null)
        .add(assigneeChange(null, 'x'))
        .build(),
    ]);
    expect(n.assigneeEvents.map((e) => e.toIsAgent)).toEqual([true, false, false, false]);
  });

  it('an assignment whose account id is missing (anonymised user) is still an assignment, to the anonymous token', () => {
    const anonymised: RawChangeItem = {
      field: 'assignee',
      fieldId: 'assignee',
      from: null,
      to: null,
      toString: 'Former user',
    };
    const n = run(issue().build(), [h(1, T0, anonymised)]);
    expect(n.assigneeEvents).toEqual([
      { at: T0, hid: 1, actor: 't:acc-1', toId: 't:~anonymous~', toIsAgent: false },
    ]);
    expect(n.features.assignee_set).toMatchObject({ events: [{ fromSet: false, toSet: true }] });
  });

  it('a deactivated/anonymised author is tolerated', () => {
    const n = run(issue().build(), [history(1).at(T0).noAuthor().assignee(null, 'acc-z').build()]);
    expect(n.assigneeEvents[0]).toMatchObject({ toId: 't:acc-z', toIsAgent: false });
  });
});

describe('comments → CommentSig', () => {
  it('measures questions, maps authorType and agent authorship, drops the text', () => {
    const comments = [
      comment('1')
        .at(T0)
        .by('human', 'atlassian')
        .text('Can you confirm the env? Where is the spec?')
        .build(),
      comment('2')
        .at(T0 + 1)
        .by('bot', 'app')
        .text('Working on it.')
        .build(),
      comment('3')
        .at(T0 + 2)
        .by('cust', 'customer')
        .text('Any update?')
        .build(),
      comment('4')
        .at(T0 + 3)
        .by('x', 'something-else')
        .text('fine')
        .build(),
      comment('5')
        .at(T0 + 4)
        .noAuthor()
        .text('Why?')
        .build(),
    ];
    const n = run(issue().build(), [], comments);
    expect(n.comments).toEqual([
      { at: T0, author: 't:human', authorType: 'atlassian', questions: 2, isAgentAuthor: false },
      { at: T0 + 1, author: 't:bot', authorType: 'app', questions: 0, isAgentAuthor: true },
      { at: T0 + 2, author: 't:cust', authorType: 'customer', questions: 1, isAgentAuthor: false },
      { at: T0 + 3, author: 't:x', authorType: 'unknown', questions: 0, isAgentAuthor: false },
      {
        at: T0 + 4,
        author: 't:~anonymous~',
        authorType: 'unknown',
        questions: 1,
        isAgentAuthor: false,
      },
    ]);
  });

  it('a configured agent account is an agent author even if its accountType is "atlassian"', () => {
    const ctx = baseCtx({ agentAccountIds: new Set(['rovo-1']) });
    const n = run(
      issue().build(),
      [],
      [comment('1').at(T0).by('rovo-1', 'atlassian').text('hi').build()],
      ctx,
    );
    expect(n.comments[0]).toMatchObject({ authorType: 'atlassian', isAgentAuthor: true });
  });

  it('uses fields.comment.comments when no explicit list is given, and the explicit list otherwise (even if empty)', () => {
    const embedded = comment('1').at(T0).by('h').text('Why?').build();
    const raw = issue().comments(embedded).build();
    expect(run(raw).comments).toHaveLength(1);
    expect(run(raw, [], undefined).comments).toHaveLength(1);
    expect(run(raw, [], []).comments).toEqual([]);
    expect(run(issue().field('comment', 'junk').build()).comments).toEqual([]);
    expect(run(issue().field('comment', { comments: 'junk' }).build()).comments).toEqual([]);
  });

  it('restricted/hidden comments are simply absent (EC-18): fewer comments in, fewer signals out', () => {
    const visible = comment('1').at(T0).by('h').text('Why?').build();
    expect(run(issue().build(), [], [visible]).comments).toHaveLength(1);
    expect(run(issue().build(), [], []).comments).toHaveLength(0);
  });

  it('EC-17: ADF nesting, code blocks, quotes and card URLs are stripped before counting; extra lexicon applies', () => {
    const body = adf.doc(
      adf.blockquote(adf.p('did you test?')),
      adf.codeBlock('why is x?'),
      adf.p('see ', adf.inlineCard('https://x.io/?a=b')),
      adf.p('Necesito aclaración.'),
    );
    const c = comment('1').at(T0).by('h').body(body).build();
    expect(run(issue().build(), [], [c]).comments[0]?.questions).toBe(0);
    expect(
      run(issue().build(), [], [c], baseCtx({ extraLexicon: ['aclaración'] })).comments[0]
        ?.questions,
    ).toBe(1);
  });

  it('plain-string / junk bodies are tolerated', () => {
    const cs = [
      comment('1').at(T0).by('h').body('Is this plain?').build(),
      comment('2')
        .at(T0 + 1)
        .by('h')
        .body(null)
        .build(),
      comment('3')
        .at(T0 + 2)
        .by('h')
        .body({ nonsense: true })
        .build(),
      comment('4')
        .at(T0 + 3)
        .by('h')
        .body(12)
        .build(),
    ];
    expect(run(issue().build(), [], cs).comments.map((c) => c.questions)).toEqual([1, 0, 0, 0]);
  });

  it('sorts by (at, numeric id), dedupes ids, skips comments with bad timestamps and non-objects', () => {
    const mk = (id: string, at: number) => comment(id).at(at).by('h').text('Why?').build();
    const n = run(
      issue().build(),
      [],
      [
        mk('10', T0),
        mk('9', T0),
        mk('9', T0), // duplicate
        mk('1', T0 - HOUR),
        { ...mk('2', T0), created: 'garbage' },
        null as unknown as RawComment,
        { id: 'z', created: jiraTime(T0 + 5), body: 'Why?' }, // no author at all
      ],
    );
    expect(n.comments.map((c) => c.at)).toEqual([T0 - HOUR, T0, T0, T0 + 5]);
    expect(n.comments).toHaveLength(4);
  });

  it('caps questions per comment at 5', () => {
    const c = comment('1')
      .at(T0)
      .by('h')
      .text(...Array.from({ length: 9 }, (_, i) => `q${i}?`))
      .build();
    expect(run(issue().build(), [], [c]).comments[0]?.questions).toBe(CONSTANTS.MAX_QUESTIONS);
  });
});

describe('scope & flag events', () => {
  it('description, summary and AC-field changes become scope events with lengths (text discarded)', () => {
    const n = run(issue().build(), [
      h(1, T0, descriptionChange('short', 'a much longer description now')),
      h(2, T0 + 1, summaryChange('Old title', 'New title!')),
      h(3, T0 + 2, acChange(AC_FIELD, null, 'Given a, when b, then c')),
      h(4, T0 + 3, descriptionChange('  padded  ', null)),
    ]);
    expect(n.scopeEvents).toEqual([
      { at: T0, hid: 1, kind: 'description', fromLen: 5, toLen: 29 },
      { at: T0 + 1, hid: 2, kind: 'summary', fromLen: 9, toLen: 10 },
      { at: T0 + 2, hid: 3, kind: 'ac', fromLen: 0, toLen: 23 },
      { at: T0 + 3, hid: 4, kind: 'description', fromLen: 6, toLen: 0 },
    ]);
  });

  it('a changelog that sends ADF as a JSON string is rendered, not measured as JSON syntax', () => {
    const doc = JSON.stringify(adf.doc(adf.p('twelve chars')));
    const n = run(issue().build(), [h(1, T0, descriptionChange(doc, doc))]);
    expect(n.scopeEvents[0]).toMatchObject({ fromLen: 12, toLen: 12 }); // "twelve chars" (trailing newline trimmed)
    const notAdf = '{"type":"doc" this is not valid json';
    expect(
      run(issue().build(), [h(1, T0, descriptionChange(notAdf, '{plain braces}'))]).scopeEvents[0],
    ).toMatchObject({
      fromLen: notAdf.length,
      toLen: '{plain braces}'.length,
    });
  });

  it('AC items are only recognised by the configured AC field id', () => {
    const item = acChange('customfield_99999', null, 'text');
    expect(run(issue().build(), [h(1, T0, item)]).scopeEvents).toEqual([]);
  });

  it('flag events: by name, by flagged field id, set and cleared (EC-26)', () => {
    const byName: RawChangeItem = {
      field: 'Flagged',
      fieldtype: 'custom',
      from: '',
      to: '[10019]',
      toString: 'Impediment',
    };
    const byId: RawChangeItem = {
      field: 'Impediment?',
      fieldtype: 'custom',
      fieldId: FLAG_FIELD,
      to: '[1]',
      toString: 'Impediment',
    };
    const n = run(issue().build(), [
      h(1, T0, byName),
      h(2, T0 + 1, flaggedChange(false)),
      h(3, T0 + 2, byId),
    ]);
    expect(n.flagEvents.map((e) => e.set)).toEqual([true, false, true]);
  });

  it('EC-26: no flag field known and no item named "Flagged" ⇒ no flag events', () => {
    const item: RawChangeItem = {
      field: 'Priority',
      fieldtype: 'custom',
      fieldId: 'customfield_1',
      toString: 'High',
    };
    expect(run(issue().build(), [h(1, T0, item)], undefined, makeContext()).flagEvents).toEqual([]);
  });

  it('custom fields never masquerade as system fields by name ("Status", "Labels", "Parent" custom fields)', () => {
    const impostors: RawChangeItem[] = [
      'Status',
      'Assignee',
      'Resolution',
      'Description',
      'Summary',
      'Labels',
      'Parent',
      'Link',
      'Attachment',
      'Component',
      'Key',
      'project',
    ].map((field) => ({
      field,
      fieldtype: 'custom',
      fieldId: 'customfield_555',
      from: '1',
      to: '2',
      fromString: 'a',
      toString: 'bb',
    }));
    const n = run(issue().build(), [h(1, T0, ...impostors)]);
    expect(n.statusEvents).toEqual([]);
    expect(n.assigneeEvents).toEqual([]);
    expect(n.scopeEvents).toEqual([]);
    expect(n.moved).toBe(false);
    expect(n.features.labels).toMatchObject({ events: [] });
    expect(n.features.parent_link).toBeUndefined();
  });
});

describe('feature timelines (plan/04 §4)', () => {
  it('description_ok / acceptance_criteria current values from ADF (code blocks count toward length) and hasAC', () => {
    const doc = adf.doc(adf.p('Acceptance criteria: works'), adf.codeBlock('x'.repeat(70)));
    const n = run(issue().description(doc).build(), [], undefined, makeContext());
    expect(n.features.description_ok).toMatchObject({ current: { hasAC: true } });
    const tl = n.features.description_ok;
    expect(tl?.kind === 'len' && tl.current.len).toBeGreaterThan(80);
    expect(n.features.acceptance_criteria).toMatchObject({
      kind: 'ac',
      description: { current: { hasAC: true } },
    });
    expect(n.features.acceptance_criteria).not.toHaveProperty('field'); // no AC field configured → no `field` key
  });

  it('LenEvents carry both lengths and both hasAC flags; the AC timeline shares the description timeline', () => {
    const n = run(issue().description('Given x, when y, then z').build(), [
      h(1, T0, descriptionChange('plain text', 'Acceptance Criteria: all of them')),
    ]);
    expect(n.features.description_ok).toMatchObject({
      events: [{ at: T0, hid: 1, fromLen: 10, toLen: 32, fromHasAC: false, toHasAC: true }],
    });
    const ac = n.features.acceptance_criteria;
    expect(ac?.kind === 'ac' && ac.description).toBe(n.features.description_ok);
  });

  it('AC custom field timeline when the field is configured (even if the field is absent on this issue)', () => {
    const present = run(
      issue()
        .field(AC_FIELD, adf.doc(adf.p('must do x')))
        .build(),
      [h(1, T0, acChange(AC_FIELD, null, 'must do x'))],
    );
    expect(present.features.acceptance_criteria).toMatchObject({
      field: { kind: 'len', current: { len: 9 }, events: [{ fromLen: 0, toLen: 9 }] },
    });
    const absent = run(issue().build());
    expect(absent.features.acceptance_criteria).toMatchObject({
      field: { current: { len: 0 }, events: [] },
    });
  });

  it('estimate: undetectable without estimate fields; presence timeline from items; OR across several fields', () => {
    expect(run(issue().build(), [], undefined, makeContext()).features.estimate).toBeUndefined();
    const ctx = baseCtx({ fields: { estimateFieldIds: [EST_FIELD, 'customfield_10099'] } });
    const n = run(
      issue().field(EST_FIELD, 5).build(),
      [
        h(1, T0, estimateChange(EST_FIELD, null, 3)), // set
        h(2, T0 + HOUR, estimateChange('customfield_10099', null, 8)), // other field set: combined state unchanged
        h(3, T0 + 2 * HOUR, estimateChange(EST_FIELD, 3, null)), // first cleared, other still set: unchanged
        h(4, T0 + 3 * HOUR, estimateChange('customfield_10099', 8, null)), // all cleared
        h(5, T0 + 4 * HOUR, estimateChange(EST_FIELD, null, 5)), // set again
      ],
      undefined,
      ctx,
    );
    expect(n.features.estimate).toEqual({
      kind: 'presence',
      current: true,
      events: [
        { at: T0, hid: 1, fromSet: false, toSet: true },
        { at: T0 + 3 * HOUR, hid: 4, fromSet: true, toSet: false },
        { at: T0 + 4 * HOUR, hid: 5, fromSet: false, toSet: true },
      ],
    });
  });

  it('estimate current: 0 points is SET; empty string / NaN / null are not', () => {
    const f = (v: unknown) => run(issue().field(EST_FIELD, v).build()).features.estimate;
    expect(f(0)).toMatchObject({ current: true });
    expect(f(null)).toMatchObject({ current: false });
    expect(f('')).toMatchObject({ current: false });
    expect(f('  ')).toMatchObject({ current: false });
    expect(f(Number.NaN)).toMatchObject({ current: false });
    expect(f({ value: 1 })).toMatchObject({ current: true });
    expect(run(issue().build()).features.estimate).toMatchObject({ current: false }); // absent key
  });

  it('assignee_set presence: set/unset/replace; replacement (set→set) is not a presence event', () => {
    const n = run(issue().assignee('acc-b').build(), [
      h(1, T0, assigneeChange(null, 'acc-a')),
      h(2, T0 + HOUR, assigneeChange('acc-a', 'acc-b')),
      h(3, T0 + 2 * HOUR, assigneeChange('acc-b', null)),
      h(4, T0 + 3 * HOUR, assigneeChange(null, 'acc-b')),
    ]);
    expect(n.features.assignee_set).toEqual({
      kind: 'presence',
      current: true,
      events: [
        { at: T0, hid: 1, fromSet: false, toSet: true },
        { at: T0 + 2 * HOUR, hid: 3, fromSet: true, toSet: false },
        { at: T0 + 3 * HOUR, hid: 4, fromSet: false, toSet: true },
      ],
    });
    expect(run(issue().build()).features.assignee_set).toMatchObject({ current: false });
    expect(run(issue().field('assignee', 'junk').build()).features.assignee_set).toMatchObject({
      current: false,
    });
  });

  it('count features: +1 on add, -1 on remove, 0 on replacement (replacements are not stored)', () => {
    const replace: RawChangeItem = {
      field: 'Component',
      fieldId: 'components',
      from: '1',
      fromString: 'A',
      to: '2',
      toString: 'B',
    };
    const n = run(
      issue().components(['Backend']).fixVersions(['1.0', '1.1']).links(1).attachments(2).build(),
      [
        h(
          1,
          T0,
          componentChange('add', 'Backend'),
          fixVersionChange('add', '1.0'),
          linkChange('add', 'PROJ-2'),
          attachmentChange('add', 'a.png'),
        ),
        h(
          2,
          T0 + HOUR,
          fixVersionChange('add', '1.1'),
          attachmentChange('add', 'b.png'),
          componentChange('add', 'Tmp'),
        ),
        h(
          3,
          T0 + 2 * HOUR,
          componentChange('remove', 'Tmp'),
          replace,
          linkChange('add', 'PROJ-3'),
          linkChange('remove', 'PROJ-3'),
        ),
      ],
    );
    const deltas = (tl: unknown): number[] =>
      (tl as { events: { delta: number }[] }).events.map((e) => e.delta);
    expect(deltas(n.features.component)).toEqual([1, 1, -1]);
    expect(deltas(n.features.fix_version)).toEqual([1, 1]);
    expect(deltas(n.features.issue_links)).toEqual([1, 1, -1]);
    expect(deltas(n.features.attachment)).toEqual([1, 1]);
    expect(n.features.component).toMatchObject({ current: 1 });
    expect(n.features.fix_version).toMatchObject({ current: 2 });
  });

  it('labels delta = token count(toString) − token count(fromString)', () => {
    const n = run(issue().labels(['a', 'b']).build(), [
      h(1, T0, labelsChange([], ['a'])),
      h(2, T0 + 1, labelsChange(['a'], ['a', 'b', 'c'])),
      h(3, T0 + 2, labelsChange(['a', 'b', 'c'], ['x', 'y'])), // net −1
      h(4, T0 + 3, labelsChange(['x', 'y'], ['y', 'x'])), // reorder: 0 → dropped
      h(5, T0 + 4, {
        field: 'labels',
        fieldId: 'labels',
        fromString: '  spaced   out  ',
        toString: '',
      }), // −2
    ]);
    expect(n.features.labels).toEqual({
      kind: 'count',
      current: 2,
      events: [
        { at: T0, hid: 1, delta: 1 },
        { at: T0 + 1, hid: 2, delta: 2 },
        { at: T0 + 2, hid: 3, delta: -1 },
        { at: T0 + 4, hid: 5, delta: -2 },
      ],
    });
  });

  it('EC-14: components / fix versions are undetectable when the field is absent AND never touched; labels/links/attachments always detectable', () => {
    const n = run(
      issue()
        .without('components')
        .without('fixVersions')
        .without('labels')
        .without('issuelinks')
        .without('attachment')
        .build(),
    );
    expect(n.features.component).toBeUndefined();
    expect(n.features.fix_version).toBeUndefined();
    expect(n.features.labels).toMatchObject({ current: 0 });
    expect(n.features.issue_links).toMatchObject({ current: 0 });
    expect(n.features.attachment).toMatchObject({ current: 0 });
    expect(n.features.description_ok).toBeDefined();
    expect(n.features.acceptance_criteria).toBeDefined();
    expect(n.features.assignee_set).toBeDefined();
    // events prove the field exists for this issue
    const touched = run(issue().without('components').build(), [
      h(1, T0, componentChange('add', 'X')),
    ]);
    expect(touched.features.component).toMatchObject({ current: 0, events: [{ delta: 1 }] });
    expect(run(issue().field('components', null).build()).features.component).toBeUndefined();
  });

  it('parent_link: detectable iff current parent set OR any parent/epic-link event; recognises all spellings', () => {
    expect(run(issue().build()).features.parent_link).toBeUndefined();
    expect(run(issue().parent('PROJ-9').build()).features.parent_link).toMatchObject({
      current: true,
    });
    expect(run(issue().field(EPIC_FIELD, 'PROJ-9').build()).features.parent_link).toMatchObject({
      current: true,
    });
    for (const item of [
      parentChange(null, 'PROJ-1', 'Parent'),
      parentChange(null, 'PROJ-1', 'IssueParentAssociation'),
      parentChange(null, 'PROJ-1', 'Epic Link'),
      { field: 'Parent Link', fieldId: EPIC_FIELD, to: '5' } as RawChangeItem, // by configured id
      { field: 'x', fieldId: 'parent', to: '5' } as RawChangeItem,
    ]) {
      const n = run(issue().build(), [h(1, T0, item)]);
      expect(n.features.parent_link, JSON.stringify(item)).toMatchObject({
        current: false,
        events: [{ fromSet: false, toSet: true }],
      });
    }
  });

  it('parent_link: Epic Link → Parent migration in one history stays "set" (OR over fields)', () => {
    const n = run(issue().parent('PROJ-1').build(), [
      h(1, T0, parentChange(null, 'PROJ-1', 'Epic Link', EPIC_FIELD)),
      h(
        2,
        T0 + HOUR,
        parentChange('PROJ-1', null, 'Epic Link', EPIC_FIELD),
        parentChange(null, 'PROJ-1', 'Parent', 'parent'),
      ),
      h(3, T0 + 2 * HOUR, parentChange('PROJ-1', null, 'Parent', 'parent')),
    ]);
    expect(n.features.parent_link).toEqual({
      kind: 'presence',
      current: true,
      events: [
        { at: T0, hid: 1, fromSet: false, toSet: true },
        { at: T0 + 2 * HOUR, hid: 3, fromSet: true, toSet: false },
      ],
    });
  });

  it('no feature timeline contains anything but numbers/booleans/kinds', () => {
    const n = run(
      issue()
        .description('secret words here')
        .labels(['top-secret'])
        .components(['Confidential'])
        .build(),
      [
        h(
          1,
          T0,
          descriptionChange('secret', 'secret words here'),
          labelsChange([], ['top-secret']),
          componentChange('add', 'Confidential'),
        ),
      ],
    );
    expect(JSON.stringify(n.features)).not.toMatch(/secret|Confidential/i);
  });
});

describe('EC-05 moved issues', () => {
  const moveHistory = (id: number, at: number, ...rest: RawChangeItem[]): RawHistory =>
    history(id)
      .at(at)
      .by('acc-1')
      .add(...moveChanges('OLD-1', 'PROJ-1'), ...rest)
      .build();

  it('drops status/assignee/scope/flag events at or before the move; initial status = to-id of the last dropped status event', () => {
    const n = run(issue().status('30').build(), [
      h(
        1,
        T0,
        statusChange('1', '2'),
        assigneeChange(null, 'a'),
        descriptionChange('a', 'bb'),
        flaggedChange(true),
      ),
      h(2, T0 + HOUR, statusChange('2', '3')),
      moveHistory(
        3,
        T0 + 2 * HOUR,
        statusChange('3', '20'),
        assigneeChange('a', 'b'),
        summaryChange('x', 'y'),
      ),
      h(4, T0 + 3 * HOUR, statusChange('20', '30'), assigneeChange('b', 'c'), flaggedChange(true)),
    ]);
    expect(n.moved).toBe(true);
    expect(n.statusEvents.map((e) => [e.fromId, e.toId])).toEqual([['20', '30']]);
    expect(n.initialStatusId).toBe('20'); // to-id of the last dropped status event
    expect(n.assigneeEvents.map((e) => e.toId)).toEqual(['t:c']);
    expect(n.scopeEvents).toEqual([]);
    expect(n.flagEvents).toHaveLength(1);
    expect(n.flagEvents[0]?.at).toBe(T0 + 3 * HOUR);
  });

  it('a project change alone also counts (no Key item); a move with no status item keeps the first kept event from-id', () => {
    const projectOnly: RawChangeItem = {
      field: 'project',
      fieldtype: 'jira',
      fieldId: 'project',
      fromString: 'A',
      toString: 'B',
    };
    const n = run(issue().status('5').build(), [
      h(1, T0, statusChange('1', '2')),
      h(2, T0 + HOUR, projectOnly),
      h(3, T0 + 2 * HOUR, statusChange('2', '5')),
    ]);
    expect(n.moved).toBe(true);
    expect(n.statusEvents.map((e) => e.toId)).toEqual(['5']);
    expect(n.initialStatusId).toBe('2'); // dropped status event exists (to-id '2')
    const noStatusBefore = run(issue().status('5').build(), [
      h(2, T0 + HOUR, projectOnly),
      h(3, T0 + 2 * HOUR, statusChange('2', '5')),
    ]);
    expect(noStatusBefore.initialStatusId).toBe('2'); // first kept event's from-id
    const nothingElse = run(issue().status('5').build(), [h(2, T0 + HOUR, projectOnly)]);
    expect(nothingElse.initialStatusId).toBe('5'); // current status
  });

  it('events at exactly the move time are dropped; later ones kept; the LAST move wins; features/comments are untouched', () => {
    const n = run(
      issue().status('9').build(),
      [
        moveHistory(1, T0, statusChange('1', '2')),
        h(2, T0, statusChange('2', '3')), // same `at`, later hid: still ≤ move → dropped
        moveHistory(3, T0 + HOUR, statusChange('3', '4')),
        h(4, T0 + 2 * HOUR, statusChange('4', '9'), componentChange('add', 'X')),
      ],
      [
        comment('1')
          .at(T0 - HOUR)
          .by('h')
          .text('Why?')
          .build(),
      ],
    );
    expect(n.statusEvents.map((e) => e.toId)).toEqual(['9']);
    expect(n.initialStatusId).toBe('4');
    expect(n.comments).toHaveLength(1); // pre-move comments are kept
    expect(n.features.component).toMatchObject({ events: [{ delta: 1 }] });
  });

  it('a non-moved issue is `moved=false`', () => {
    expect(run(issue().build(), [h(1, T0, statusChange('1', '2'))]).moved).toBe(false);
  });
});

describe('EC-16 truncation', () => {
  const many = (count: number): RawHistory[] =>
    Array.from({ length: count }, (_, i) =>
      h(i + 1, T0 + i * 1000, statusChange(String(i), String(i + 1))),
    );

  it('exactly MAX_HISTORIES is not truncated', () => {
    const n = run(issue().status('1000').build(), many(CONSTANTS.MAX_HISTORIES));
    expect(n.truncated).toBe(false);
    expect(n.statusEvents).toHaveLength(1000);
    expect(n.initialStatusId).toBe('0');
  });

  it('> MAX_HISTORIES processes the newest 1000 by (at, hid), sets truncated, and anchors initialStatusId to the first processed event', () => {
    const histories = many(1200);
    const n = run(issue().status('1200').build(), [...histories].reverse()); // order of arrival does not matter
    expect(n.truncated).toBe(true);
    expect(n.statusEvents).toHaveLength(1000);
    expect(n.statusEvents[0]?.toId).toBe('201');
    expect(n.statusEvents[999]?.toId).toBe('1200');
    expect(n.initialStatusId).toBe('200');
    expect(isSortedEvents(n.statusEvents)).toBe(true);
  });

  it('truncation with no status events among the newest falls back to the current status', () => {
    const histories: RawHistory[] = [
      h(1, T0, statusChange('1', '2')),
      ...Array.from({ length: 1000 }, (_, i) =>
        h(i + 2, T0 + (i + 1) * 1000, summaryChange('a', 'b')),
      ),
    ];
    const n = run(issue().status('2').build(), histories);
    expect(n.truncated).toBe(true);
    expect(n.statusEvents).toEqual([]);
    expect(n.initialStatusId).toBe('2');
  });

  it('truncation keeps feature reconstruction consistent: counts include only retained deltas', () => {
    const histories = [
      h(1, T0, componentChange('add', 'old')), // will be truncated away
      ...Array.from({ length: 1000 }, (_, i) =>
        h(i + 2, T0 + (i + 1) * 1000, summaryChange('a', 'b')),
      ),
    ];
    const n = run(issue().components(['old']).build(), histories);
    expect(n.features.component).toMatchObject({ current: 1, events: [] });
  });

  it('agent identities seen only in truncated-away histories are still known', () => {
    const histories = [
      history(1).at(T0).by('bot-old', 'app').add(summaryChange('a', 'b')).build(),
      ...Array.from({ length: 1000 }, (_, i) =>
        h(i + 2, T0 + (i + 1) * 1000, summaryChange('a', 'b')),
      ),
      h(2000, T0 + 2_000_000, assigneeChange(null, 'bot-old')),
    ];
    const n = run(issue().build(), histories);
    expect(n.truncated).toBe(true);
    expect(n.assigneeEvents[0]?.toIsAgent).toBe(true);
  });

  it('resolution tracking only looks at processed histories', () => {
    const histories = [
      h(1, T0, resolutionChange(null, 'Obsolete')), // truncated away
      ...Array.from({ length: 1000 }, (_, i) =>
        h(i + 2, T0 + (i + 1) * 1000, statusChange(String(i), String(i + 1))),
      ),
    ];
    const n = run(issue().resolution('Done').build(), histories);
    expect(n.statusEvents[0]?.resolutionAfter).toBe('Done'); // = current, since no processed resolution event
  });
});

describe('malformed input never throws', () => {
  it('tolerates junk histories, items and comments', () => {
    const histories = [
      null,
      undefined,
      42,
      'x',
      [],
      {},
      { id: '1' },
      { id: '2', created: jiraTime(T0), items: null },
      { id: '3', created: jiraTime(T0), items: 'nope' },
      {
        id: '4',
        created: jiraTime(T0),
        items: [null, 1, 'x', [], {}, { field: 7, fieldId: {}, from: {}, to: [] }],
      },
      { id: '5', created: jiraTime(T0), author: 'str', items: [statusChange('1', '2')] },
      {
        id: '6',
        created: jiraTime(T0 + 1),
        author: { accountId: 5, accountType: {} },
        items: [statusChange('2', '3')],
      },
    ] as unknown as RawHistory[];
    const n = run(issue().build(), histories, [
      null,
      7,
      { created: 5 },
      { created: jiraTime(T0), body: { type: 7 } },
    ] as unknown as RawComment[]);
    expect(n.statusEvents.map((e) => e.toId)).toEqual(['2', '3']);
    expect(n.comments).toHaveLength(1);
  });

  it('histories / comments given as non-arrays are treated as empty', () => {
    const n = normalizeIssue(
      issue().build(),
      'junk' as unknown as RawHistory[],
      5 as unknown as RawComment[],
      baseCtx(),
    );
    expect(n.statusEvents).toEqual([]);
    expect(n.comments).toEqual([]);
  });

  it('output of a messy issue is JSON round-trippable', () => {
    const n = run(
      issue().build(),
      [h(1, T0, statusChange('1', '2'), assigneeChange(null, 'a'), labelsChange([], ['x']))],
      [comment('1').at(T0).by('h').text('Why?').build()],
    );
    expect(JSON.parse(JSON.stringify(n))).toEqual(n);
  });
});
