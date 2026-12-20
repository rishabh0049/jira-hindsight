/**
 * Minimal JQL subset evaluator for `FakeJira`:
 *
 *   project = "PK" | project in (PK, "OTHER") | project != PK
 *   issuetype in ("Story","Task") | issuetype = Bug            (alias: type)
 *   status = "In Progress" | status in (...) | status != X      (name or id)
 *   statusCategory = Done | statusCategory in ("To Do","In Progress")
 *   id in (10001, 10002) | id = 10001 | key in (PK-1, PK-2)    (aliases: issue, issuekey)
 *   updated >= -90d | updated >= -6h | created < -2w | updated >= "2026-01-01 10:00"   (m=minutes h d w; absolute = UTC)
 *   clauses joined with AND (case-insensitive) … ORDER BY id|key|created|updated [ASC|DESC]
 *
 * Anything else is a parse failure (Jira answers 400 "Error in the JQL Query").
 */
import type { Ms } from '@/core/types';
import type { WorldIssue, WorldStatus } from '../jiraWorld';

export type JqlOrderField = 'id' | 'key' | 'created' | 'updated';

export interface JqlContext {
  now: Ms;
  status: (id: string) => WorldStatus | undefined;
}

export interface ParsedJql {
  /** Project keys named by positive `project` clauses (undefined ⇒ unrestricted by project). */
  projectKeys: string[] | undefined;
  matches(issue: WorldIssue, ctx: JqlContext): boolean;
  order: { field: JqlOrderField; dir: 'asc' | 'desc' };
}

export type JqlParse = { ok: true; value: ParsedJql } | { ok: false; message: string };

const UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const CATEGORY_BY_NAME: Record<string, string> = {
  'to do': 'new',
  'in progress': 'indeterminate',
  done: 'done',
};

/** Replaces quoted/parenthesised content with `_` so top-level keywords can be located safely. */
function mask(text: string): string {
  let out = '';
  let quote: string | undefined;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charAt(i);
    if (quote !== undefined) {
      out += '_';
      if (c === '\\') {
        i += 1;
        out += '_';
      } else if (c === quote) quote = undefined;
    } else if (c === '"' || c === "'") {
      quote = c;
      out += '_';
    } else if (c === '(') {
      depth += 1;
      out += '_';
    } else if (c === ')') {
      depth -= 1;
      out += '_';
    } else out += depth > 0 ? '_' : c;
  }
  return out;
}

function splitTop(text: string, separator: RegExp): string[] {
  const masked = mask(text);
  const parts: string[] = [];
  let last = 0;
  const re = new RegExp(separator.source, 'gi');
  for (let m = re.exec(masked); m !== null; m = re.exec(masked)) {
    parts.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex += 1;
  }
  parts.push(text.slice(last));
  return parts;
}

function unquote(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && (v.startsWith('"') || v.startsWith("'")) && v.endsWith(v.charAt(0))) {
    return v.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  return v;
}

function parseList(raw: string): string[] | undefined {
  const v = raw.trim();
  if (!v.startsWith('(') || !v.endsWith(')')) return undefined;
  const inner = v.slice(1, -1);
  if (inner.trim() === '') return [];
  return splitTop(inner, /,/).map((p) => unquote(p));
}

function parseTime(raw: string, now: Ms): Ms | undefined {
  const value = unquote(raw);
  const rel = /^([+-]?)(\d+)([mhdw])$/.exec(value);
  if (rel !== null) {
    const sign = rel[1] === '-' ? -1 : 1;
    const unit = UNITS[rel[3] ?? 'h'] ?? 0;
    return now + sign * Number(rel[2]) * unit;
  }
  // eslint-disable-next-line security/detect-unsafe-regex -- fixed-shape date literal, bounded input
  const abs = /^(\d{4})[-/](\d{2})[-/](\d{2})(?: (\d{2}):(\d{2}))?$/.exec(value);
  if (abs !== null) {
    return Date.UTC(
      Number(abs[1]),
      Number(abs[2]) - 1,
      Number(abs[3]),
      Number(abs[4] ?? 0),
      Number(abs[5] ?? 0),
    );
  }
  return undefined;
}

type Predicate = (issue: WorldIssue, ctx: JqlContext) => boolean;

function negate(p: Predicate): Predicate {
  return (i, c) => !p(i, c);
}

