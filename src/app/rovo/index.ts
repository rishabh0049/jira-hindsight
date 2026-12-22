/**
 * Rovo action router (also serves remote MCP): `dispatchRovoAction`.
 *
 * Inputs are authored by an LLM and therefore HOSTILE: unknown keys, hallucinated project keys / edge ids, wrong
 * types — all become a structured `{success:false,error:{code:'VALIDATION',…}}` returned as plain JSON (never a throw).
 * `accountId` comes ONLY from `context` (SEC-01). Output is a JSON-serialisable object of numbers, enums, issue keys
 * and fixed labels (invariant I-1), hard-capped at 50 KB: the lowest-ranked list items are dropped and
 * `truncated:true` is set until it fits.
 */
import {
  RovoBriefInputSchema,
  RovoEdgeInputSchema,
  RovoLeakyInputSchema,
  RovoTrendInputSchema,
} from '../../shared/schemas';
import type { z } from 'zod';
import type { AppError, Result } from '../../shared/result';
import type { BriefDTO, EdgeDetailDTO, TrendsDTO } from '../../shared/defs';
import type { QueryDeps } from '../queries';
import { getEdgeDetail, getGuardBrief, getLeakyHandoffs, getTrends } from '../queries';
import type { LeakyDTO } from '../queries';
import { validationFailure } from '../queries/common';

export const ROVO_ACTIONS = [
  'get-handoff-brief',
  'find-leaky-handoffs',
  'explain-handoff-edge',
  'get-handoff-trend',
] as const;
export type RovoAction = (typeof ROVO_ACTIONS)[number];

export const ROVO_MAX_BYTES = 50 * 1024;
export const REMEDY_MCP =
  'Hindsight could not read this project as you. If you are using Hindsight from an external MCP client, ask a site ' +
  'admin to enable external tools for Hindsight (Admin > Apps > Connected apps) and re-authorise the connection. ' +
  'Otherwise check that you have Browse permission on the project and that the project key is correct.';

export interface RovoContext {
  accountId?: string | null | undefined;
  moduleKey?: string | null | undefined;
}

export interface RovoErrorBody {
  code: AppError['code'];
  message: string;
  retryable: boolean;
  remedy?: string;
  details?: { fieldErrors?: Record<string, string[]>; reason?: string; retryAfterSec?: number };
}

export type RovoResponse =
  | { success: true; truncated: boolean; data: Record<string, unknown> }
  | { success: false; error: RovoErrorBody };

export interface RovoOptions {
  /** Test seam; production uses {@link ROVO_MAX_BYTES}. */
  maxBytes?: number;
}

function errorResponse(e: AppError): RovoResponse {
  const reason = typeof e.details?.reason === 'string' ? e.details.reason : undefined;
  const fe = e.details?.fieldErrors;
  const fieldErrors =
    typeof fe === 'object' && fe !== null ? (fe as Record<string, string[]>) : undefined;
  const retryAfterSec =
    typeof e.details?.retryAfterSec === 'number' ? e.details.retryAfterSec : undefined;
  const details = {
    ...(fieldErrors === undefined ? {} : { fieldErrors }),
    ...(reason === undefined ? {} : { reason }),
    ...(retryAfterSec === undefined ? {} : { retryAfterSec }),
  };
  return {
    success: false,
    error: {
      code: e.code,
      message: e.message,
      retryable: e.retryable,
      ...(e.code === 'FORBIDDEN' && reason === 'inaccessible' ? { remedy: REMEDY_MCP } : {}),
      ...(Object.keys(details).length === 0 ? {} : { details }),
    },
  };
}

function isAction(v: unknown): v is RovoAction {
  return typeof v === 'string' && (ROVO_ACTIONS as readonly string[]).includes(v);
}

function actionFromKey(key: unknown): RovoAction | undefined {
  if (typeof key !== 'string') return undefined;
  const last = key.split(/[:/]/).pop() ?? '';
  return isAction(last) ? last : undefined;
}

