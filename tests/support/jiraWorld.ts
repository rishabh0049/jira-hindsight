/**
 * `JiraWorld` — a mutable, seeded, in-memory model of a Jira Cloud site: projects, statuses, workflows, a field
 * catalogue, issues with Jira-shaped changelogs (`RawHistory`), ADF comments, people (humans, an `app` agent,
 * customers) and a per-user permission model. `FakeJira` (tests/support/fakes/fakeJira.ts) serves it through `JiraPort`.
 *
 * Scenario authoring is fluent and chronological: every mutator takes the instant `at` and the acting `Actor`, and
 * appends a history entry with real Jira field/item shapes (`id` numeric strings that only ever increase,
 * `created` in `2026-01-05T10:15:30.123+0000` form, `author{accountId,accountType}`, `items[]` with
 * `field/fieldId/fieldtype/from/fromString/to/toString`). Backdating inside one issue throws (programmer error in
 * the scenario) because real Jira ids are monotonic with time.
 *
 * @example
 * const world = new JiraWorld();
 * const { alice, bob } = world.people;
 * const t0 = Date.UTC(2026, 5, 1, 9);
 * const issue = world.createIssue({ type: 'Story', status: 'To Do', at: t0, assignee: alice });
 * world.transition(issue.id, 'In Progress', t0 + 3_600_000, alice);
 * world.comment(issue.id, { at: t0 + 7_200_000, author: bob, text: 'Could you clarify the scope?' });
 * world.generate({ seed: 7, issues: 200 }); // realistic bulk data, byte-identical for the same seed
 */
import { createHash } from 'node:crypto';
import type {
  RawChangeItem,
  RawComment,
  RawFieldMeta,
  RawHistory,
  RawIssue,
  RawStatus,
  RawUser,
} from '@/core/raw';
import type { Ms } from '@/core/types';
import { adf, adfToText } from './fakes/adf';
import type { AdfDoc } from './fakes/adf';
import { DEFAULT_NOW } from './fakes/fakeClock';
import { generateIssues } from './fakes/jiraGenerator';
import type { GenerateOptions, GenerateSummary } from './fakes/jiraGenerator';
import { formatIsoZ, formatJiraTime } from './fakes/jiraTime';

// ───────────────────────────── constants ─────────────────────────────

export type AccountType = 'atlassian' | 'app' | 'customer';
export type StatusCategoryKey = 'new' | 'indeterminate' | 'done';

export const STATUS_IDS = {
  backlog: '10000',
  todo: '10001',
  inProgress: '10002',
  inReview: '10003',
  qa: '10004',
  readyForRelease: '10005',
  done: '10006',
  blocked: '10007',
} as const;

export const FIELD_IDS = {
  summary: 'summary',
  description: 'description',
  status: 'status',
  assignee: 'assignee',
  issuetype: 'issuetype',
  project: 'project',
  created: 'created',
  updated: 'updated',
  resolution: 'resolution',
  components: 'components',
  fixVersions: 'fixVersions',
  labels: 'labels',
  issuelinks: 'issuelinks',
  attachment: 'attachment',
  parent: 'parent',
  comment: 'comment',
  originalEstimate: 'timeoriginalestimate',
  epicLink: 'customfield_10014',
  sprint: 'customfield_10020',
  storyPoints: 'customfield_10016',
  flagged: 'customfield_10021',
  acceptanceCriteria: 'customfield_10100',
} as const;

export const RESOLUTIONS: readonly { id: string; name: string }[] = [
  { id: '10000', name: 'Done' },
  { id: '10001', name: "Won't Do" },
  { id: '10002', name: 'Duplicate' },
  { id: '10003', name: 'Cannot Reproduce' },
  { id: '10004', name: 'Rejected' },
  { id: '10005', name: 'Declined' },
  { id: '10006', name: 'Obsolete' },
];

const FLAGGED_OPTION = { id: '10019', value: 'Impediment' } as const;
const DEFAULT_STATUSES: readonly WorldStatus[] = [
  { id: STATUS_IDS.backlog, name: 'Backlog', category: 'new' },
  { id: STATUS_IDS.todo, name: 'To Do', category: 'new' },
  { id: STATUS_IDS.inProgress, name: 'In Progress', category: 'indeterminate' },
  { id: STATUS_IDS.inReview, name: 'In Review', category: 'indeterminate' },
  { id: STATUS_IDS.qa, name: 'QA', category: 'indeterminate' },
  { id: STATUS_IDS.readyForRelease, name: 'Ready for Release', category: 'indeterminate' },
  { id: STATUS_IDS.done, name: 'Done', category: 'done' },
  { id: STATUS_IDS.blocked, name: 'Blocked', category: 'indeterminate' },
];

// ───────────────────────────── model types ─────────────────────────────

export interface Actor {
  readonly accountId: string;
  readonly accountType: AccountType;
  readonly displayName: string;
  readonly emailAddress: string;
}

export interface WorldStatus {
  id: string;
  name: string;
  category: StatusCategoryKey;
}

export interface WorldProject {
  id: string;
  key: string;
  name: string;
  issueTypes: string[];
  statusIds: string[];
  /** `null` ⇒ open workflow (any status → any status); otherwise `fromId → allowed toIds`. */
  transitions: Record<string, string[]> | null;
  nextNumber: number;
}

export interface WorldHistory {
  id: string;
  at: Ms;
  /** `null` ⇒ the author object is `null` (deleted user / automation). */
  actorId: string | null;
  items: RawChangeItem[];
  /** Rendering of `created` (default 'jira' = `+0000` offset form). */
  style?: 'jira' | 'iso-z';
  /** Omit the `author` key altogether. */
  omitAuthor?: boolean;
}

