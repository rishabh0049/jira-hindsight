import { describe, expect, it } from 'vitest';
import {
  FIELD_IDS,
  JiraWorld,
  STATUS_IDS,
  adf,
  adfToText,
  formatIsoZ,
  formatJiraTime,
  parseJiraTime,
  parseJql,
  questionText,
  statementText,
} from '@tests/support/fakes';

const T0 = Date.UTC(2026, 5, 1, 9);
const H = 3_600_000;

describe('time + ADF helpers', () => {
  it('formats and parses Jira timestamps', () => {
    const ms = Date.UTC(2026, 0, 5, 10, 15, 30, 123);
    expect(formatJiraTime(ms)).toBe('2026-01-05T10:15:30.123+0000');
    expect(formatJiraTime(ms, 330)).toBe('2026-01-05T15:45:30.123+0530');
    expect(formatJiraTime(ms, -480)).toBe('2026-01-05T02:15:30.123-0800');
    expect(formatIsoZ(ms)).toBe('2026-01-05T10:15:30.123Z');
    for (const s of [
      '2026-01-05T10:15:30.123+0000',
      '2026-01-05T15:45:30.123+05:30',
      '2026-01-05T10:15:30.123Z',
      '2026-01-05T02:15:30.123-0800',
    ])
      expect(parseJiraTime(s)).toBe(ms);
    expect(parseJiraTime('2026-01-05T10:15:30Z')).toBe(ms - 123);
    expect(parseJiraTime('nonsense')).toBeUndefined();
    expect(parseJiraTime('2026-13-45T99:99:99Z')).toBeUndefined();
  });

  it('builds ADF and renders text', () => {
    const doc = adf.fromText('Hello?\nworld\n\n```\ncode ?\n```\n> quoted ?');
    expect(doc.content.map((n) => n.type)).toEqual(['paragraph', 'codeBlock', 'blockquote']);
    const rich = adf.doc(
      adf.heading(2, 'H'),
      adf.paragraph([
        adf.text('a '),
        adf.mention('id', 'Bob'),
        adf.hardBreak(),
        adf.code('x'),
        adf.inlineCard('https://x'),
      ]),
      adf.bulletList('one', 'two'),
      adf.codeBlock('', 'ts'),
      adf.paragraph(''),
    );
    expect(adfToText(rich)).toContain('one\ntwo');
    expect(adfToText(rich)).toContain('@Bob');
    expect(adfToText(null)).toBe('');
    expect(adfToText('s')).toBe('s');
    expect((questionText(3).match(/\?/g) ?? []).length).toBe(3);
    expect(statementText(2)).not.toContain('?');
  });
});

