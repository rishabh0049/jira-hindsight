/**
 * Minimal typed subset of the Jira Cloud REST v3 payloads that `core/changelog/normalize.ts` consumes.
 * Shapes verified against Atlassian's official OpenAPI (swagger-v3.v3.json, fetched 2026-12-17):
 *  - POST /rest/api/3/search/jql        → { issues: IssueBean[], nextPageToken?, isLast? }
 *  - POST /rest/api/3/changelog/bulkfetch → { issueChangeLogs: [{ issueId, changeHistories: Changelog[] }], nextPageToken? }
 *  - Changelog = { id, created, author?: UserDetails, items: ChangeDetails[] }
 *  - ChangeDetails = { field, fieldId, fieldtype, from, fromString, to, toString }
 *  - UserDetails.accountType ∈ 'atlassian' | 'app' | 'customer'
 *
 * Everything is optional/nullable because Jira omits fields freely (team-managed vs company-managed, deleted users,
 * restricted visibility…). Adapters validate with zod and hand core this shape; core never trusts it blindly.
 *
 * GOTCHA: `ChangeDetails.toString` is a real JSON key. `item.toString` is `Object.prototype.toString` when absent!
 * Always read it through `readStr(item, 'toString')` (own-property + typeof check), never `item.toString`.
 */

export interface RawUser {
  accountId?: string | null;
  /** 'atlassian' | 'app' | 'customer' (other values possible in future). */
  accountType?: string | null;
}

export interface RawChangeItem {
  field?: string | null;
  fieldId?: string | null;
  fieldtype?: string | null;
  from?: string | null;
  fromString?: string | null;
  to?: string | null;
  toString?: string | null;
}

export interface RawHistory {
  id: string;
  /**
   * e.g. `2026-01-05T10:15:30.123+0000` (Jira's non-ISO offset form) or ISO `Z`.
   * Live changelog bulkfetch may send epoch seconds or milliseconds; the adapter normalises those to ISO.
   */
  created: string;
  author?: RawUser | null;
  items: readonly RawChangeItem[];
}

export interface RawComment {
  id?: string;
  created: string;
  author?: RawUser | null;
  /** ADF document (object) or plain string. Text is processed in memory and dropped. */
  body?: unknown;
}

export interface RawIssueFields {
  issuetype?: { name?: string | null } | null;
  status?: { id?: string | null; name?: string | null } | null;
  project?: { key?: string | null } | null;
  created?: string | null;
  resolution?: { name?: string | null } | null;
  assignee?: RawUser | null;
  summary?: string | null;
  description?: unknown;
  components?: readonly unknown[] | null;
  fixVersions?: readonly unknown[] | null;
  labels?: readonly string[] | null;
  issuelinks?: readonly unknown[] | null;
  attachment?: readonly unknown[] | null;
  parent?: unknown;
  comment?: { comments?: readonly RawComment[] | null; total?: number | null } | null;
  /** Custom fields (`customfield_NNNNN`) and anything else. */
  [field: string]: unknown;
}

export interface RawIssue {
  id: string;
  key: string;
  fields: RawIssueFields;
}

/** Entry of GET /rest/api/3/field (only what we need). */
export interface RawFieldMeta {
  id: string;
  name: string;
  custom?: boolean;
  schema?: { type?: string; custom?: string } | null;
}

/** Entry of GET /rest/api/3/status. */
export interface RawStatus {
  id: string;
  name: string;
  statusCategory?: { key?: string | null } | null;
}
