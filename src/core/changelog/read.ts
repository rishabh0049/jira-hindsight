/**
 * Defensive readers for Jira payloads. Core never trusts the shape handed to it (adapters validate, but a field
 * can still be `null`, a number, a missing key…), so everything here is total and side-effect free.
 *
 * GOTCHA: `ChangeDetails.toString` is a real JSON key. When absent, `item.toString` is `Object.prototype.toString`
 * (a function!). It must only ever be read through {@link readOwnString}.
 */
import { adfToText } from '../text/adf';
import { hasAcceptanceCriteria } from '../text/criteria';
import { parseJiraTimestamp } from './time';
import type { FieldMap } from '../types';

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The value of an OWN string property, else null (never walks the prototype chain: see GOTCHA above). */
export function readOwnString(obj: unknown, key: string): string | null {
  if (typeof obj !== 'object' || obj === null || !Object.hasOwn(obj, key)) return null;
  const v = (obj as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : null;
}

/** Non-empty trimmed string, or null. */
export function readText(obj: unknown, key: string): string | null {
  const v = readOwnString(obj, key);
  if (v === null) return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/** An identifier given as a non-empty string or a finite number (Jira ids are numeric strings, junk is not). */
export function idString(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim();
    return t === '' ? null : t;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

/** An OWN property that is an identifier (non-empty string or finite number), else null. */
export function readOwnId(obj: unknown, key: string): string | null {
  if (typeof obj !== 'object' || obj === null || !Object.hasOwn(obj, key)) return null;
  return idString((obj as Record<string, unknown>)[key]);
}

/** Numeric history id for tie-breaking; non-numeric / blank ids fall back to the original index. */
export function historyOrdinal(id: unknown, index: number): number {
  const s = idString(id);
  if (s === null) return index;
  const n = Number(s);
  return Number.isFinite(n) ? n : index;
}

/** Number of whitespace-separated tokens (Jira stores `labels` changes as space-separated strings). */
export function tokenCount(s: string | null): number {
  if (s === null) return 0;
  const t = s.trim();
  return t === '' ? 0 : t.split(/\s+/).length;
}

// ───────────────────────────── Text measurement (text is measured, then discarded) ─────────────────────────────

export interface TextStats {
  len: number;
  hasAC: boolean;
}

export const EMPTY_TEXT_STATS: TextStats = { len: 0, hasAC: false };

export function measureText(text: string): TextStats {
  const t = text.trim();
  return { len: t.length, hasAC: hasAcceptanceCriteria(t) };
}

/** Current value of a description-like field: ADF object, plain string, or absent. */
export function measureField(value: unknown): TextStats {
  if (value === null || value === undefined) return EMPTY_TEXT_STATS;
  return measureText(adfToText(value, { full: true }));
}

const ADF_JSON_HINT = /"type"\s*:\s*"doc"/;

/**
 * Text from a changelog `fromString`/`toString`. Jira normally sends plain text here, but if a (future) API
 * version sends the ADF document as a JSON string, render it instead of measuring its JSON syntax.
 */
export function measureHistoryString(s: string | null): TextStats {
  if (s === null) return EMPTY_TEXT_STATS;
  const head = s.trimStart();
  if (head.startsWith('{') && ADF_JSON_HINT.test(head.slice(0, 200))) {
    try {
      return measureText(adfToText(JSON.parse(head) as unknown, { full: true }));
    } catch {
      // not JSON after all: measure the raw text below
    }
  }
  return measureText(s);
}

// ───────────────────────────── Change items ─────────────────────────────

export type ItemKind =
  | 'status'
  | 'assignee'
  | 'resolution'
  | 'description'
  | 'summary'
  | 'ac'
  | 'flag'
  | 'component'
  | 'fixVersion'
  | 'labels'
  | 'link'
  | 'attachment'
  | 'parent'
  | 'estimate'
  | 'move';

export interface ParsedItem {
  kind: ItemKind | null;
  /** `fieldId || field` — identity of the underlying Jira field (several fields may feed one feature). */
  fieldKey: string;
  from: string | null;
  to: string | null;
  fromStr: string | null;
  toStr: string | null;
}

const KIND_BY_ID: ReadonlyMap<string, ItemKind> = new Map<string, ItemKind>([
  ['status', 'status'],
  ['assignee', 'assignee'],
  ['resolution', 'resolution'],
  ['description', 'description'],
  ['summary', 'summary'],
  ['components', 'component'],
  ['fixVersions', 'fixVersion'],
  ['labels', 'labels'],
  ['issuelinks', 'link'],
  ['attachment', 'attachment'],
  ['parent', 'parent'],
  ['IssueParentAssociation', 'parent'],
  ['project', 'move'],
  ['issuekey', 'move'],
]);

/** System-field display names (lower-case). Only trusted when the item is not a custom-field item. */
const KIND_BY_NAME: ReadonlyMap<string, ItemKind> = new Map<string, ItemKind>([
  ['status', 'status'],
  ['assignee', 'assignee'],
  ['resolution', 'resolution'],
  ['description', 'description'],
  ['summary', 'summary'],
  ['component', 'component'],
  ['fix version', 'fixVersion'],
  ['labels', 'labels'],
  ['link', 'link'],
  ['attachment', 'attachment'],
  ['parent', 'parent'],
  ['issueparentassociation', 'parent'],
  ['key', 'move'],
  ['project', 'move'],
]);

/** Custom fields that are recognised by NAME (they are custom fields in Jira, so the guard above must not apply). */
const CUSTOM_KIND_BY_NAME: ReadonlyMap<string, ItemKind> = new Map<string, ItemKind>([
  ['flagged', 'flag'],
  ['epic link', 'parent'],
]);

export type ItemClassifier = (item: unknown) => ParsedItem | null;

/** Builds a classifier bound to the field catalogue facts of this run. */
export function makeItemClassifier(fields: FieldMap): ItemClassifier {
  const estimateIds = new Set(fields.estimateFieldIds);
  return (raw: unknown): ParsedItem | null => {
    if (!isRecord(raw)) return null;
    const item = raw;
    const fieldId = readText(item, 'fieldId') ?? '';
    const field = (readText(item, 'field') ?? '').normalize('NFKC').toLowerCase();
    const isCustom = readText(item, 'fieldtype')?.toLowerCase() === 'custom';

    let kind: ItemKind | null = null;
    if (fieldId !== '') {
      if (fields.acFieldId === fieldId) kind = 'ac';
      else if (estimateIds.has(fieldId)) kind = 'estimate';
      else if (fields.flaggedFieldId === fieldId) kind = 'flag';
      else if (fields.epicLinkFieldId === fieldId) kind = 'parent';
      else if (!isCustom) kind = KIND_BY_ID.get(fieldId) ?? null;
    }
    if (kind === null && field !== '') {
      kind =
        CUSTOM_KIND_BY_NAME.get(field) ?? (isCustom ? null : (KIND_BY_NAME.get(field) ?? null));
    }
    return {
      kind,
      fieldKey: fieldId !== '' ? fieldId : field,
      from: readOwnId(item, 'from'),
      to: readOwnId(item, 'to'),
      fromStr: readOwnString(item, 'fromString'),
      toStr: readOwnString(item, 'toString'),
    };
  };
}

const nonEmpty = (s: string | null): boolean => s !== null && s.trim() !== '';

/** The "from" side of the item holds a value (id or display string). */
export function fromIsSet(item: ParsedItem): boolean {
  return item.from !== null || nonEmpty(item.fromStr);
}

/** The "to" side of the item holds a value (id or display string). */
export function toIsSet(item: ParsedItem): boolean {
  return item.to !== null || nonEmpty(item.toStr);
}

// ───────────────────────────── Timestamps ─────────────────────────────

export function readTimestamp(obj: unknown, key: string): number | null {
  const s = readOwnString(obj, key);
  return s === null ? null : parseJiraTimestamp(s);
}