describe('JQL parser', () => {
  const issue = (w: JiraWorld) => w.createIssue({ type: 'Story', status: 'In Progress', at: T0 });
  const ctx = (w: JiraWorld, now = T0 + 24 * H) => ({
    now,
    status: (id: string) => w.statuses.get(id),
  });

  it('evaluates the supported subset', () => {
    const w = new JiraWorld();
    const i = issue(w);
    const m = (jql: string, now?: number) => {
      const p = parseJql(jql);
      if (!p.ok) throw new Error(p.message);
      return p.value.matches(i, ctx(w, now));
    };
    expect(
      m('project = "PK" AND issuetype in ("Story","Task") AND updated >= -90d ORDER BY id ASC'),
    ).toBe(true);
    expect(m('project = pk and issuetype = Bug')).toBe(false);
    expect(m('project in (A, PK)')).toBe(true);
    expect(m('project != PK')).toBe(false);
    expect(m('issuetype not in (Bug)')).toBe(true);
    expect(m('updated >= -6h')).toBe(false);
    expect(m('updated >= -2d')).toBe(true);
    expect(m('created < -1h')).toBe(true);
    expect(m('updated >= "2026-06-01 09:00"')).toBe(true);
    expect(m('updated > "2026/06/01"')).toBe(true);
    expect(m('updated = "2026-06-01 09:00"')).toBe(true);
    expect(m('updated <= "2026-05-31"')).toBe(false);
    expect(m('status = "In Progress"')).toBe(true);
    expect(m(`status in (${STATUS_IDS.inProgress})`)).toBe(true);
    expect(m('statusCategory = "In Progress"')).toBe(true);
    expect(m('statusCategory = Done')).toBe(false);
    expect(m(`id in (${i.id}, 1)`)).toBe(true);
    expect(m('id = 5')).toBe(false);
    expect(m(`key in (${i.key})`)).toBe(true);
    expect(m('')).toBe(true);
    expect(m('issuetype = "A and B (x)"')).toBe(false);
    const p = parseJql('project in (PK, XY) AND issuetype = Story');
    expect(p.ok && p.value.projectKeys).toEqual(['PK', 'XY']);
  });

  it('parses ORDER BY and rejects unsupported input', () => {
    const o = (j: string) => {
      const p = parseJql(j);
      return p.ok ? p.value.order : p.message;
    };
    expect(o('project = PK ORDER BY created desc')).toEqual({ field: 'created', dir: 'desc' });
    expect(o('project = PK')).toEqual({ field: 'id', dir: 'asc' });
    for (const bad of [
      'project = PK ORDER BY summary',
      'project = PK ORDER BY id ORDER BY key',
      'foo = 1',
      'garbage',
      'project in PK',
      'issuetype > 3',
      'updated in (1)',
      'updated ~ 3d',
      'updated >= banana',
    ]) {
      expect(parseJql(bad).ok, bad).toBe(false);
    }
  });
});

