/**
 * Normalisation (plan/04 §3) — the ONLY place in the system that sees free text.
 *
 * Input: one Jira issue (current fields) + its changelog histories + its comments.
 * Output: a `NormIssue` holding only ids, counts, lengths, booleans and transient actor tokens. Summaries,
 * descriptions and comment bodies are measured (length, acceptance-criteria regex, question count) and DISCARDED
 * here; account ids never leave this function (only `ctx.tokenize` outputs do). Privacy invariants I-1 / D-9.
 *
 * The function is TOTAL: malformed input (missing `created`, bad timestamps, null `items`, numeric ids, missing
 * authors, deleted users, junk types) yields a best-effort `NormIssue`; unusable events are skipped, never thrown on.
 *
 * Agent identity heuristic (spike S5 will refine): assignee changelog items carry only accountIds — no accountType —
 * so the set of "app" identities is every accountId that was ever SEEN with `accountType === 'app'` (history
 * authors, comment authors, the current assignee) united with the admin-configured `ctx.agentAccountIds`. An
 * assignment is `toIsAgent` iff the new assignee's accountId is in that set; likewise `CommentSig.isAgentAuthor`.
 *
 * Event semantics:
 *  - every event list is ordered by (at, hid, original index) — EC-06; `hid` = numeric history id, or the original
 *    index when the id is not numeric.
 *  - moved issues (EC-05): a `Key`/`project` change at time M drops status/assignee/scope/flag events with at ≤ M,
 *    `moved = true`, and `initialStatusId` is the status in effect right after the move.
 *  - > MAX_HISTORIES histories (EC-16): only the newest are processed, `truncated = true`.
 */
import { CONSTANTS } from '../constants';
import { asActorTok, asIssueId } from '../types';
import type {
  ActorTok,
  AssigneeEvent,
  CommentSig,
  CountEvent,
  FeatureId,
  FeatureTimeline,
  FlagEvent,
  LenEvent,
  Ms,
  NormalizeContext,
  NormIssue,
  ScopeEvent,
  StatusEvent,
} from '../types';
import type { RawComment, RawHistory, RawIssue } from '../raw';
import { adfToText } from '../text/adf';
import { countQuestions } from '../text/clarify';
import { compareEvents } from './order';
import {
  fromIsSet,
  historyOrdinal,
  idString,
  isRecord,
  makeItemClassifier,
  measureField,
  measureHistoryString,
  readText,
  readTimestamp,
  toIsSet,
  tokenCount,
} from './read';
import type { ParsedItem } from './read';
import { countTimeline, lenEvent, lenTimeline, presenceTimeline } from './timelines';
import type { PresenceObservation } from './timelines';

/** Pseudo account id for events/comments without an author (deleted users, automation without identity). */
const ANONYMOUS_ACCOUNT = '~anonymous~';

interface Author {
  accountId: string | null;
  accountType: string | null;
}

interface ParsedHistory {
  hid: number;
  at: Ms;
  author: Author;
  items: ParsedItem[];
}

interface ParsedComment {
  hid: number;
  at: Ms;
  author: Author;
  body: unknown;
}

function readAuthor(user: unknown): Author {
  return {
    accountId: readText(user, 'accountId'),
    accountType: readText(user, 'accountType')?.toLowerCase() ?? null,
  };
}

function asList(v: unknown): readonly unknown[] {
  return Array.isArray(v) ? (v as readonly unknown[]) : [];
}

function parseHistories(
  histories: unknown,
  classify: ReturnType<typeof makeItemClassifier>,
): ParsedHistory[] {
  const out: ParsedHistory[] = [];
  const seen = new Set<string>();
  asList(histories).forEach((h, index) => {
    if (!isRecord(h)) return;
    const at = readTimestamp(h, 'created');
    if (at === null) return;
    const id = idString(h.id);
    if (id !== null) {
      if (seen.has(id)) return; // duplicate page overlap from the bulk changelog API
      seen.add(id);
    }
    const items: ParsedItem[] = [];
    for (const raw of asList(h.items)) {
      const item = classify(raw);
      if (item !== null) items.push(item);
    }
    out.push({ hid: historyOrdinal(h.id, index), at, author: readAuthor(h.author), items });
  });
  return out.sort(compareEvents);
}