export interface WorldComment {
  id: string;
  at: Ms;
  authorId: string;
  body: AdfDoc;
}

export interface WorldIssue {
  id: string;
  key: string;
  projectKey: string;
  issueType: string;
  statusId: string;
  resolution: string | null;
  created: Ms;
  updated: Ms;
  creatorId: string;
  summary: string;
  description: string;
  acceptanceCriteria: string | null;
  storyPoints: number | null;
  originalEstimateSeconds: number | null;
  components: string[];
  fixVersions: string[];
  labels: string[];
  links: string[];
  attachments: string[];
  parentKey: string | null;
  assigneeId: string | null;
  flagged: boolean;
  /** Issue-level security: only these accountIds can see the issue (`null` ⇒ no restriction). */
  restrictedTo: string[] | null;
  histories: WorldHistory[];
  comments: WorldComment[];
}

export interface PermissionGrant {
  browse: readonly string[] | '*';
  admin: readonly string[] | '*';
}

export interface People {
  /** Human, project admin everywhere. */
  alice: Actor;
  /** Human, browse everywhere, NOT an admin. */
  bob: Actor;
  carol: Actor;
  dave: Actor;
  /** Human with NO project permissions at all (not a member of anything). */
  erin: Actor;
  /** AI agent (`accountType: 'app'`). */
  agent: Actor;
  /** Portal customer (`accountType: 'customer'`), no browse. */
  customer: Actor;
}

export interface JiraWorldOptions {
  /** The world's "present" (default {@link DEFAULT_NOW}); generation never creates events after it. */
  now?: Ms;
  /** Site timezone used when rendering `created`/`updated` (minutes east of UTC; default 0). */
  tzOffsetMinutes?: number;
  /** Projects to create (default one project `PK`). */
  projects?: readonly { key: string; name?: string }[];
  /** Include the "Acceptance Criteria" custom field (default true). */
  acceptanceCriteriaField?: boolean;
  /** Reject transitions the project's workflow does not allow (default false). */
  strictWorkflow?: boolean;
  /** How an un-flag is rendered in the changelog (default 'null'). */
  flagClearStyle?: 'null' | 'empty';
  /** Serve the AC custom field as an ADF doc (default; Jira v3 behaviour) or a plain string. */
  acFormat?: 'adf' | 'string';
}

export interface CreateIssueInput {
  project?: string;
  type?: string;
  /** Status name or id (default 'To Do'). */
  status?: string;
  at?: Ms;
  summary?: string;
  description?: string;
  acceptanceCriteria?: string | null;
  storyPoints?: number | null;
  originalEstimateSeconds?: number | null;
  components?: readonly string[];
  fixVersions?: readonly string[];
  labels?: readonly string[];
  links?: readonly string[];
  attachments?: readonly string[];
  parent?: string | null;
  assignee?: Actor | null;
  creator?: Actor;
  flagged?: boolean;
  restrictedTo?: readonly string[] | null;
}

export interface CommentInput {
  at: Ms;
  author: Actor;
  /** Plain/markdown-ish text converted with `adf.fromText` … */
  text?: string;
  /** … or a ready ADF body. */
  adf?: AdfDoc;
}

export interface RawHistoryInput {
  at: Ms;
  author: Actor | null;
  items: readonly RawChangeItem[];
  style?: 'jira' | 'iso-z';
  omitAuthor?: boolean;
}

// ───────────────────────────── helpers ─────────────────────────────

function item(
  field: string,
  fieldId: string,
  fieldtype: 'jira' | 'custom',
  from: string | null,
  fromString: string | null,
  to: string | null,
  toStr: string | null,
): RawChangeItem {
  return { field, fieldId, fieldtype, from, fromString, to, toString: toStr };
}

