/**
 * Chunk plan: the ascending list of issue ids a run will process, partitioned positionally into chunks of
 * CHUNK_SIZE. Persisted (delta-encoded) so a paused/crashed run can re-push exactly the missing chunks.
 */
import { appError, fail, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import { Keys, TTL } from '../keys';
import { PlanSchema } from '../records';
import type { Plan } from '../records';
import { readValidated } from '../store';

export function encodePlan(ascendingIds: readonly string[], chunkSize: number): Plan {
  const deltas: number[] = [];
  let prev = 0;
  for (const id of ascendingIds) {
    const n = Number(id);
    deltas.push(n - prev);
    prev = n;
  }
  return { chunkSize, deltas };
}

export function planIds(plan: Plan): string[] {
  const out: string[] = [];
  let acc = 0;
  for (const d of plan.deltas) {
    acc += d;
    out.push(String(acc));
  }
  return out;
}

export function chunkCount(plan: Plan): number {
  return Math.ceil(plan.deltas.length / plan.chunkSize);
}

/** Ids of chunk `n`. Pass `decoded` (= `planIds(plan)`) when slicing many chunks: decoding is O(total ids). */
export function chunkIds(
  plan: Plan,
  n: number,
  decoded: readonly string[] = planIds(plan),
): string[] {
  return decoded.slice(n * plan.chunkSize, (n + 1) * plan.chunkSize);
}

export function partitionIds(ascendingIds: readonly string[], chunkSize: number): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ascendingIds.length; i += chunkSize)
    out.push(ascendingIds.slice(i, i + chunkSize));
  return out;
}

export async function savePlan(
  deps: Pick<AppDeps, 'storage'>,
  runId: string,
  plan: Plan,
): Promise<Result<void>> {
  return deps.storage.set(Keys.plan(runId), plan, { ttlSeconds: TTL.plan });
}

export async function loadPlan(
  deps: Pick<AppDeps, 'storage'>,
  runId: string,
): Promise<Result<Plan>> {
  const r = await readValidated(deps.storage, Keys.plan(runId), PlanSchema);
  if (!r.success) return r;
  if (r.data === undefined) {
    return fail(appError('NOT_FOUND', 'The run plan expired.', { retryable: false }));
  }
  return ok(r.data);
}