function parseComments(comments: unknown): ParsedComment[] {
  const out: ParsedComment[] = [];
  const seen = new Set<string>();
  asList(comments).forEach((c, index) => {
    if (!isRecord(c)) return;
    const at = readTimestamp(c, 'created');
    if (at === null) return;
    const id = idString(c.id);
    if (id !== null) {
      if (seen.has(id)) return;
      seen.add(id);
    }
    out.push({
      hid: historyOrdinal(c.id, index),
      at,
      author: readAuthor(c.author),
      body: c.body,
    });
  });
  return out.sort(compareEvents);
}

function isSetValue(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (typeof v === 'number') return Number.isFinite(v);
  return true;
}

function arrayLength(v: unknown): number {
  return Array.isArray(v) ? v.length : 0;
}

/** Name of the issue's resolution (a token such as "Done" / "Won't Do"), or null. */
function currentResolution(fields: Record<string, unknown>): string | null {
  const r = fields.resolution;
  return isRecord(r) ? readText(r, 'name') : null;
}

function trimmedOrNull(s: string | null): string | null {
  if (s === null) return null;
  const t = s.trim();
  return t === '' ? null : t;
}

export function normalizeIssue(
  raw: RawIssue,
  histories: readonly RawHistory[],
  comments: readonly RawComment[] | undefined,
  ctx: NormalizeContext,
): NormIssue {
  const rawIssue: unknown = raw;
  const issue = isRecord(rawIssue) ? rawIssue : {};
  const fieldsRaw = issue.fields;
  const fields = isRecord(fieldsRaw) ? fieldsRaw : {};

  const classify = makeItemClassifier(ctx.fields);

  // ── 1. Parse + order + (EC-16) truncate the changelog ──────────────────────────────────────────────────────────
  const allHistories = parseHistories(histories, classify);
  const truncated = allHistories.length > CONSTANTS.MAX_HISTORIES;
  const parsed = truncated
    ? allHistories.slice(allHistories.length - CONSTANTS.MAX_HISTORIES)
    : allHistories;

  // ── 2. Comments (explicit list, else the ones embedded in the issue) ───────────────────────────────────────────
  const commentSource: unknown =
    comments ?? (isRecord(fields.comment) ? fields.comment.comments : undefined);
  const parsedComments = parseComments(commentSource);

  // ── 3. Agent identity (see header comment) ─────────────────────────────────────────────────────────────────────
  const appIds = new Set<string>(ctx.agentAccountIds);
  const noteApp = (a: Author): void => {
    if (a.accountType === 'app' && a.accountId !== null) appIds.add(a.accountId);
  };
  // identities are learned from EVERY history, including ones dropped by truncation
  for (const h of allHistories) noteApp(h.author);
  for (const c of parsedComments) noteApp(c.author);
  noteApp(readAuthor(fields.assignee));

  const tokenCache = new Map<string, ActorTok>();
  const tok = (accountId: string | null): ActorTok => {
    const id = accountId ?? ANONYMOUS_ACCOUNT;
    let t = tokenCache.get(id);
    if (t === undefined) {
      t = asActorTok(ctx.tokenize(id));
      tokenCache.set(id, t);
    }
    return t;
  };

  // ── 4. Moves (EC-05): everything up to the last project/key change belongs to a different project ──────────────
  let lastMoveAt: Ms | null = null;
  for (const h of parsed) {
    if (h.items.some((i) => i.kind === 'move')) lastMoveAt = h.at;
  }
  const moved = lastMoveAt !== null;
  const isPreMove = (at: Ms): boolean => lastMoveAt !== null && at <= lastMoveAt;

  // ── 5. Resolution carry-forward (initial value = first event's `from`, else the current resolution) ────────────
  let resolution: string | null = currentResolution(fields);
  for (const h of parsed) {
    const first = h.items.find((i) => i.kind === 'resolution');
    if (first !== undefined) {
      resolution = trimmedOrNull(first.fromStr);
      break;
    }
  }

  // ── 6. Walk histories once, in order, and collect events ───────────────────────────────────────────────────────
  const statusEvents: StatusEvent[] = [];
  const assigneeEvents: AssigneeEvent[] = [];
  const scopeEvents: ScopeEvent[] = [];
  const flagEvents: FlagEvent[] = [];
  const descLenEvents: LenEvent[] = [];
  const acLenEvents: LenEvent[] = [];
  const assigneeObs: PresenceObservation[] = [];
  const estimateObs: PresenceObservation[] = [];
  const parentObs: PresenceObservation[] = [];
  const componentDeltas: CountEvent[] = [];
  const fixVersionDeltas: CountEvent[] = [];
  const labelDeltas: CountEvent[] = [];
  const linkDeltas: CountEvent[] = [];
  const attachmentDeltas: CountEvent[] = [];
  let lastDroppedStatusTo: string | null = null;

  const countDelta = (item: ParsedItem): number => {
    const from = fromIsSet(item);
    const to = toIsSet(item);
    if (to && !from) return 1;
    if (from && !to) return -1;
    return 0;
  };

  for (const h of parsed) {
    const { at, hid } = h;
    const actor = tok(h.author.accountId);
    const keep = !isPreMove(at);

    // resolution first: `resolutionAfter` is the value after ALL items of the same history
    for (const item of h.items) {
      if (item.kind === 'resolution') resolution = trimmedOrNull(item.toStr);
    }

    for (const item of h.items) {
      switch (item.kind) {
        case 'status': {
          if (item.to === null || item.from === null) break; // unusable: needs both ends
          if (keep) {
            statusEvents.push({
              at,
              hid,
              actor,
              fromId: item.from,
              toId: item.to,
              resolutionAfter: resolution,
            });
          } else {
            lastDroppedStatusTo = item.to;
          }
          break;
        }
        case 'assignee': {
          const fromSet = fromIsSet(item);
          const toSet = toIsSet(item);
          if (!fromSet && !toSet) break; // null → null: nothing changed
          assigneeObs.push({ at, hid, key: 'assignee', fromSet, toSet });
          if (keep) {
            const target = item.to;
            assigneeEvents.push({
              at,
              hid,
              actor,
              // assigned but the account id is missing (anonymised user): still an assignment, to an anonymous token
              toId: toSet ? tok(target) : null,
              toIsAgent: target !== null && appIds.has(target),
            });
          }
          break;
        }
        case 'description': {
          const from = measureHistoryString(item.fromStr);
          const to = measureHistoryString(item.toStr);
          descLenEvents.push(lenEvent(at, hid, from, to));
          if (keep) {
            scopeEvents.push({ at, hid, kind: 'description', fromLen: from.len, toLen: to.len });
          }
          break;
        }
        case 'ac': {
          const from = measureHistoryString(item.fromStr);
          const to = measureHistoryString(item.toStr);
          acLenEvents.push(lenEvent(at, hid, from, to));
          if (keep) scopeEvents.push({ at, hid, kind: 'ac', fromLen: from.len, toLen: to.len });
          break;
        }
        case 'summary': {
          if (keep) {
            scopeEvents.push({
              at,
              hid,
              kind: 'summary',
              fromLen: measureHistoryString(item.fromStr).len,
              toLen: measureHistoryString(item.toStr).len,
            });
          }
          break;
        }
        case 'flag': {
          if (keep) flagEvents.push({ at, hid, set: toIsSet(item) });
          break;
        }
        case 'component':
          componentDeltas.push({ at, hid, delta: countDelta(item) });
          break;
        case 'fixVersion':
          fixVersionDeltas.push({ at, hid, delta: countDelta(item) });
          break;
        case 'link':
          linkDeltas.push({ at, hid, delta: countDelta(item) });
          break;
        case 'attachment':
          attachmentDeltas.push({ at, hid, delta: countDelta(item) });
          break;
        case 'labels':
          labelDeltas.push({ at, hid, delta: tokenCount(item.toStr) - tokenCount(item.fromStr) });
          break;
        case 'parent':
          parentObs.push({
            at,
            hid,
            key: item.fieldKey,
            fromSet: fromIsSet(item),
            toSet: toIsSet(item),
          });
          break;
        case 'estimate':
          estimateObs.push({
            at,
            hid,
            key: item.fieldKey,
            fromSet: fromIsSet(item),
            toSet: toIsSet(item),
          });
          break;
        case 'resolution':
        case 'move':
        case null:
          break;
      }
    }
  }

  // ── 7. Status anchors ──────────────────────────────────────────────────────────────────────────────────────────
  const statusField = fields.status;
  const currentStatusId =
    (isRecord(statusField) ? idString(statusField.id) : null) ??
    statusEvents[statusEvents.length - 1]?.toId ??
    '';
  let initialStatusId: string;
  if (moved && lastDroppedStatusTo !== null) initialStatusId = lastDroppedStatusTo;
  else initialStatusId = statusEvents[0]?.fromId ?? currentStatusId;

  // ── 8. Comments → signals (text measured then dropped) ─────────────────────────────────────────────────────────
  const commentSigs: CommentSig[] = parsedComments.map((c) => {
    const type = c.author.accountType;
    return {
      at: c.at,
      author: tok(c.author.accountId),
      authorType: type === 'atlassian' || type === 'app' || type === 'customer' ? type : 'unknown',
      questions: countQuestions(adfToText(c.body), ctx.extraLexicon),
      isAgentAuthor: c.author.accountId !== null && appIds.has(c.author.accountId),
    };
  });

  // ── 9. Feature timelines ───────────────────────────────────────────────────────────────────────────────────────
  const features: Partial<Record<FeatureId, FeatureTimeline>> = {};

  const descTimeline = lenTimeline(measureField(fields.description), descLenEvents);
  features.description_ok = descTimeline;
  features.acceptance_criteria = {
    kind: 'ac',
    ...(ctx.fields.acFieldId !== undefined
      ? { field: lenTimeline(measureField(fields[ctx.fields.acFieldId]), acLenEvents) }
      : {}),
    description: descTimeline,
  };

  if (ctx.fields.estimateFieldIds.length > 0) {
    const current = ctx.fields.estimateFieldIds.some((id) => isSetValue(fields[id]));
    features.estimate = presenceTimeline(estimateObs, current);
  }

  features.assignee_set = presenceTimeline(assigneeObs, isRecord(fields.assignee));

  // EC-14: components / fix versions are project-type specific. Absent from `fields` AND never touched ⇒ not
  // detectable (rather than "missing"). Labels, links and attachments exist in every Jira project type.
  if (Array.isArray(fields.components) || componentDeltas.length > 0) {
    features.component = countTimeline(arrayLength(fields.components), nonZero(componentDeltas));
  }
  if (Array.isArray(fields.fixVersions) || fixVersionDeltas.length > 0) {
    features.fix_version = countTimeline(
      arrayLength(fields.fixVersions),
      nonZero(fixVersionDeltas),
    );
  }
  features.labels = countTimeline(arrayLength(fields.labels), nonZero(labelDeltas));
  features.issue_links = countTimeline(arrayLength(fields.issuelinks), nonZero(linkDeltas));
  features.attachment = countTimeline(arrayLength(fields.attachment), nonZero(attachmentDeltas));

  const legacyEpic =
    ctx.fields.epicLinkFieldId !== undefined && isSetValue(fields[ctx.fields.epicLinkFieldId]);
  const parentNow = isSetValue(fields.parent) || legacyEpic;
  if (parentNow || parentObs.length > 0) {
    features.parent_link = presenceTimeline(parentObs, parentNow);
  }

  // ── 10. Identity & scalars ─────────────────────────────────────────────────────────────────────────────────────
  const issueType = fields.issuetype;
  // `created` missing/unparseable: fall back to the earliest observed activity, else 0.
  const firstHistoryAt = parsed[0]?.at;
  const firstCommentAt = parsedComments[0]?.at;
  const createdAt =
    readTimestamp(fields, 'created') ??
    Math.min(firstHistoryAt ?? firstCommentAt ?? 0, firstCommentAt ?? firstHistoryAt ?? 0);

  return {
    id: asIssueId(idString(issue.id) ?? ''),
    key: readText(issue, 'key') ?? '',
    typeName: isRecord(issueType) ? (readText(issueType, 'name') ?? '') : '',
    createdAt,
    moved,
    truncated,
    statusEvents,
    assigneeEvents,
    scopeEvents,
    flagEvents,
    comments: commentSigs,
    features,
    currentStatusId,
    initialStatusId,
  };
}

function nonZero(events: readonly CountEvent[]): CountEvent[] {
  return events.filter((e) => e.delta !== 0);
}
