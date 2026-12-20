/**
 * Garbage collection of superseded snapshot keys (plan/05 §3.3 step 9) with a write-ahead inventory:
 * keys are added to `inv:{PK}` BEFORE they are written, so a crash between block writes and publish (FT-04) leaves
 * orphans that the next GC pass finds — they are in the inventory but not referenced by the live manifests.
 * One previous generation is kept so in-flight readers of seq N−1 are not broken.
 */
import { failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import { Keys } from '../keys';
import { InventorySchema } from '../records';
import type { SnapshotManifest } from '../records';
import { readValidated } from '../store';

export function referencedKeys(projectKey: string, m: SnapshotManifest | undefined): Set<string> {
  const keys = new Set<string>();
  if (m === undefined) return keys;
  keys.add(m.keys.agg);
  keys.add(m.keys.gd);
  keys.add(m.keys.rp);
  for (const [shard, ver] of Object.entries(m.shardVer)) {
    keys.add(Keys.block(projectKey, Number(shard), ver));
  }
  return keys;
}

export async function loadInventory(
  deps: Pick<AppDeps, 'storage'>,
  projectKey: string,
): Promise<Result<string[]>> {
  const inv = await readValidated(deps.storage, Keys.inventory(projectKey), InventorySchema);
  if (!inv.success) return inv;
  return ok(inv.data?.keys ?? []);
}

/** Write-ahead: record intent to write `newKeys` (blocking — without it orphans could leak). */
export async function recordIntent(
  deps: Pick<AppDeps, 'storage'>,
  projectKey: string,
  newKeys: readonly string[],
): Promise<Result<string[]>> {
  const existing = await loadInventory(deps, projectKey);
  if (!existing.success) return existing;
  const union = [...new Set([...existing.data, ...newKeys])].sort();
  if (union.length > 2000) {
    return failWith('STORAGE_LIMIT', 'Inventory overflow; run a full sync to reset.');
  }
  const written = await deps.storage.set(Keys.inventory(projectKey), { keys: union });
  if (!written.success) return written;
  return ok(union);
}

/** Deletes inventory keys not referenced by the current or previous manifest. Non-blocking for the caller. */
export async function collectGarbage(
  deps: Pick<AppDeps, 'storage' | 'logger'>,
  projectKey: string,
  inventory: readonly string[],
  current: SnapshotManifest,
  prev: SnapshotManifest | undefined,
): Promise<Result<{ deleted: number }>> {
  const keep = new Set([
    ...referencedKeys(projectKey, current),
    ...referencedKeys(projectKey, prev),
  ]);
  const garbage = inventory.filter((k) => !keep.has(k));
  let deleted = 0;
  const failed: string[] = [];
  for (let i = 0; i < garbage.length; i += 25) {
    const batch = garbage.slice(i, i + 25);
    const r = await deps.storage.transact(batch.map((key) => ({ type: 'delete' as const, key })));
    if (r.success) deleted += batch.length;
    else {
      failed.push(...batch);
      deps.logger.warn('[gc.collectGarbage] delete batch failed', {
        project: projectKey,
        code: r.error.code,
      });
    }
  }
  const nextInventory = [...new Set([...keep, ...failed])].sort();
  const written = await deps.storage.set(Keys.inventory(projectKey), { keys: nextInventory });
  if (!written.success) return written;
  return ok({ deleted });
}
