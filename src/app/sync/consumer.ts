/**
 * Queue consumer router: one Forge function (`sync-consumer`) handles every sync event type. Payloads are validated
 * with zod (never trusted), duplicates are harmless (every handler is idempotent), and the result is a `SyncOutcome`
 * the Forge handler maps to `InvocationError` when a retry is requested.
 */
import { z } from 'zod';
import { PROJECT_KEY_RE } from '../../shared/vocab';
import type { AppDeps } from '../context';
import type { SyncEvent, SyncOutcome } from '../ports/queue';
import { processChunk } from './chunk';
import { finalizeRun } from './finalize';
import { startSync } from './orchestrator';
import { resumeRun } from './resume';

const projectKey = z.string().regex(PROJECT_KEY_RE);
const runId = z.string().min(4).max(64);
const idList = z.array(z.string().regex(/^\d{1,18}$/)).max(200);

export const SyncEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('start'),
    projectKey,
    trigger: z.enum(['scheduled', 'manual', 'resume']),
  }),
  z.object({
    type: z.literal('chunk'),
    runId,
    n: z.number().int().nonnegative(),
    part: z.number().int().nonnegative(),
    projectKey,
    ids: idList,
  }),
  z.object({
    type: z.literal('finalize'),
    runId,
    projectKey,
    attempt: z.number().int().min(-1),
    chain: z
      .string()
      .regex(/^[0-9a-f]{4,16}$/)
      .optional(),
  }),
  z.object({ type: z.literal('resume'), runId, projectKey }),
]);

/** Platform retries granted to a failed (retryable) `start` event; each spawns at most one failed run record. */
const START_MAX_RETRIES = 2;

export interface ConsumerMeta {
  /** `event.retryContext?.retryCount ?? 0` — platform-level errors do not increment it. */
  retryCount: number;
}

export async function handleSyncEvent(
  deps: AppDeps,
  raw: unknown,
  meta: ConsumerMeta,
): Promise<SyncOutcome> {
  const parsed = SyncEventSchema.safeParse(raw);
  if (!parsed.success) {
    // A malformed event can never become valid: drop it (retrying would loop forever).
    deps.logger.warn('[sync.consumer] dropped malformed event', {
      issues: parsed.error.issues.length,
    });
    return { status: 'ok' };
  }
  const ev: SyncEvent = parsed.data;
  try {
    switch (ev.type) {
      case 'start': {
        const r = await startSync(deps, { projectKey: ev.projectKey, trigger: ev.trigger });
        if (!r.success) {
          // ALREADY_RUNNING is the normal outcome of duplicate scheduler deliveries.
          deps.logger.info('[sync.consumer] start did not create a run', {
            project: ev.projectKey,
            code: r.error.code,
          });
          // A transient Jira/KVS failure must not cost the project a whole day of freshness: retry the start with
          // growing delays (bounded). Contention (ALREADY_RUNNING), validation and permission errors are final.
          if (r.error.retryable && meta.retryCount < START_MAX_RETRIES) {
            return {
              status: 'retry',
              retryAfterSeconds: Math.min(900, 120 * 2 ** meta.retryCount),
              reason: r.error.code === 'RATE_LIMITED' ? 'rate_limited' : 'transient',
            };
          }
        }
        return { status: 'ok' };
      }
      case 'chunk':
        return await processChunk(deps, ev, meta.retryCount);
      case 'finalize':
        return await finalizeRun(deps, ev, meta.retryCount);
      case 'resume': {
        const r = await resumeRun(deps, ev);
        if (!r.success) {
          return meta.retryCount < 3
            ? { status: 'retry', retryAfterSeconds: 60, reason: 'transient' }
            : { status: 'ok' };
        }
        return { status: 'ok' };
      }
    }
  } catch (e) {
    deps.logger.error('[sync.consumer] unexpected error', {
      type: ev.type,
      name: e instanceof Error ? e.name : 'unknown',
    });
    return meta.retryCount < 3
      ? { status: 'retry', retryAfterSeconds: 60, reason: 'transient' }
      : { status: 'ok' };
  }
}