/**
 * SPIKE S6: `context.moduleKey` is the documented discriminator for a shared function; whether Forge really sets it
 * (and its exact form) is unverified. When absent/unknown, infer the action from the payload shape.
 */
function inferAction(p: Record<string, unknown>): RovoAction {
  if ('issueKey' in p) return 'get-handoff-brief';
  if ('edgeId' in p && 'projectKey' in p && !('weeks' in p)) return 'explain-handoff-edge';
  if ('weeks' in p) return 'get-handoff-trend';
  return 'find-leaky-handoffs';
}

/** Drops platform bookkeeping (`context`) and null/empty optional values an LLM likes to send. */
function sanitizeInputs(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (k === 'context') continue; // SPIKE S6: Forge may nest platform context inside the payload
    if (v === null || v === '') continue;
    out[k] = v;
  }
  return out;
}

function moduleKeyFromPayload(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const c = (payload as { context?: unknown }).context;
  return typeof c === 'object' && c !== null ? (c as { moduleKey?: unknown }).moduleKey : undefined;
}

// ───────────── size cap ─────────────

type Json = Record<string, unknown>;
interface ListRef {
  owner: Json;
  key: string;
}

function bytes(v: unknown): number {
  return Buffer.byteLength(JSON.stringify(v), 'utf8');
}

/** Fits `data` into `maxBytes` by repeatedly dropping the LAST (lowest-ranked) item of the fattest droppable list. */
export function fitToLimit(
  data: Json,
  lists: readonly ListRef[],
  maxBytes: number,
): { data: Json; truncated: boolean } {
  let truncated = false;
  const size = (): number => bytes({ success: true, truncated: true, data });
  while (size() > maxBytes) {
    let victim: ListRef | undefined;
    let victimBytes = -1;
    for (const ref of lists) {
      const list = ref.owner[ref.key];
      if (!Array.isArray(list) || list.length === 0) continue;
      const b = bytes(list[list.length - 1]);
      if (b > victimBytes) {
        victim = ref;
        victimBytes = b;
      }
    }
    if (victim === undefined) break;
    (victim.owner[victim.key] as unknown[]).pop();
    truncated = true;
  }
  return { data, truncated };
}

function respond(data: Json, lists: readonly ListRef[], maxBytes: number): RovoResponse {
  const fitted = fitToLimit(data, lists, maxBytes);
  return { success: true, truncated: fitted.truncated, data: fitted.data };
}

// ───────────── compact outputs ─────────────

function briefOut(b: BriefDTO, max: number): RovoResponse {
  const { agentEdge, ...main } = b;
  const data: Json = JSON.parse(JSON.stringify(main)) as Json;
  const lists: ListRef[] = [
    { owner: data, key: 'exampleKeys' },
    { owner: data, key: 'commonSignals' },
    { owner: data, key: 'items' },
  ];
  if (agentEdge !== undefined) {
    const agent = JSON.parse(JSON.stringify(agentEdge)) as Json;
    data.agentEdge = agent;
    lists.unshift(
      { owner: agent, key: 'exampleKeys' },
      { owner: agent, key: 'commonSignals' },
      { owner: agent, key: 'items' },
    );
  }
  return respond(data, lists, max);
}

function leakyOut(d: LeakyDTO, max: number): RovoResponse {
  const data = JSON.parse(JSON.stringify(d)) as Json;
  return respond(data, [{ owner: data, key: 'edges' }], max);
}

function edgeOut(d: EdgeDetailDTO, max: number): RovoResponse {
  const data = JSON.parse(JSON.stringify(d)) as Json;
  return respond(
    data,
    [
      { owner: data, key: 'exampleKeys' },
      { owner: data, key: 'learned' },
      { owner: data, key: 'signals' },
      { owner: data, key: 'baselineFeatures' },
    ],
    max,
  );
}

function trendOut(d: TrendsDTO, max: number): RovoResponse {
  const data = JSON.parse(JSON.stringify(d)) as Json;
  const lists: ListRef[] = [
    { owner: data, key: 'overall' },
    { owner: data, key: 'byEdge' },
  ];
  for (const e of data.byEdge as Json[]) lists.push({ owner: e, key: 'points' });
  return respond(data, lists, max);
}

