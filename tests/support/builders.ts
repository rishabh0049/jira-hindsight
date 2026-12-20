/**
 * Fluent builders producing Jira-shaped RAW JSON (`src/core/raw.ts`) for tests.
 *
 *   const raw = issue('10001', 'PROJ-1').status('3', 'In Progress').labels(['a']).build();
 *   const h = history('10002').at(T0 + HOUR).by('acc-1').status('1', '3').build();
 *   const c = comment('9001').at(T0).by('acc-2').text('Can you confirm?').build();
 *
 * Everything is plain data (no classes leak out of `build()`), so results can be JSON-serialised, mutated into
 * malformed variants, or fed to `normalizeIssue` directly. Item constructors (`statusChange`, `assigneeChange`, …)
 * follow Jira's real wire format, including the awkward `toString` key and the space-separated `labels` strings.
 */
import { asActorTok } from '@/core/types';
import type { FieldMap, NormalizeContext } from '@/core/types';
import type { RawChangeItem, RawComment, RawHistory, RawIssue, RawUser } from '@/core/raw';

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** A fixed, readable base instant for fixtures: 2026-01-05T10:00:00Z (a Monday). */
export const T0 = Date.UTC(2026, 0, 5, 10, 0, 0);

/** Formats epoch ms the way Jira does: `2026-01-05T10:15:30.123+0000` (offset shifts the wall-clock rendering). */
export function jiraTime(ms: number, offset = '+0000'): string {
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(offset);
  const sign = m?.[1] === '-' ? -1 : 1;
  const shiftMin = m ? sign * (Number(m[2]) * 60 + Number(m[3])) : 0;
  const iso = new Date(ms + shiftMin * MINUTE).toISOString();
  return `${iso.slice(0, -1)}${offset}`;
}

type TimeLike = number | string;
const timeString = (t: TimeLike): string => (typeof t === 'number' ? jiraTime(t) : t);

export function user(accountId: string | null, accountType: string | null = 'atlassian'): RawUser {
  return { accountId, accountType };
}

// ───────────────────────────── ADF ─────────────────────────────

export type AdfNode = Record<string, unknown>;

export const adf = {
  doc: (...content: AdfNode[]): AdfNode => ({ version: 1, type: 'doc', content }),
  p: (...content: (AdfNode | string)[]): AdfNode => ({
    type: 'paragraph',
    content: content.map((c) => (typeof c === 'string' ? adf.text(c) : c)),
  }),
  text: (text: string): AdfNode => ({ type: 'text', text }),
  heading: (text: string, level = 2): AdfNode => ({
    type: 'heading',
    attrs: { level },
    content: [adf.text(text)],
  }),
  codeBlock: (text: string): AdfNode => ({
    type: 'codeBlock',
    attrs: {},
    content: [adf.text(text)],
  }),
  blockquote: (...content: AdfNode[]): AdfNode => ({ type: 'blockquote', content }),
  inlineCard: (url: string): AdfNode => ({ type: 'inlineCard', attrs: { url } }),
  mention: (id: string, text: string): AdfNode => ({ type: 'mention', attrs: { id, text } }),
  hardBreak: (): AdfNode => ({ type: 'hardBreak' }),
  bulletList: (...items: string[]): AdfNode => ({
    type: 'bulletList',
    content: items.map((i) => ({ type: 'listItem', content: [adf.p(i)] })),
  }),
};

// ───────────────────────────── Change items ─────────────────────────────

/**
 * An item given as loose JSON — typically WITHOUT a `toString` key, which TypeScript rejects for `RawChangeItem`
 * (the apparent `toString` of any object literal is `Object.prototype.toString`, a function). This is exactly the
 * runtime trap `core` must survive, so tests need a way to construct such items.
 */
export function rawItem(props: Record<string, unknown>): RawChangeItem {
  return props as unknown as RawChangeItem;
}

const idOrNull = (v: string | number | null): string | null => (v === null ? null : String(v));

