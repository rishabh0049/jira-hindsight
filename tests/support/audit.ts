/** Helpers shared by the audit regressions. */
import { chunkIds, loadPlan } from '@/app/sync/plan';
import type { TestApp } from './harness';

/** Issue ids of chunk `n` of a run (from the persisted plan). */
export async function plannedIds(app: TestApp, runId: string, n: number): Promise<string[]> {
  const plan = await loadPlan(app.deps, runId);
  if (!plan.success) throw new Error('plan');
  return chunkIds(plan.data, n);
}