describe('JiraWorld mutators', () => {
  it('records Jira-shaped histories with increasing numeric ids', () => {
    const w = new JiraWorld();
    const { alice, bob } = w.people;
    const i = w.createIssue({ at: T0, assignee: alice });
    w.transition(i.id, 'In Progress', T0 + H, alice);
    const done = w.transition(i.id, 'Done', T0 + 2 * H, alice);
    expect(done.items.map((x) => x.fieldId)).toEqual(['resolution', 'status']);
    expect(done.items[0]).toMatchObject({ to: '10000', toString: 'Done', from: null });
    const reopen = w.transition(i.id, 'In Progress', T0 + 3 * H, bob);
    expect(reopen.items[0]).toMatchObject({
      from: '10000',
      fromString: 'Done',
      to: null,
      toString: null,
    });
    expect(i.resolution).toBeNull();
    w.transition(i.id, 'Done', T0 + 4 * H, bob, { resolution: "Won't Do" });
    expect(i.resolution).toBe("Won't Do");
    w.transition(i.id, 'To Do', T0 + 5 * H, bob);
    w.transition(i.id, 'Done', T0 + 6 * H, bob, { resolution: null });
    expect(i.resolution).toBeNull();
    const raw = w.rawHistories(i);
    const ids = raw.map((h) => Number(h.id));
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(new Set(ids).size).toBe(ids.length);
    expect(raw[0]?.created).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}\+0000$/);
    expect(raw[0]?.author).toMatchObject({ accountId: alice.accountId, accountType: 'atlassian' });
  });

  it('covers every field helper', () => {
    const w = new JiraWorld();
    const { alice, bob, agent } = w.people;
    const epic = w.createIssue({ type: 'Epic', at: T0 });
    const i = w.createIssue({ at: T0, description: 'orig' });
    let t = T0;
    const next = () => (t += H);
    w.assign(i.id, agent, next(), alice);
    w.assign(i.id, null, next(), alice);
    w.editDescription(i.id, 'new description', next(), bob);
    w.editDescription(i.id, '', next(), bob);
    w.editSummary(i.id, 'sum', next(), bob);
    w.editAcceptanceCriteria(i.id, 'AC', next(), bob);
    w.setStoryPoints(i.id, 5, next(), bob);
    w.setStoryPoints(i.id, null, next(), bob);
    w.setOriginalEstimate(i.id, 3600, next(), bob);
    w.addComponent(i.id, 'Backend', next(), bob);
    w.removeComponent(i.id, 'Backend', next(), bob);
    w.addFixVersion(i.id, '1.0', next(), bob);
    w.addLabel(i.id, 'a', next(), bob);
    w.addLabel(i.id, 'b', next(), bob);
    w.removeLabel(i.id, 'a', next(), bob);
    w.removeLabel(i.id, 'b', next(), bob);
    w.addLink(i.id, epic.key, next(), bob);
    w.addAttachment(i.id, 'f.png', next(), bob);
    w.setParent(i.id, epic.key, next(), bob);
    w.setParent(i.id, null, next(), bob, 'epicLink');
    w.flag(i.id, next(), bob);
    expect(i.flagged).toBe(true);
    const on = i.histories.at(-1)?.items[0];
    expect(on).toMatchObject({ fieldId: FIELD_IDS.flagged, to: '[10019]', toString: 'Impediment' });
    w.flag(i.id, next(), bob, false);
    expect(i.histories.at(-1)?.items[0]).toMatchObject({ to: null });
    const w2 = new JiraWorld({ flagClearStyle: 'empty' });
    const j = w2.createIssue({ at: T0 });
    w2.flag(j.id, T0 + 1, w2.people.bob, true);
    w2.flag(j.id, T0 + 2, w2.people.bob, false);
    expect(j.histories.at(-1)?.items[0]).toMatchObject({ to: '', toString: '' });
    expect(i.storyPoints).toBeNull();
    expect(i.labels).toEqual([]);
    expect(i.attachments).toEqual(['f.png']);
    expect(i.parentKey).toBeNull();
  });

  it('guards against scenario mistakes', () => {
    const w = new JiraWorld({ strictWorkflow: true });
    const { alice } = w.people;
    const i = w.createIssue({ at: T0 });
    w.setWorkflow('PK', { [STATUS_IDS.todo]: [STATUS_IDS.inProgress] });
    expect(w.allowedTransitions(i.id)).toEqual([STATUS_IDS.inProgress]);
    expect(() => w.transition(i.id, 'Done', T0 + 1, alice)).toThrow(/not allowed/);
    w.transition(i.id, 'In Progress', T0 + H, alice);
    w.setWorkflow('PK', null);
    expect(() => w.transition(i.id, 'To Do', T0, alice)).toThrow(/backdated/);
    expect(() => w.comment(i.id, { at: T0 - 1, author: alice, text: 'x' })).toThrow(/predates/);
    w.comment(i.id, { at: T0 + H, author: alice, text: 'x' });
    expect(() => w.comment(i.id, { at: T0 + 1, author: alice, text: 'y' })).toThrow(/backdated/);
    expect(() => w.transition('nope', 'Done', T0, alice)).toThrow(/unknown issue/);
    expect(() => w.transition(i.id, 'Nope', T0 + 2 * H, alice)).toThrow(/unknown status/);
    expect(() => w.createIssue({ project: 'ZZ' })).toThrow(/unknown project/);
    expect(() => w.addProject('PK')).toThrow(/exists/);
    expect(w.allowedTransitions(i.id)).toContain(STATUS_IDS.done);
    expect(() => new JiraWorld({ projects: [] }).createIssue()).toThrow(/no projects/);
  });

  it('bulkMove stays inside the 60 s bulk window; raw histories model edge cases', () => {
    const w = new JiraWorld();
    const { carol } = w.people;
    const ids = Array.from({ length: 25 }, () => w.createIssue({ at: T0 }).id);
    const hs = w.bulkMove(carol, ids, 'Done', T0 + H);
    expect(hs.at(-1)!.at - hs[0]!.at).toBeLessThan(60_000);
    const i = w.issue(ids[0]!)!;
    w.addRawHistory(i.id, { at: T0 + 2 * H, author: null, items: [], style: 'iso-z' });
    w.addRawHistory(i.id, { at: T0 + 3 * H, author: w.people.bob, items: [], omitAuthor: true });
    const raw = w.rawHistories(i);
    expect(raw[1]?.created).toBe(formatIsoZ(T0 + 2 * H));
    expect(raw[1]?.author).toBeNull();
    expect('author' in (raw[2] ?? {})).toBe(false);
  });

  it('permission model and issue-level security', () => {
    const w = new JiraWorld({ projects: [{ key: 'PK' }, { key: 'AB' }] });
    const { alice, bob, erin, carol } = w.people;
    const hidden = w.createIssue({ at: T0, restrictedTo: [alice.accountId] });
    const open = w.createIssue({ project: 'AB', at: T0 });
    expect(w.canSee(hidden, alice.accountId)).toBe(true);
    expect(w.canSee(hidden, bob.accountId)).toBe(false);
    expect(w.canSee(open, erin.accountId)).toBe(false);
    expect(w.canSee(open, null)).toBe(false);
    w.setPermissions('anonymous', { browse: ['AB'] });
    expect(w.canSee(open, null)).toBe(true);
    expect(w.canSee(hidden, null)).toBe(false);
    w.setPermissions(erin, { browse: ['AB'], admin: ['AB'] });
    expect(w.canAdmin(erin.accountId, 'AB')).toBe(true);
    expect(w.canAdmin(bob.accountId, 'AB')).toBe(false);
    w.restrictIssue(hidden.id, null);
    expect(w.canSee(hidden, bob.accountId)).toBe(true);
    const dana = w.addUser('dana', 'Dana Dev');
    expect(w.canBrowse(dana.accountId, 'PK')).toBe(true);
    expect(w.actor(carol.accountId)).toBe(carol);
    expect(w.actor(null)).toBeUndefined();
    w.deleteIssue(open.id);
    expect(w.issue(open.key)).toBeUndefined();
    expect(w.issuesIn('AB')).toEqual([]);
  });

  it('serves fields selectively and survives JSON round trips', () => {
    const w = new JiraWorld();
    const { alice } = w.people;
    const epic = w.createIssue({ type: 'Epic', at: T0 });
    const i = w.createIssue({
      at: T0,
      description: 'd',
      acceptanceCriteria: 'ac',
      storyPoints: 3,
      parent: epic.key,
      components: ['X'],
      fixVersions: ['1'],
      labels: ['l'],
      links: [epic.key],
      attachments: ['a'],
      flagged: true,
      assignee: alice,
    });
    for (let k = 0; k < 3; k += 1)
      w.comment(i.id, { at: T0 + k, author: alice, text: `c${String(k)}` });
    const some = w.rawIssue(i, ['status', 'nonsense'], 2);
    expect(Object.keys(some.fields)).toEqual(['status']);
    const all = w.rawIssue(i, ['*all'], 2);
    expect(all.fields.comment).toMatchObject({ total: 3 });
    expect(all.fields.comment?.comments).toHaveLength(2);
    expect(all.fields.parent).toBeDefined();
    expect(w.rawIssue(epic, ['*all']).fields.parent).toBeUndefined();
    expect(all.fields[FIELD_IDS.acceptanceCriteria]).toMatchObject({ type: 'doc' });
    const s = new JiraWorld({ acFormat: 'string' });
    const j = s.createIssue({ acceptanceCriteria: 'ac' });
    expect(s.rawIssue(j, [FIELD_IDS.acceptanceCriteria]).fields[FIELD_IDS.acceptanceCriteria]).toBe(
      'ac',
    );
    const noAc = new JiraWorld({ acceptanceCriteriaField: false });
    expect(noAc.fields.some((f) => f.id === FIELD_IDS.acceptanceCriteria)).toBe(false);
    expect(
      noAc.rawIssue(noAc.createIssue({ acceptanceCriteria: 'x' }), ['*all']).fields[
        FIELD_IDS.acceptanceCriteria
      ],
    ).toBeUndefined();
    noAc.removeField('summary');
    w.addStatus('99', 'Custom', 'new');
    const clone = w.clone();
    expect(clone.toJSON()).toEqual(w.toJSON());
    clone.transition(i.id, 'Done', T0 + 5 * H, alice);
    expect(i.statusId).not.toBe(STATUS_IDS.done);
    expect(w.rawUser('unknown-id')).toEqual({ accountId: 'unknown-id', accountType: 'atlassian' });
    expect(w.rawUser(null)).toBeNull();
    const pii = w.piiStrings();
    expect(pii).toContain('Alice Wonderland');
    expect(pii).toContain(alice.emailAddress);
  });
});