export function statusChange(
  from: string,
  to: string,
  names: { fromName?: string; toName?: string } = {},
): RawChangeItem {
  return {
    field: 'status',
    fieldtype: 'jira',
    fieldId: 'status',
    from,
    fromString: names.fromName ?? `Status ${from}`,
    to,
    toString: names.toName ?? `Status ${to}`,
  };
}

/** Assignee items carry accountIds in from/to and display names in the strings (names are PII: tests inject some). */
export function assigneeChange(
  from: string | null,
  to: string | null,
  names: { fromName?: string; toName?: string } = {},
): RawChangeItem {
  return {
    field: 'assignee',
    fieldtype: 'jira',
    fieldId: 'assignee',
    from,
    fromString: from === null ? null : (names.fromName ?? 'Some Person'),
    to,
    toString: to === null ? null : (names.toName ?? 'Other Person'),
  };
}

export function descriptionChange(from: string | null, to: string | null): RawChangeItem {
  return {
    field: 'description',
    fieldtype: 'jira',
    fieldId: 'description',
    from: null,
    fromString: from,
    to: null,
    toString: to,
  };
}

export function summaryChange(from: string | null, to: string | null): RawChangeItem {
  return {
    field: 'summary',
    fieldtype: 'jira',
    fieldId: 'summary',
    from: null,
    fromString: from,
    to: null,
    toString: to,
  };
}

export function resolutionChange(from: string | null, to: string | null): RawChangeItem {
  return {
    field: 'resolution',
    fieldtype: 'jira',
    fieldId: 'resolution',
    from: from === null ? null : '10000',
    fromString: from,
    to: to === null ? null : '10001',
    toString: to,
  };
}

export function flaggedChange(set: boolean, fieldId = 'customfield_10021'): RawChangeItem {
  return {
    field: 'Flagged',
    fieldtype: 'custom',
    fieldId,
    from: set ? '' : '[10019]',
    fromString: set ? '' : 'Impediment',
    to: set ? '[10019]' : '',
    toString: set ? 'Impediment' : '',
  };
}

/** `labels` changes are space-separated strings in both directions. */
export function labelsChange(from: readonly string[], to: readonly string[]): RawChangeItem {
  return {
    field: 'labels',
    fieldtype: 'jira',
    fieldId: 'labels',
    from: null,
    fromString: from.length === 0 ? null : from.join(' '),
    to: null,
    toString: to.length === 0 ? null : to.join(' '),
  };
}

function multiValue(
  field: string,
  fieldId: string | undefined,
  op: 'add' | 'remove',
  name: string,
  id: string,
): RawChangeItem {
  const add = op === 'add';
  return {
    field,
    fieldtype: 'jira',
    ...(fieldId === undefined ? {} : { fieldId }),
    from: add ? null : id,
    fromString: add ? null : name,
    to: add ? id : null,
    toString: add ? name : null,
  };
}

export const componentChange = (op: 'add' | 'remove', name: string, id = '10100'): RawChangeItem =>
  multiValue('Component', 'components', op, name, id);
export const fixVersionChange = (op: 'add' | 'remove', name: string, id = '10200'): RawChangeItem =>
  multiValue('Fix Version', 'fixVersions', op, name, id);
export const linkChange = (op: 'add' | 'remove', target: string): RawChangeItem =>
  multiValue('Link', undefined, op, `This issue relates to ${target}`, target);
export const attachmentChange = (
  op: 'add' | 'remove',
  filename: string,
  id = '10300',
): RawChangeItem => multiValue('Attachment', undefined, op, filename, id);

/** Estimate (story points) change on a custom numeric field. `null` = cleared / never set. */
export function estimateChange(
  fieldId: string,
  from: number | null,
  to: number | null,
  field = 'Story Points',
): RawChangeItem {
  return {
    field,
    fieldtype: 'custom',
    fieldId,
    from: from === null ? null : String(from),
    fromString: from === null ? null : String(from),
    to: to === null ? null : String(to),
    toString: to === null ? null : String(to),
  };
}

/** Acceptance-criteria custom field change (free text). */
export function acChange(fieldId: string, from: string | null, to: string | null): RawChangeItem {
  return {
    field: 'Acceptance Criteria',
    fieldtype: 'custom',
    fieldId,
    from: null,
    fromString: from,
    to: null,
    toString: to,
  };
}

