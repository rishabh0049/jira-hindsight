/**
 * Columnar instance block (plan/04 §10) — the JSON that gets gzipped.
 *
 *   { v: 1, base, edges: [EdgeId…], n, cols: { issue, at, edge, flags, score, q, re, present, detect } }
 *
 * One entry per instance in every column (row i = column[i]), in the caller's order:
 *   issue    numeric Jira issue id (the decimal string round-trips exactly)
 *   at       MILLISECONDS offset from `base` (= min(at)); ms (not s) so `instanceKey` identity survives the round trip
 *   edge     index into `edges`
 *   flags    u16: closed, bulk, exposed, bounce, reopen, clarify, scope, reassign, blocked (bits 0..8)
 *   score    0..100
 *   q        Σ questions
 *   re       reassignCount
 *   present  u16 feature bitmask, detect  u16 feature bitmask
 * `bk` (the bulk token, derived from an actor) is never serialised.
 *
 * `packBlock`/`unpackBlock` are pure data transforms with full validation and NO compression, so they are testable
 * without a gzip implementation. Every failure is a `Result`, never an exception.
 */
import { z } from 'zod';
import { failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { SIGNALS, parseEdgeId } from '../constants';
import type { EdgeId } from '../constants';
import { asIssueId } from '../types';
import { corrupt } from './errors';
import type { Instance } from '../types';

export const BLOCK_VERSION = 1;
/** Hard cap on rows per block (a 200 KiB block holds a few ten thousand at most). */
export const MAX_BLOCK_INSTANCES = 1_000_000;

const BIT_CLOSED = 1 << 0;
const BIT_BULK = 1 << 1;
const BIT_EXPOSED = 1 << 2;
const SIGNAL_SHIFT = 3;
const FLAGS_LIMIT = 1 << (SIGNAL_SHIFT + SIGNALS.length); // 512: bits 9..15 are reserved
const U16_MAX = 0xffff;
const U8_MAX = 0xff;
/** Upper bound of the edge table: only 15 forward real-stage pairs + 5 `→agent` edges exist; leave generous slack. */
const MAX_EDGES = 64;

/** Column name → inclusive maximum of every (non-negative integer) cell. */
const COLUMN_MAX = {
  issue: Number.MAX_SAFE_INTEGER,
  at: Number.MAX_SAFE_INTEGER,
  edge: MAX_EDGES - 1,
  flags: FLAGS_LIMIT - 1,
  score: 100,
  q: U8_MAX,
  re: U16_MAX,
  present: U16_MAX,
  detect: U16_MAX,
} as const;
type ColumnName = keyof typeof COLUMN_MAX;
const COLUMN_NAMES = [
  'issue',
  'at',
  'edge',
  'flags',
  'score',
  'q',
  're',
  'present',
  'detect',
] as const;

export interface BlockPayload {
  v: typeof BLOCK_VERSION;
  base: number;
  edges: EdgeId[];
  n: number;
  cols: Record<ColumnName, number[]>;
}

/** A column is only checked to be an array here; cells are validated by `isIntColumn` with early exit. */
const columnShape = z.custom<unknown[]>((v) => Array.isArray(v));

/**
 * Header schema. Column CONTENTS are deliberately not walked by zod: a corrupt block with millions of bad cells would
 * make zod allocate one issue object per cell. `isIntColumn` stops at the first bad cell instead (O(1) extra memory).
 */
export const BlockSchema = z.strictObject({
  v: z.literal(BLOCK_VERSION),
  base: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  edges: z.array(z.string().max(32)).max(MAX_EDGES),
  n: z.number().int().min(0).max(MAX_BLOCK_INSTANCES),
  cols: z.strictObject({
    issue: columnShape,
    at: columnShape,
    edge: columnShape,
    flags: columnShape,
    score: columnShape,
    q: columnShape,
    re: columnShape,
    present: columnShape,
    detect: columnShape,
  }),
});

function isIntColumn(col: readonly unknown[], max: number): col is number[] {
  for (const v of col) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > max) return false;
  }
  return true;
}

const invalidInstance = (index: number, field: string): Result<never> =>
  failWith('INTERNAL', 'Instance cannot be encoded', { details: { index, field } });

/** Column read; every column length was verified to equal `n` before any row is read. */
// eslint-disable-next-line @typescript-eslint/non-nullable-type-assertion-style -- `!` is banned in src; length verified
const cell = (col: readonly number[], row: number): number => col[row] as number;

const isInt = (v: number, min: number, max: number): boolean =>
  Number.isInteger(v) && v >= min && v <= max;