describe('JiraWorld.generate', () => {
  const gen = (seed: number, issues = 300) => {
    const w = new JiraWorld();
    const summary = w.generate({ seed, issues });
    return { w, summary };
  };

  it('is deterministic per seed', () => {
    const a = gen(11).w.toJSON();
    expect(JSON.stringify(gen(11).w.toJSON())).toBe(JSON.stringify(a));
    expect(JSON.stringify(gen(12).w.toJSON())).not.toBe(JSON.stringify(a));
  });

  it('produces coherent, time-ordered, realistic activity', () => {
    const { w, summary } = gen(5, 450);
    expect(summary.issues).toBe(450);
    expect(summary.ids).toHaveLength(450);
    const all = w.issues.flatMap((i) => i.histories);
    const byId = [...all].sort((a, b) => Number(a.id) - Number(b.id));
    for (let k = 1; k < byId.length; k += 1)
      expect(byId[k]!.at).toBeGreaterThanOrEqual(byId[k - 1]!.at);
    for (const i of w.issues) {
      expect(i.created).toBeLessThanOrEqual(w.now);
      for (const h of i.histories) expect(h.at).toBeLessThanOrEqual(w.now);
      expect(i.histories.every((h, k) => k === 0 || h.at >= i.histories[k - 1]!.at)).toBe(true);
    }
    const p = summary.planted;
    for (const k of [
      'bounce',
      'reopen',
      'clarify',
      'scope',
      'reassign',
      'blocked',
      'agentHandoffs',
      'customerComments',
      'noiseComments',
    ] as const)
      expect(p[k], k).toBeGreaterThan(0);
    const forward = all.filter((h) => h.items.some((x) => x.fieldId === 'status')).length;
    expect(p.bounce + p.clarify + p.scope + p.blocked + p.reopen).toBeLessThan(forward * 0.6);
    // bulk episodes: >= 20 issues moved by one actor within 60 s
    expect(summary.bulkIssueIds.length).toBeGreaterThanOrEqual(20);
    const bulk = summary.bulkIssueIds
      .map((id) => w.issue(id)!.histories.at(-1)!)
      .sort((a, b) => a.at - b.at);
    for (let k = 0; k + 24 <= bulk.length; k += 24) {
      const ep = bulk.slice(k, k + 24);
      expect(new Set(ep.map((h) => h.actorId)).size).toBe(1);
      expect(Math.max(...ep.map((h) => h.at)) - Math.min(...ep.map((h) => h.at))).toBeLessThan(
        60_000,
      );
    }
    // agent handoffs use the app-type actor
    expect(
      all.some((h) =>
        h.items.some((x) => x.fieldId === 'assignee' && x.to === w.people.agent.accountId),
      ),
    ).toBe(true);
    expect(w.rawComments(w.issues.find((i) => i.comments.length > 0)!)[0]?.created).toMatch(
      /\+0000$/,
    );
  });

  it('handles tiny/short-span inputs and custom rates', () => {
    const w = new JiraWorld({ tzOffsetMinutes: 60 });
    expect(w.generate({ seed: 1, issues: 0 }).issues).toBe(0);
    const s = w.generate({
      seed: 1,
      issues: 30,
      spanDays: 5,
      rates: { clarify: 0.9 },
      agentShare: 0,
      noAcRiskMultiplier: 1,
      bulkEpisodes: 3,
      epicShare: 0,
    });
    expect(s.issues).toBe(30);
    expect(s.bulkIssueIds).toEqual([]);
    expect(w.issues[0]?.histories.length).toBeGreaterThan(-1);
    expect(w.formatTime(Date.UTC(2026, 0, 1))).toMatch(/\+0100$/);
    expect(() => new JiraWorld({ projects: [] }).generate({ seed: 1, issues: 1 })).toThrow(
      /no projects/,
    );
  });
});