function fromResult<T>(r: Result<T>, ok: (d: T) => RovoResponse): RovoResponse {
  return r.success ? ok(r.data) : errorResponse(r.error);
}

function failureOf(issues: readonly z.core.$ZodIssue[]): AppError {
  const r = validationFailure(issues);
  return r.success
    ? { code: 'VALIDATION', message: 'The request was invalid.', retryable: false }
    : r.error;
}

/**
 * Unknown keys are IGNORED (stripped), not rejected: the platform and LLM runtimes add bookkeeping fields, and a strict
 * schema turned that into a hard failure on a live site. Every KNOWN field is still validated strictly, and only
 * validated values are ever used. A rejection is logged with field NAMES only (never values).
 */
function parseInputs<S extends z.ZodType>(
  deps: Pick<QueryDeps, 'logger'>,
  action: RovoAction,
  schema: S,
  inputs: Json,
): { ok: true; value: z.infer<S> } | { ok: false; response: RovoResponse } {
  const parsed = schema.safeParse(inputs);
  if (parsed.success) return { ok: true, value: parsed.data };
  deps.logger.warn('[rovo.validation] input rejected', {
    action,
    inputKeys: Object.keys(inputs).slice(0, 20),
    failedFields: parsed.error.issues.map((i) => i.path.join('.') || '(root)').slice(0, 20),
  });
  return { ok: false, response: errorResponse(failureOf(parsed.error.issues)) };
}

export async function dispatchRovoAction(
  deps: QueryDeps,
  moduleKey: string | null | undefined,
  payload: unknown,
  context: RovoContext,
  options: RovoOptions = {},
): Promise<RovoResponse> {
  const max = options.maxBytes ?? ROVO_MAX_BYTES;
  try {
    const inputs = sanitizeInputs(payload);
    const action =
      actionFromKey(moduleKey) ??
      actionFromKey(context.moduleKey) ??
      actionFromKey(moduleKeyFromPayload(payload)) ??
      inferAction(inputs); // SPIKE S6
    const caller = { accountId: context.accountId };
    deps.logger.info('[rovo.dispatch] action', { action });

    switch (action) {
      case 'get-handoff-brief': {
        const p = parseInputs(deps, 'get-handoff-brief', RovoBriefInputSchema, inputs);
        if (!p.ok) return p.response;
        return fromResult(await getGuardBrief(deps, caller, p.value), (d) => briefOut(d, max));
      }
      case 'find-leaky-handoffs': {
        const p = parseInputs(deps, 'find-leaky-handoffs', RovoLeakyInputSchema, inputs);
        if (!p.ok) return p.response;
        const r = await getLeakyHandoffs(
          deps,
          caller,
          { projectKey: p.value.projectKey },
          p.value.limit ?? 5,
        );
        return fromResult(r, (d) => leakyOut(d, max));
      }
      case 'explain-handoff-edge': {
        const p = parseInputs(deps, 'explain-handoff-edge', RovoEdgeInputSchema, inputs);
        if (!p.ok) return p.response;
        const r = await getEdgeDetail(deps, caller, { ...p.value, mode: 'live' });
        return fromResult(r, (d) => edgeOut(d, max));
      }
      case 'get-handoff-trend': {
        const p = parseInputs(deps, 'get-handoff-trend', RovoTrendInputSchema, inputs);
        if (!p.ok) return p.response;
        const r = await getTrends(deps, caller, { ...p.value, mode: 'live' });
        return fromResult(r, (d) => trendOut(d, max));
      }
    }
  } catch (e) {
    deps.logger.error('[rovo.dispatch] unexpected error', {
      name: e instanceof Error ? e.name : 'unknown',
    });
    return {
      success: false,
      error: {
        code: 'INTERNAL',
        message: 'Something went wrong. Please try again.',
        retryable: false,
      },
    };
  }
}