export function parentChange(
  from: string | null,
  to: string | null,
  field: 'Parent' | 'IssueParentAssociation' | 'Epic Link' = 'Parent',
  fieldId?: string,
): RawChangeItem {
  return {
    field,
    fieldtype: field === 'Epic Link' ? 'custom' : 'jira',
    ...(fieldId === undefined ? {} : { fieldId }),
    from: idOrNull(from === null ? null : from.replace(/\D/g, '') || '10001'),
    fromString: from,
    to: idOrNull(to === null ? null : to.replace(/\D/g, '') || '10002'),
    toString: to,
  };
}

/** What Jira records when an issue is moved to another project: a Key change plus a project change. */
export function moveChanges(fromKey: string, toKey: string): RawChangeItem[] {
  return [
    {
      field: 'Key',
      fieldtype: 'jira',
      from: null,
      fromString: fromKey,
      to: null,
      toString: toKey,
    },
    {
      field: 'project',
      fieldtype: 'jira',
      fieldId: 'project',
      from: '10000',
      fromString: fromKey.split('-')[0] ?? fromKey,
      to: '10001',
      toString: toKey.split('-')[0] ?? toKey,
    },
  ];
}

// ───────────────────────────── History ─────────────────────────────

export class HistoryBuilder {
  private idValue: string | number;
  private createdValue: string = jiraTime(T0);
  private authorValue: RawUser | null | undefined = user('acc-default');
  private readonly items: RawChangeItem[] = [];

  constructor(id: string | number) {
    this.idValue = id;
  }

  id(id: string | number): this {
    this.idValue = id;
    return this;
  }
  at(t: TimeLike): this {
    this.createdValue = timeString(t);
    return this;
  }
  by(accountId: string | null, accountType: string | null = 'atlassian'): this {
    this.authorValue = user(accountId, accountType);
    return this;
  }
  /** No `author` key at all (deleted user / system). */
  noAuthor(): this {
    this.authorValue = undefined;
    return this;
  }
  add(...items: RawChangeItem[]): this {
    this.items.push(...items);
    return this;
  }
  status(from: string, to: string): this {
    return this.add(statusChange(from, to));
  }
  assignee(from: string | null, to: string | null): this {
    return this.add(assigneeChange(from, to));
  }
  description(from: string | null, to: string | null): this {
    return this.add(descriptionChange(from, to));
  }
  summary(from: string | null, to: string | null): this {
    return this.add(summaryChange(from, to));
  }
  resolution(from: string | null, to: string | null): this {
    return this.add(resolutionChange(from, to));
  }
  flagged(set: boolean): this {
    return this.add(flaggedChange(set));
  }
  build(): RawHistory {
    return {
      id: String(this.idValue),
      created: this.createdValue,
      ...(this.authorValue === undefined ? {} : { author: this.authorValue }),
      items: [...this.items],
    };
  }
}

export function history(id: string | number): HistoryBuilder {
  return new HistoryBuilder(id);
}

// ───────────────────────────── Comment ─────────────────────────────

export class CommentBuilder {
  private createdValue: string = jiraTime(T0);
  private authorValue: RawUser | null | undefined = user('acc-commenter');
  private bodyValue: unknown = adf.doc(adf.p('ok'));

  constructor(private readonly idValue: string) {}

  at(t: TimeLike): this {
    this.createdValue = timeString(t);
    return this;
  }
  by(accountId: string | null, accountType: string | null = 'atlassian'): this {
    this.authorValue = user(accountId, accountType);
    return this;
  }
  noAuthor(): this {
    this.authorValue = undefined;
    return this;
  }
  /** Plain-paragraph ADF body. */
  text(...paragraphs: string[]): this {
    this.bodyValue = adf.doc(...paragraphs.map((p) => adf.p(p)));
    return this;
  }
  /** Arbitrary body: ADF document, plain string, or junk. */
  body(body: unknown): this {
    this.bodyValue = body;
    return this;
  }
  build(): RawComment {
    return {
      id: this.idValue,
      created: this.createdValue,
      ...(this.authorValue === undefined ? {} : { author: this.authorValue }),
      body: this.bodyValue,
    };
  }
}