export function parseJql(jql: string): JqlParse {
  const bad = (message: string): JqlParse => ({
    ok: false,
    message: `Error in the JQL Query: ${message}`,
  });
  const [whereRaw, ...orderParts] = splitTop(jql, /\s+order\s+by\s+/);
  if (whereRaw === undefined) return bad('empty query');
  if (orderParts.length > 1) return bad('multiple ORDER BY clauses');

  let order: ParsedJql['order'] = { field: 'id', dir: 'asc' };
  const orderRaw = orderParts[0];
  if (orderRaw !== undefined) {
    // eslint-disable-next-line security/detect-unsafe-regex -- tiny ORDER BY grammar, bounded input
    const m = /^\s*(id|key|created|updated)(?:\s+(asc|desc))?\s*$/i.exec(orderRaw);
    if (m === null) return bad(`unsupported ORDER BY "${orderRaw.trim()}"`);
    order = {
      field: (m[1] ?? 'id').toLowerCase() as JqlOrderField,
      dir: (m[2] ?? 'asc').toLowerCase() === 'desc' ? 'desc' : 'asc',
    };
  }

  const where = whereRaw.trim();
  const predicates: Predicate[] = [];
  let projectKeys: string[] | undefined;

  if (where !== '') {
    for (const clause of splitTop(where, /\s+and\s+/)) {
      const m = /^\s*([A-Za-z_][\w.]*)\s*(>=|<=|!=|=|>|<|\bnot\s+in\b|\bin\b)\s*(.+?)\s*$/is.exec(
        clause,
      );
      if (m === null) return bad(`cannot parse clause "${clause.trim()}"`);
      const field = (m[1] ?? '').toLowerCase();
      const op = (m[2] ?? '').toLowerCase().replace(/\s+/g, ' ');
      const rhs = m[3] ?? '';

      const isList = op === 'in' || op === 'not in';
      const values = isList ? parseList(rhs) : [unquote(rhs)];
      if (values === undefined)
        return bad(`"${op}" needs a parenthesised list in "${clause.trim()}"`);
      const negative = op === '!=' || op === 'not in';
      if (!isList && op !== '=' && op !== '!=' && !['updated', 'created'].includes(field)) {
        return bad(`operator "${op}" is not supported for "${field}"`);
      }
      const lowered = values.map((v) => v.toLowerCase());

      let predicate: Predicate;
      switch (field) {
        case 'project': {
          if (!negative)
            projectKeys = [...(projectKeys ?? []), ...values.map((v) => v.toUpperCase())];
          predicate = (i) => lowered.includes(i.projectKey.toLowerCase());
          break;
        }
        case 'issuetype':
        case 'type':
          predicate = (i) => lowered.includes(i.issueType.toLowerCase());
          break;
        case 'status':
          predicate = (i, c) =>
            lowered.includes(i.statusId) ||
            lowered.includes((c.status(i.statusId)?.name ?? '').toLowerCase());
          break;
        case 'statuscategory':
          predicate = (i, c) => {
            const category = c.status(i.statusId)?.category;
            return lowered.some((v) => (CATEGORY_BY_NAME[v] ?? v) === category);
          };
          break;
        case 'id':
          predicate = (i) => values.includes(i.id);
          break;
        case 'key':
        case 'issue':
        case 'issuekey':
          predicate = (i) => lowered.includes(i.key.toLowerCase());
          break;
        case 'updated':
        case 'created': {
          if (isList) return bad(`"${field}" does not support lists`);
          if (!['>=', '<=', '>', '<', '='].includes(op))
            return bad(`operator "${op}" is not supported for "${field}"`);
          const raw = rhs;
          predicate = (i, c) => {
            const bound = parseTime(raw, c.now);
            if (bound === undefined) return false;
            const v = field === 'updated' ? i.updated : i.created;
            switch (op) {
              case '>=':
                return v >= bound;
              case '<=':
                return v <= bound;
              case '>':
                return v > bound;
              case '<':
                return v < bound;
              default:
                return v === bound;
            }
          };
          if (parseTime(raw, 0) === undefined) return bad(`invalid date value ${raw.trim()}`);
          break;
        }
        default:
          return bad(`field "${field}" is not supported by the fake`);
      }
      predicates.push(negative ? negate(predicate) : predicate);
    }
  }

  return {
    ok: true,
    value: {
      projectKeys,
      matches: (issue, ctx) => predicates.every((p) => p(issue, ctx)),
      order,
    },
  };
}