function accountIdFor(handle: string): string {
  const h = createHash('sha256').update(`hindsight-test-user:${handle}`).digest('hex');
  return `712020:${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function makeActor(handle: string, displayName: string, accountType: AccountType): Actor {
  return {
    accountId: accountIdFor(handle),
    accountType,
    displayName,
    emailAddress: `${handle}@hindsight-test.example`,
  };
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const covers = (list: readonly string[] | '*', key: string): boolean =>
  list === '*' || list.includes(key);

// ───────────────────────────── the world ─────────────────────────────

export class JiraWorld {
  readonly now: Ms;
  readonly tzOffsetMinutes: number;
  strictWorkflow: boolean;
  readonly flagClearStyle: 'null' | 'empty';
  readonly acFormat: 'adf' | 'string';
  readonly people: People;

  readonly statuses = new Map<string, WorldStatus>();
  readonly projects = new Map<string, WorldProject>();
  readonly users = new Map<string, Actor>();
  /** Field catalogue served by `getFields`. */
  fields: RawFieldMeta[];

  private issueList: WorldIssue[] = [];
  private byId = new Map<string, WorldIssue>();
  private byKey = new Map<string, WorldIssue>();
  private readonly permissions = new Map<string, PermissionGrant>();
  private anonymousGrant: PermissionGrant = { browse: [], admin: [] };
  private nextIssueNumericId = 10_000;
  private nextHistoryNumericId = 20_000;
  private nextCommentNumericId = 30_000;
  private nextProjectNumericId = 10_100;
  private nextMiscId = 40_000;
  private readonly componentIds = new Map<string, string>();
  private readonly versionIds = new Map<string, string>();

  constructor(options: JiraWorldOptions = {}) {
    this.now = options.now ?? DEFAULT_NOW;
    this.tzOffsetMinutes = options.tzOffsetMinutes ?? 0;
    this.strictWorkflow = options.strictWorkflow ?? false;
    this.flagClearStyle = options.flagClearStyle ?? 'null';
    this.acFormat = options.acFormat ?? 'adf';

    for (const s of DEFAULT_STATUSES) this.statuses.set(s.id, { ...s });

    this.people = {
      alice: makeActor('alice', 'Alice Wonderland', 'atlassian'),
      bob: makeActor('bob', 'Bob Builder', 'atlassian'),
      carol: makeActor('carol', 'Carol Danvers', 'atlassian'),
      dave: makeActor('dave', 'Dave Grohl', 'atlassian'),
      erin: makeActor('erin', 'Erin Outsider', 'atlassian'),
      agent: makeActor('agent', 'Hindsight Test Agent', 'app'),
      customer: makeActor('customer', 'Cathy Customer', 'customer'),
    };
    for (const actor of Object.values(this.people)) this.users.set(actor.accountId, actor);
    this.permissions.set(this.people.alice.accountId, { browse: '*', admin: '*' });
    for (const a of [this.people.bob, this.people.carol, this.people.dave, this.people.agent]) {
      this.permissions.set(a.accountId, { browse: '*', admin: [] });
    }
    this.permissions.set(this.people.erin.accountId, { browse: [], admin: [] });
    this.permissions.set(this.people.customer.accountId, { browse: [], admin: [] });

    const withAc = options.acceptanceCriteriaField ?? true;
    this.fields = JiraWorld.defaultFields(withAc);

    const seeds = options.projects ?? [{ key: 'PK', name: 'Hindsight Demo' }];
    for (const p of seeds) this.addProject(p.key, p.name);
  }

  private static defaultFields(withAc: boolean): RawFieldMeta[] {
    const sys = (id: string, name: string, type: string): RawFieldMeta => ({
      id,
      name,
      custom: false,
      schema: { type },
    });
    const fields: RawFieldMeta[] = [
      sys('summary', 'Summary', 'string'),
      sys('description', 'Description', 'string'),
      sys('status', 'Status', 'status'),
      sys('assignee', 'Assignee', 'user'),
      sys('issuetype', 'Issue Type', 'issuetype'),
      sys('project', 'Project', 'project'),
      sys('created', 'Created', 'datetime'),
      sys('updated', 'Updated', 'datetime'),
      sys('resolution', 'Resolution', 'resolution'),
      sys('components', 'Components', 'array'),
      sys('fixVersions', 'Fix versions', 'array'),
      sys('labels', 'Labels', 'array'),
      sys('issuelinks', 'Linked Issues', 'array'),
      sys('attachment', 'Attachment', 'array'),
      sys('parent', 'Parent', 'issuelink'),
      sys('comment', 'Comment', 'comments-page'),
      sys('timeoriginalestimate', 'Original estimate', 'number'),
      {
        id: FIELD_IDS.epicLink,
        name: 'Epic Link',
        custom: true,
        schema: { type: 'any', custom: 'com.pyxis.greenhopper.jira:gh-epic-link' },
      },
      {
        id: FIELD_IDS.sprint,
        name: 'Sprint',
        custom: true,
        schema: { type: 'array', custom: 'com.pyxis.greenhopper.jira:gh-sprint' },
      },
      {
        id: FIELD_IDS.storyPoints,
        name: 'Story point estimate',
        custom: true,
        schema: {
          type: 'number',
          custom: 'com.atlassian.jira.plugin.system.customfieldtypes:float',
        },
      },
      {
        id: FIELD_IDS.flagged,
        name: 'Flagged',
        custom: true,
        schema: {
          type: 'array',
          custom: 'com.atlassian.jira.plugin.system.customfieldtypes:multicheckboxes',
        },
      },
    ];
    if (withAc) {
      fields.push({
        id: FIELD_IDS.acceptanceCriteria,
        name: 'Acceptance Criteria',
        custom: true,
        schema: {
          type: 'string',
          custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textarea',
        },
      });
    }
    return fields;
  }

  // ───────────────────────────── structure ─────────────────────────────

  addProject(key: string, name = key): WorldProject {
    if (this.projects.has(key))
      throw new Error(`JiraWorld.addProject: project ${key} already exists`);
    const project: WorldProject = {
      id: String(this.nextProjectNumericId++),
      key,
      name,
      issueTypes: ['Story', 'Task', 'Bug', 'Epic', 'Sub-task'],
      statusIds: DEFAULT_STATUSES.map((s) => s.id),
      transitions: null,
      nextNumber: 1,
    };
    this.projects.set(key, project);
    return project;
  }

  addStatus(
    id: string,
    name: string,
    category: StatusCategoryKey,
    projects: readonly string[] = [...this.projects.keys()],
  ): WorldStatus {
    const status: WorldStatus = { id, name, category };
    this.statuses.set(id, status);
    for (const pk of projects) {
      const p = this.projects.get(pk);
      if (p !== undefined && !p.statusIds.includes(id)) p.statusIds.push(id);
    }
    return status;
  }

  /** Restricts a project's workflow. `{ '10001': ['10002'] }` means To Do → In Progress only from To Do. */
  setWorkflow(projectKey: string, transitions: Record<string, string[]> | null): void {
    this.mustProject(projectKey).transitions = transitions;
  }

  allowedTransitions(issueRef: string): string[] {
    const issue = this.mustIssue(issueRef);
    const p = this.mustProject(issue.projectKey);
    if (p.transitions === null) return p.statusIds.filter((s) => s !== issue.statusId);
    return [...(p.transitions[issue.statusId] ?? [])];
  }

  removeField(fieldId: string): void {
    this.fields = this.fields.filter((f) => f.id !== fieldId);
  }

  addUser(
    handle: string,
    displayName: string,
    accountType: AccountType = 'atlassian',
    grant?: PermissionGrant,
  ): Actor {
    const actor = makeActor(handle, displayName, accountType);
    this.users.set(actor.accountId, actor);
    this.permissions.set(actor.accountId, grant ?? { browse: '*', admin: [] });
    return actor;
  }

  /** Sets a user's (or the anonymous user's) project permissions. */
  setPermissions(who: Actor | 'anonymous', grant: Partial<PermissionGrant>): void {
    if (who === 'anonymous') {
      this.anonymousGrant = { ...this.anonymousGrant, ...grant };
      return;
    }
    const current = this.permissions.get(who.accountId) ?? { browse: [], admin: [] };
    this.permissions.set(who.accountId, { ...current, ...grant });
  }

  grantOf(accountId: string | null): PermissionGrant {
    if (accountId === null) return this.anonymousGrant;
    return this.permissions.get(accountId) ?? { browse: [], admin: [] };
  }

  canBrowse(accountId: string | null, projectKey: string): boolean {
    return covers(this.grantOf(accountId).browse, projectKey);
  }

  canAdmin(accountId: string | null, projectKey: string): boolean {
    return covers(this.grantOf(accountId).admin, projectKey);
  }

  /** Project browse permission AND issue-level security. */
  canSee(issue: WorldIssue, accountId: string | null): boolean {
    if (!this.canBrowse(accountId, issue.projectKey)) return false;
    if (issue.restrictedTo === null) return true;
    return accountId !== null && issue.restrictedTo.includes(accountId);
  }

  /** Hide an issue from everyone except `accountIds` (issue-level security); `null` lifts the restriction. */
  restrictIssue(issueRef: string, accountIds: readonly string[] | null): void {
    this.mustIssue(issueRef).restrictedTo = accountIds === null ? null : [...accountIds];
  }

  // ───────────────────────────── lookups ─────────────────────────────

  get issues(): readonly WorldIssue[] {
    return this.issueList;
  }

  issue(ref: string): WorldIssue | undefined {
    return this.byId.get(ref) ?? this.byKey.get(ref);
  }

  issuesIn(projectKey: string): WorldIssue[] {
    return this.issueList.filter((i) => i.projectKey === projectKey);
  }

  status(ref: string): WorldStatus | undefined {
    const direct = this.statuses.get(ref);
    if (direct !== undefined) return direct;
    const lower = ref.toLowerCase();
    for (const s of this.statuses.values()) if (s.name.toLowerCase() === lower) return s;
    return undefined;
  }

  actor(accountId: string | null): Actor | undefined {
    return accountId === null ? undefined : this.users.get(accountId);
  }

  private mustIssue(ref: string): WorldIssue {
    const issue = this.issue(ref);
    if (issue === undefined) throw new Error(`JiraWorld: unknown issue ${ref}`);
    return issue;
  }

  private mustProject(key: string): WorldProject {
    const p = this.projects.get(key);
    if (p === undefined) throw new Error(`JiraWorld: unknown project ${key}`);
    return p;
  }

  private mustStatus(ref: string): WorldStatus {
    const s = this.status(ref);
    if (s === undefined) throw new Error(`JiraWorld: unknown status ${ref}`);
    return s;
  }

  private nameOf(accountId: string | null): string | null {
    return accountId === null ? null : (this.users.get(accountId)?.displayName ?? accountId);
  }

  private idFor(map: Map<string, string>, name: string): string {
    let id = map.get(name);
    if (id === undefined) {
      id = String(this.nextMiscId++);
      map.set(name, id);
    }
    return id;
  }

  // ───────────────────────────── mutators ─────────────────────────────

  /** Creates an issue (no changelog entry — Jira records none for creation). Returns the live issue. */
  createIssue(input: CreateIssueInput = {}): WorldIssue {
    const projectKey = input.project ?? this.projects.keys().next().value;
    if (projectKey === undefined) throw new Error('JiraWorld.createIssue: world has no projects');
    const project = this.mustProject(projectKey);
    const status = this.mustStatus(input.status ?? 'To Do');
    const at = input.at ?? this.now;
    const creator = input.creator ?? this.people.alice;
    const number = project.nextNumber++;
    const id = String(this.nextIssueNumericId++);
    const doneNow = status.category === 'done';
    const issue: WorldIssue = {
      id,
      key: `${projectKey}-${String(number)}`,
      projectKey,
      issueType: input.type ?? 'Story',
      statusId: status.id,
      resolution: doneNow ? 'Done' : null,
      created: at,
      updated: at,
      creatorId: creator.accountId,
      summary: input.summary ?? `Issue ${String(number)}`,
      description: input.description ?? '',
      acceptanceCriteria: input.acceptanceCriteria ?? null,
      storyPoints: input.storyPoints ?? null,
      originalEstimateSeconds: input.originalEstimateSeconds ?? null,
      components: [...(input.components ?? [])],
      fixVersions: [...(input.fixVersions ?? [])],
      labels: [...(input.labels ?? [])],
      links: [...(input.links ?? [])],
      attachments: [...(input.attachments ?? [])],
      parentKey: input.parent ?? null,
      assigneeId:
        input.assignee === undefined || input.assignee === null ? null : input.assignee.accountId,
      flagged: input.flagged ?? false,
      restrictedTo:
        input.restrictedTo === undefined || input.restrictedTo === null
          ? null
          : [...input.restrictedTo],
      histories: [],
      comments: [],
    };
    this.issueList.push(issue);
    this.byId.set(issue.id, issue);
    this.byKey.set(issue.key, issue);
    return issue;
  }

  deleteIssue(issueRef: string): void {
    const issue = this.mustIssue(issueRef);
    this.issueList = this.issueList.filter((i) => i !== issue);
    this.byId.delete(issue.id);
    this.byKey.delete(issue.key);
  }

  /**
   * Moves an issue to `toStatus` (name or id). Like Jira's default workflow it sets resolution `Done` when entering a
   * done-category status and clears it when leaving; pass `{resolution}` to override (`null` ⇒ leave unresolved).
   * @example world.transition(issue.id, 'Done', t, alice, { resolution: "Won't Do" });
   */
  transition(
    issueRef: string,
    toStatus: string,
    at: Ms,
    actor: Actor,
    options: { resolution?: string | null } = {},
  ): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const to = this.mustStatus(toStatus);
    const from = this.mustStatus(issue.statusId);
    if (this.strictWorkflow && !this.allowedTransitions(issue.id).includes(to.id)) {
      throw new Error(
        `JiraWorld.transition: ${issue.key} ${from.name} → ${to.name} is not allowed by the workflow`,
      );
    }
    let newResolution = issue.resolution;
    if (options.resolution !== undefined) newResolution = options.resolution;
    else if (to.category === 'done' && issue.resolution === null) newResolution = 'Done';
    else if (to.category !== 'done' && issue.resolution !== null) newResolution = null;

    const items: RawChangeItem[] = [];
    if (newResolution !== issue.resolution) {
      const oldRes =
        issue.resolution === null
          ? undefined
          : RESOLUTIONS.find((r) => r.name === issue.resolution);
      const newRes =
        newResolution === null ? undefined : RESOLUTIONS.find((r) => r.name === newResolution);
      items.push(
        item(
          'resolution',
          'resolution',
          'jira',
          oldRes?.id ?? null,
          issue.resolution,
          newRes?.id ?? null,
          newResolution,
        ),
      );
    }
    items.push(item('status', 'status', 'jira', from.id, from.name, to.id, to.name));
    const history = this.record(issue, at, actor, items);
    issue.statusId = to.id;
    issue.resolution = newResolution;
    return history;
  }

  assign(issueRef: string, to: Actor | null, at: Ms, by: Actor): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const history = this.record(issue, at, by, [
      item(
        'assignee',
        'assignee',
        'jira',
        issue.assigneeId,
        this.nameOf(issue.assigneeId),
        to?.accountId ?? null,
        to?.displayName ?? null,
      ),
    ]);
    issue.assigneeId = to?.accountId ?? null;
    return history;
  }

  editDescription(issueRef: string, text: string, at: Ms, actor: Actor): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const history = this.record(issue, at, actor, [
      item(
        'description',
        'description',
        'jira',
        null,
        issue.description === '' ? null : issue.description,
        null,
        text === '' ? null : text,
      ),
    ]);
    issue.description = text;
    return history;
  }

  editSummary(issueRef: string, text: string, at: Ms, actor: Actor): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const history = this.record(issue, at, actor, [
      item('summary', 'summary', 'jira', null, issue.summary, null, text),
    ]);
    issue.summary = text;
    return history;
  }

  /** Edits the Acceptance Criteria custom field (requires the field to exist in the catalogue). */
  editAcceptanceCriteria(
    issueRef: string,
    text: string | null,
    at: Ms,
    actor: Actor,
  ): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const history = this.record(issue, at, actor, [
      item(
        'Acceptance Criteria',
        FIELD_IDS.acceptanceCriteria,
        'custom',
        null,
        issue.acceptanceCriteria,
        null,
        text,
      ),
    ]);
    issue.acceptanceCriteria = text;
    return history;
  }

  setStoryPoints(issueRef: string, points: number | null, at: Ms, actor: Actor): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const fmt = (n: number | null): string | null => (n === null ? null : n.toFixed(1));
    const history = this.record(issue, at, actor, [
      item(
        'Story point estimate',
        FIELD_IDS.storyPoints,
        'custom',
        fmt(issue.storyPoints),
        fmt(issue.storyPoints),
        fmt(points),
        fmt(points),
      ),
    ]);
    issue.storyPoints = points;
    return history;
  }

  setOriginalEstimate(
    issueRef: string,
    seconds: number | null,
    at: Ms,
    actor: Actor,
  ): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const s = (n: number | null): string | null => (n === null ? null : String(n));
    const history = this.record(issue, at, actor, [
      item(
        'timeoriginalestimate',
        FIELD_IDS.originalEstimate,
        'jira',
        s(issue.originalEstimateSeconds),
        s(issue.originalEstimateSeconds),
        s(seconds),
        s(seconds),
      ),
    ]);
    issue.originalEstimateSeconds = seconds;
    return history;
  }

  addComponent(issueRef: string, name: string, at: Ms, actor: Actor): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const history = this.record(issue, at, actor, [
      item(
        'Component',
        'components',
        'jira',
        null,
        null,
        this.idFor(this.componentIds, name),
        name,
      ),
    ]);
    issue.components.push(name);
    return history;
  }

  removeComponent(issueRef: string, name: string, at: Ms, actor: Actor): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const history = this.record(issue, at, actor, [
      item(
        'Component',
        'components',
        'jira',
        this.idFor(this.componentIds, name),
        name,
        null,
        null,
      ),
    ]);
    issue.components = issue.components.filter((c) => c !== name);
    return history;
  }

  addFixVersion(issueRef: string, name: string, at: Ms, actor: Actor): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const history = this.record(issue, at, actor, [
      item(
        'Fix Version',
        'fixVersions',
        'jira',
        null,
        null,
        this.idFor(this.versionIds, name),
        name,
      ),
    ]);
    issue.fixVersions.push(name);
    return history;
  }

  /** Labels are rendered as Jira does: the whole label set as a space-separated string before/after. */
  addLabel(issueRef: string, label: string, at: Ms, actor: Actor): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const before = issue.labels.join(' ');
    const after = [...issue.labels, label].join(' ');
    const history = this.record(issue, at, actor, [
      item('labels', 'labels', 'jira', null, before === '' ? null : before, null, after),
    ]);
    issue.labels.push(label);
    return history;
  }

  removeLabel(issueRef: string, label: string, at: Ms, actor: Actor): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const before = issue.labels.join(' ');
    const remaining = issue.labels.filter((l) => l !== label);
    const history = this.record(issue, at, actor, [
      item(
        'labels',
        'labels',
        'jira',
        null,
        before === '' ? null : before,
        null,
        remaining.length === 0 ? null : remaining.join(' '),
      ),
    ]);
    issue.labels = remaining;
    return history;
  }

  addLink(issueRef: string, targetKey: string, at: Ms, actor: Actor): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const history = this.record(issue, at, actor, [
      item(
        'Link',
        'issuelinks',
        'jira',
        null,
        null,
        targetKey,
        `This issue relates to ${targetKey}`,
      ),
    ]);
    issue.links.push(targetKey);
    return history;
  }

  addAttachment(issueRef: string, filename: string, at: Ms, actor: Actor): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const history = this.record(issue, at, actor, [
      item('Attachment', 'attachment', 'jira', null, null, String(this.nextMiscId++), filename),
    ]);
    issue.attachments.push(filename);
    return history;
  }

  /** Sets the parent/epic. `style: 'epicLink'` uses the classic Epic Link custom field instead of `parent`. */
  setParent(
    issueRef: string,
    parentKey: string | null,
    at: Ms,
    actor: Actor,
    style: 'parent' | 'epicLink' = 'parent',
  ): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const entry =
      style === 'parent'
        ? item(
            'Parent',
            'parent',
            'jira',
            issue.parentKey === null ? null : (this.issue(issue.parentKey)?.id ?? null),
            issue.parentKey,
            parentKey === null ? null : (this.issue(parentKey)?.id ?? null),
            parentKey,
          )
        : item('Epic Link', FIELD_IDS.epicLink, 'custom', null, issue.parentKey, null, parentKey);
    const history = this.record(issue, at, actor, [entry]);
    issue.parentKey = parentKey;
    return history;
  }

  /** Sets/clears the Flagged (impediment) field. */
  flag(issueRef: string, at: Ms, actor: Actor, on = true): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const opt = `[${FLAGGED_OPTION.id}]`;
    const cleared = this.flagClearStyle === 'empty' ? '' : null;
    const entry = on
      ? item('Flagged', FIELD_IDS.flagged, 'custom', null, null, opt, FLAGGED_OPTION.value)
      : item('Flagged', FIELD_IDS.flagged, 'custom', opt, FLAGGED_OPTION.value, cleared, cleared);
    const history = this.record(issue, at, actor, [entry]);
    issue.flagged = on;
    return history;
  }

  comment(issueRef: string, input: CommentInput): WorldComment {
    const issue = this.mustIssue(issueRef);
    const last = issue.comments[issue.comments.length - 1];
    if (last !== undefined && input.at < last.at) {
      throw new Error(
        `JiraWorld.comment: ${issue.key} comment would be backdated before the previous comment`,
      );
    }
    if (input.at < issue.created)
      throw new Error(`JiraWorld.comment: ${issue.key} comment predates issue creation`);
    const body = input.adf ?? adf.fromText(input.text ?? '');
    const comment: WorldComment = {
      id: String(this.nextCommentNumericId++),
      at: input.at,
      authorId: input.author.accountId,
      body,
    };
    issue.comments.push(comment);
    issue.updated = Math.max(issue.updated, input.at);
    return comment;
  }

  /**
   * Moves many issues with one actor in rapid succession (Jira's bulk-edit pattern). `spacingMs` (default 200)
   * keeps all moves well inside the 60 s bulk window.
   */
  bulkMove(
    actor: Actor,
    issueRefs: readonly string[],
    toStatus: string,
    at: Ms,
    options: { spacingMs?: number; resolution?: string | null } = {},
  ): WorldHistory[] {
    const spacing = options.spacingMs ?? 200;
    return issueRefs.map((ref, i) =>
      this.transition(
        ref,
        toStatus,
        at + i * spacing,
        actor,
        options.resolution === undefined ? {} : { resolution: options.resolution },
      ),
    );
  }

  /**
   * Escape hatch for malformed/edge-case changelog entries (deleted author, `Z` timestamps, unknown fields…).
   * Does not update derived issue state.
   */
  addRawHistory(issueRef: string, input: RawHistoryInput): WorldHistory {
    const issue = this.mustIssue(issueRef);
    const history = this.record(issue, input.at, input.author ?? this.people.alice, [
      ...input.items,
    ]);
    if (input.author === null) history.actorId = null;
    if (input.style !== undefined) history.style = input.style;
    if (input.omitAuthor === true) history.omitAuthor = true;
    return history;
  }

  /** Generates `issues` realistic issues (see {@link GenerateOptions}). Deterministic per `seed`. */
  generate(options: GenerateOptions): GenerateSummary {
    return generateIssues(this, options);
  }

  private record(issue: WorldIssue, at: Ms, actor: Actor, items: RawChangeItem[]): WorldHistory {
    const last = issue.histories[issue.histories.length - 1];
    if (last !== undefined && at < last.at) {
      throw new Error(
        `JiraWorld: ${issue.key} history at ${formatIsoZ(at)} would be backdated before ${formatIsoZ(last.at)}`,
      );
    }
    if (at < issue.created)
      throw new Error(`JiraWorld: ${issue.key} history predates issue creation`);
    const history: WorldHistory = {
      id: String(this.nextHistoryNumericId++),
      at,
      actorId: actor.accountId,
      items,
    };
    issue.histories.push(history);
    issue.updated = Math.max(issue.updated, at);
    return history;
  }

  // ───────────────────────────── serving shapes ─────────────────────────────

  rawUser(accountId: string | null): RawUser | null {
    if (accountId === null) return null;
    const actor = this.users.get(accountId);
    if (actor === undefined) return { accountId, accountType: 'atlassian' };
    // Extra PII-bearing properties on purpose: real Jira payloads carry them, and the code under test must drop them.
    const user: RawUser & { displayName: string; emailAddress: string; active: boolean } = {
      accountId: actor.accountId,
      accountType: actor.accountType,
      displayName: actor.displayName,
      emailAddress: actor.emailAddress,
      active: true,
    };
    return user;
  }

  formatTime(ms: Ms, style: 'jira' | 'iso-z' = 'jira'): string {
    return style === 'iso-z' ? formatIsoZ(ms) : formatJiraTime(ms, this.tzOffsetMinutes);
  }

  rawHistories(issue: WorldIssue): RawHistory[] {
    return issue.histories.map((h) => {
      const base = {
        id: h.id,
        created: this.formatTime(h.at, h.style ?? 'jira'),
        items: cloneJson(h.items),
      };
      if (h.omitAuthor === true) return base;
      return { ...base, author: this.rawUser(h.actorId) };
    });
  }

  rawComments(issue: WorldIssue): RawComment[] {
    return issue.comments.map((c) => ({
      id: c.id,
      created: this.formatTime(c.at),
      author: this.rawUser(c.authorId),
      body: cloneJson(c.body),
    }));
  }

  rawStatuses(ids?: readonly string[]): RawStatus[] {
    const list =
      ids === undefined
        ? [...this.statuses.values()]
        : ids.flatMap((id) => this.statuses.get(id) ?? []);
    return list.map((s) => ({ id: s.id, name: s.name, statusCategory: { key: s.category } }));
  }

  /** Builds the `RawIssue` for `fields` (`['*all']` ⇒ everything). Unknown field names are ignored like Jira does. */
  rawIssue(
    issue: WorldIssue,
    fields: readonly string[],
    commentCap = Number.POSITIVE_INFINITY,
  ): RawIssue {
    const all = fields.includes('*all') || fields.includes('*navigable');
    const want = (f: string): boolean => all || fields.includes(f);
    const status = this.statuses.get(issue.statusId);
    const project = this.projects.get(issue.projectKey);
    const out: Record<string, unknown> = {};
    if (want('issuetype'))
      out.issuetype = { id: this.issueTypeId(issue.issueType), name: issue.issueType };
    if (want('status')) {
      out.status = {
        id: issue.statusId,
        name: status?.name ?? issue.statusId,
        statusCategory: { key: status?.category ?? 'new' },
      };
    }
    if (want('project'))
      out.project = {
        id: project?.id ?? '0',
        key: issue.projectKey,
        name: project?.name ?? issue.projectKey,
      };
    if (want('created')) out.created = this.formatTime(issue.created);
    if (want('updated')) out.updated = this.formatTime(issue.updated);
    if (want('resolution')) {
      const r =
        issue.resolution === null
          ? undefined
          : RESOLUTIONS.find((x) => x.name === issue.resolution);
      out.resolution = r === undefined ? null : { ...r };
    }
    if (want('assignee')) out.assignee = this.rawUser(issue.assigneeId);
    if (want('summary')) out.summary = issue.summary;
    if (want('description'))
      out.description = issue.description === '' ? null : adf.fromText(issue.description);
    if (want('components'))
      out.components = issue.components.map((name) => ({
        id: this.idFor(this.componentIds, name),
        name,
      }));
    if (want('fixVersions'))
      out.fixVersions = issue.fixVersions.map((name) => ({
        id: this.idFor(this.versionIds, name),
        name,
      }));
    if (want('labels')) out.labels = [...issue.labels];
    if (want('issuelinks')) {
      out.issuelinks = issue.links.map((target, i) => ({
        id: `${issue.id}${String(i)}`,
        type: { name: 'Relates' },
        outwardIssue: { id: this.issue(target)?.id ?? '0', key: target },
      }));
    }
    if (want('attachment'))
      out.attachment = issue.attachments.map((filename, i) => ({
        id: `${issue.id}${String(i)}`,
        filename,
      }));
    if (want('parent') && issue.parentKey !== null) {
      const parent = this.issue(issue.parentKey);
      out.parent = {
        id: parent?.id ?? '0',
        key: issue.parentKey,
        fields: { summary: parent?.summary ?? '' },
      };
    }
    if (want(FIELD_IDS.originalEstimate))
      out[FIELD_IDS.originalEstimate] = issue.originalEstimateSeconds;
    if (want(FIELD_IDS.storyPoints)) out[FIELD_IDS.storyPoints] = issue.storyPoints;
    if (want(FIELD_IDS.epicLink)) out[FIELD_IDS.epicLink] = issue.parentKey;
    if (want(FIELD_IDS.flagged))
      out[FIELD_IDS.flagged] = issue.flagged ? [{ ...FLAGGED_OPTION, self: 'redacted' }] : null;
    if (
      want(FIELD_IDS.acceptanceCriteria) &&
      this.fields.some((f) => f.id === FIELD_IDS.acceptanceCriteria)
    ) {
      const ac = issue.acceptanceCriteria;
      out[FIELD_IDS.acceptanceCriteria] =
        ac === null ? null : this.acFormat === 'adf' ? adf.fromText(ac) : ac;
    }
    if (want('comment')) {
      const comments = this.rawComments(issue);
      out.comment = {
        comments: comments.slice(0, commentCap),
        total: comments.length,
        maxResults: commentCap,
        startAt: 0,
      };
    }
    return { id: issue.id, key: issue.key, fields: out };
  }

  private issueTypeId(name: string): string {
    const idx = ['Story', 'Task', 'Bug', 'Epic', 'Sub-task'].indexOf(name);
    return String(10_001 + (idx < 0 ? 9 : idx));
  }

  // ───────────────────────────── (de)serialisation ─────────────────────────────

  /** Canonical plain-JSON dump (stable ordering). Same seed + same calls ⇒ identical JSON. */
  toJSON(): WorldJson {
    return {
      now: this.now,
      tzOffsetMinutes: this.tzOffsetMinutes,
      counters: {
        issue: this.nextIssueNumericId,
        history: this.nextHistoryNumericId,
        comment: this.nextCommentNumericId,
        project: this.nextProjectNumericId,
        misc: this.nextMiscId,
      },
      statuses: [...this.statuses.values()].map((s) => ({ ...s })),
      fields: cloneJson(this.fields),
      projects: [...this.projects.values()].map((p) => cloneJson(p)),
      users: [...this.users.values()].map((u) => ({ ...u })),
      permissions: [...this.permissions.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([accountId, grant]) => ({ accountId, grant: cloneJson(grant) })),
      anonymous: cloneJson(this.anonymousGrant),
      components: [...this.componentIds.entries()],
      versions: [...this.versionIds.entries()],
      issues: this.issueList.map((i) => cloneJson(i)),
    };
  }

  /** Independent deep copy (useful for "sync twice vs mutate" differential tests). */
  clone(): JiraWorld {
    return JiraWorld.fromJSON(this.toJSON(), {
      strictWorkflow: this.strictWorkflow,
      flagClearStyle: this.flagClearStyle,
      acFormat: this.acFormat,
    });
  }

  static fromJSON(
    json: WorldJson,
    options: Pick<JiraWorldOptions, 'strictWorkflow' | 'flagClearStyle' | 'acFormat'> = {},
  ): JiraWorld {
    const world = new JiraWorld({
      ...options,
      now: json.now,
      tzOffsetMinutes: json.tzOffsetMinutes,
      projects: [],
    });
    world.nextIssueNumericId = json.counters.issue;
    world.nextHistoryNumericId = json.counters.history;
    world.nextCommentNumericId = json.counters.comment;
    world.nextProjectNumericId = json.counters.project;
    world.nextMiscId = json.counters.misc;
    world.statuses.clear();
    for (const s of json.statuses) world.statuses.set(s.id, { ...s });
    world.fields = cloneJson(json.fields);
    world.projects.clear();
    for (const p of json.projects) world.projects.set(p.key, cloneJson(p));
    world.users.clear();
    for (const u of json.users) world.users.set(u.accountId, { ...u });
    world.permissions.clear();
    for (const p of json.permissions) world.permissions.set(p.accountId, cloneJson(p.grant));
    world.anonymousGrant = cloneJson(json.anonymous);
    world.componentIds.clear();
    for (const [k, v] of json.components) world.componentIds.set(k, v);
    world.versionIds.clear();
    for (const [k, v] of json.versions) world.versionIds.set(k, v);
    world.issueList = json.issues.map((i) => cloneJson(i));
    world.byId = new Map(world.issueList.map((i) => [i.id, i]));
    world.byKey = new Map(world.issueList.map((i) => [i.key, i]));
    return world;
  }

  /**
   * Every string that must never appear in logs, persisted values or UI payloads: display names, emails,
   * accountIds, summaries, descriptions, AC text and comment text. Feed it to `assertNoPii`.
   */
  piiStrings(): string[] {
    const out = new Set<string>();
    for (const u of this.users.values()) {
      out.add(u.displayName);
      out.add(u.emailAddress);
      out.add(u.accountId);
    }
    for (const i of this.issueList) {
      if (i.summary.length >= 6) out.add(i.summary);
      if (i.description.length >= 6) out.add(i.description);
      if (i.acceptanceCriteria !== null && i.acceptanceCriteria.length >= 6)
        out.add(i.acceptanceCriteria);
      for (const c of i.comments) {
        const text = adfToText(c.body);
        if (text.length >= 6) out.add(text);
      }
    }
    return [...out].sort();
  }
}

export interface WorldJson {
  now: Ms;
  tzOffsetMinutes: number;
  counters: { issue: number; history: number; comment: number; project: number; misc: number };
  statuses: WorldStatus[];
  fields: RawFieldMeta[];
  projects: WorldProject[];
  users: Actor[];
  permissions: { accountId: string; grant: PermissionGrant }[];
  anonymous: PermissionGrant;
  components: [string, string][];
  versions: [string, string][];
  issues: WorldIssue[];
}

export { adf, adfToText, questionText, statementText } from './fakes/adf';
export type { AdfDoc, AdfNode } from './fakes/adf';
export type { GenerateOptions, GenerateSummary } from './fakes/jiraGenerator';