export function comment(id = '9000'): CommentBuilder {
  return new CommentBuilder(id);
}

// ───────────────────────────── Issue ─────────────────────────────

export class IssueBuilder {
  private fieldValues: Record<string, unknown> = {
    issuetype: { name: 'Story' },
    status: { id: '1', name: 'To Do' },
    project: { key: 'PROJ' },
    created: jiraTime(T0 - DAY),
    resolution: null,
    assignee: null,
    summary: 'A summary',
    description: null,
    components: [],
    fixVersions: [],
    labels: [],
    issuelinks: [],
    attachment: [],
    comment: { comments: [], total: 0 },
  };

  constructor(
    private readonly idValue: string,
    private readonly keyValue: string,
  ) {}

  type(name: string): this {
    this.fieldValues.issuetype = { name };
    return this;
  }
  status(id: string, name = `Status ${id}`): this {
    this.fieldValues.status = { id, name };
    return this;
  }
  createdAt(t: TimeLike): this {
    this.fieldValues.created = timeString(t);
    return this;
  }
  resolution(name: string | null): this {
    this.fieldValues.resolution = name === null ? null : { name };
    return this;
  }
  assignee(accountId: string | null, accountType: string | null = 'atlassian'): this {
    this.fieldValues.assignee = accountId === null ? null : user(accountId, accountType);
    return this;
  }
  summary(text: string | null): this {
    this.fieldValues.summary = text;
    return this;
  }
  /** Plain string or ADF document. */
  description(value: unknown): this {
    this.fieldValues.description = value;
    return this;
  }
  components(names: readonly string[]): this {
    this.fieldValues.components = names.map((name, i) => ({ id: String(10100 + i), name }));
    return this;
  }
  fixVersions(names: readonly string[]): this {
    this.fieldValues.fixVersions = names.map((name, i) => ({ id: String(10200 + i), name }));
    return this;
  }
  labels(labels: readonly string[]): this {
    this.fieldValues.labels = [...labels];
    return this;
  }
  links(count: number): this {
    this.fieldValues.issuelinks = Array.from({ length: count }, (_, i) => ({ id: String(i) }));
    return this;
  }
  attachments(count: number): this {
    this.fieldValues.attachment = Array.from({ length: count }, (_, i) => ({ id: String(i) }));
    return this;
  }
  parent(key: string | null): this {
    if (key === null) return this.without('parent');
    this.fieldValues.parent = { key };
    return this;
  }
  comments(...comments: RawComment[]): this {
    this.fieldValues.comment = { comments, total: comments.length };
    return this;
  }
  /** Set/override any field (custom fields, junk for robustness tests). */
  field(name: string, value: unknown): this {
    this.fieldValues[name] = value;
    return this;
  }
  /** Remove a field entirely (e.g. `components` on a team-managed project). */
  without(name: string): this {
    this.fieldValues = Object.fromEntries(
      Object.entries(this.fieldValues).filter(([k]) => k !== name),
    );
    return this;
  }
  build(): RawIssue {
    return { id: this.idValue, key: this.keyValue, fields: { ...this.fieldValues } };
  }
}

export function issue(id = '10001', key = 'PROJ-1'): IssueBuilder {
  return new IssueBuilder(id, key);
}

// ───────────────────────────── NormalizeContext ─────────────────────────────

export const EST_FIELD = 'customfield_10016';
export const AC_FIELD = 'customfield_10050';
export const FLAG_FIELD = 'customfield_10021';
export const EPIC_FIELD = 'customfield_10014';

/** Test context: tokens are readable (`t:<accountId>`) so assertions can name actors; real code injects an HMAC. */
export function makeContext(overrides: Partial<NormalizeContext> = {}): NormalizeContext {
  const fields: FieldMap = { estimateFieldIds: [] };
  return {
    fields,
    agentAccountIds: new Set<string>(),
    tokenize: (accountId: string) => asActorTok(`t:${accountId}`),
    extraLexicon: [],
    projectKey: 'PROJ',
    ...overrides,
  };
}