/** Jira issue ids are positive decimal integers; anything that would not round-trip exactly is rejected. */
function issueNumber(id: string): number | null {
  const n = Number(id);
  return Number.isSafeInteger(n) && n >= 0 && String(n) === id ? n : null;
}

export function packBlock(instances: readonly Instance[]): Result<BlockPayload> {
  const n = instances.length;
  if (n > MAX_BLOCK_INSTANCES) {
    return failWith('STORAGE_LIMIT', 'Too many instances for one block', {
      details: { instances: n, max: MAX_BLOCK_INSTANCES },
    });
  }
  let base = Number.MAX_SAFE_INTEGER;
  for (const i of instances) if (i.at < base) base = i.at;
  if (n === 0) base = 0;

  const edgeIndex = new Map<string, number>();
  const edges: EdgeId[] = [];
  const cols: Record<ColumnName, number[]> = {
    issue: [],
    at: [],
    edge: [],
    flags: [],
    score: [],
    q: [],
    re: [],
    present: [],
    detect: [],
  };

  let index = 0;
  for (const i of instances) {
    const issue = issueNumber(i.issueId);
    if (issue === null) return invalidInstance(index, 'issueId');
    if (!isInt(i.at, 0, Number.MAX_SAFE_INTEGER)) return invalidInstance(index, 'at');
    if (!isInt(i.score, 0, 100)) return invalidInstance(index, 'score');
    if (!isInt(i.questions, 0, U8_MAX)) return invalidInstance(index, 'questions');
    if (!isInt(i.reassignCount, 0, U16_MAX)) return invalidInstance(index, 'reassignCount');
    if (!isInt(i.present, 0, U16_MAX)) return invalidInstance(index, 'present');
    if (!isInt(i.detect, 0, U16_MAX)) return invalidInstance(index, 'detect');

    const edge = `${i.from}>${i.to}`;
    if (parseEdgeId(edge) === null) return invalidInstance(index, 'edge');
    let ei = edgeIndex.get(edge);
    if (ei === undefined) {
      ei = edges.length; // a legal edge table never exceeds 20 entries (see MAX_EDGES)
      edgeIndex.set(edge, ei);
      edges.push(edge as EdgeId);
    }

    let flags =
      (i.closed ? BIT_CLOSED : 0) | (i.bulk ? BIT_BULK : 0) | (i.exposed ? BIT_EXPOSED : 0);
    for (const s of i.signals) {
      const bit = SIGNALS.indexOf(s);
      if (bit < 0) return invalidInstance(index, 'signals');
      flags |= 1 << (SIGNAL_SHIFT + bit);
    }

    cols.issue.push(issue);
    cols.at.push(i.at - base); // ≥ 0 because base = min(at); both are safe integers
    cols.edge.push(ei);
    cols.flags.push(flags);
    cols.score.push(i.score);
    cols.q.push(i.questions);
    cols.re.push(i.reassignCount);
    cols.present.push(i.present);
    cols.detect.push(i.detect);
    index++;
  }

  return ok({ v: BLOCK_VERSION, base, edges, n, cols });
}

export function unpackBlock(payload: unknown): Result<Instance[]> {
  const parsed = BlockSchema.safeParse(payload);
  if (!parsed.success) return corrupt('schema');
  const { base, edges, n } = parsed.data;

  const cols = {} as Record<ColumnName, number[]>;
  for (const name of COLUMN_NAMES) {
    const col = parsed.data.cols[name];
    if (col.length !== n) return corrupt('column length');
    if (!isIntColumn(col, COLUMN_MAX[name])) return corrupt('column value');
    cols[name] = col;
  }

  const edgeTable = edges.map((e) => parseEdgeId(e));

  const out: Instance[] = [];
  for (let r = 0; r < n; r++) {
    const edge = edgeTable[cell(cols.edge, r)];
    if (edge === undefined || edge === null) return corrupt('edge index');
    const at = base + cell(cols.at, r);
    if (!Number.isSafeInteger(at)) return corrupt('timestamp');
    const flags = cell(cols.flags, r);
    out.push({
      issueId: asIssueId(String(cell(cols.issue, r))),
      at,
      from: edge.from,
      to: edge.to,
      closed: (flags & BIT_CLOSED) !== 0,
      bulk: (flags & BIT_BULK) !== 0,
      exposed: (flags & BIT_EXPOSED) !== 0,
      signals: SIGNALS.filter((_, bit) => (flags & (1 << (SIGNAL_SHIFT + bit))) !== 0),
      questions: cell(cols.q, r),
      reassignCount: cell(cols.re, r),
      score: cell(cols.score, r),
      present: cell(cols.present, r),
      detect: cell(cols.detect, r),
    });
  }
  return ok(out);
}
