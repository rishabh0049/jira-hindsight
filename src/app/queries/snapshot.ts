/**
 * Snapshot access for read use-cases. Live mode reads the published snapshot (manifest → exact keys);
 * sample mode generates deterministically from `sampleSnapshot(1337, now)` and NEVER touches storage.
 */
import type { AggregateSnapshot, GuardDigest, ReplayDigest } from '../../core/aggregate/types';
import { sampleSnapshot } from '../../core/sample';
import type { SnapshotMeta } from '../../shared/defs';
import { failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { loadSnapshot } from '../publish/manifest';
import type { SnapshotParts } from '../publish/manifest';
import type { SnapshotManifest } from '../records';
import type { QueryDeps } from './common';

export const SAMPLE_SEED = 1337;

export interface SnapshotView {
  source: 'live' | 'sample';
  seq: number;
  computedAt: number;
  /** Live only. */
  manifest?: SnapshotManifest;
  agg?: AggregateSnapshot;
  guard?: GuardDigest;
  replay?: ReplayDigest;
}

export function metaOf(view: SnapshotView): SnapshotMeta {
  return { seq: view.seq, computedAt: view.computedAt, source: view.source };
}

export async function loadView(
  deps: QueryDeps,
  projectKey: string,
  mode: 'live' | 'sample',
  parts: SnapshotParts,
): Promise<Result<SnapshotView>> {
  if (mode === 'sample') {
    const now = deps.clock.now();
    const s = sampleSnapshot(SAMPLE_SEED, now);
    return ok({
      source: 'sample',
      seq: 0,
      computedAt: now,
      agg: s.agg,
      guard: s.guard,
      replay: s.replay,
    });
  }
  const loaded = await loadSnapshot(deps, projectKey, parts);
  if (!loaded.success) return loaded;
  if (loaded.data === undefined) {
    return failWith('NOT_SYNCED', 'This project has not been synced yet. Run a sync first.');
  }
  const { manifest, agg, guard, replay } = loaded.data;
  return ok({
    source: 'live',
    seq: manifest.seq,
    computedAt: manifest.computedAt,
    manifest,
    ...(agg === undefined ? {} : { agg }),
    ...(guard === undefined ? {} : { guard }),
    ...(replay === undefined ? {} : { replay }),
  });
}

const KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;

/** Resolves ids → keys through the viewer's permissions (asUser, ONE call). Hidden ids are simply absent. */
export async function resolveKeyMap(
  deps: QueryDeps,
  fn: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const wanted = [...new Set(ids)].filter((id) => /^\d{1,18}$/.test(id));
  if (wanted.length === 0) return out;
  const r = await deps.jira.resolveKeys(wanted, { as: 'user', timeoutMs: 10_000 });
  if (!r.success) {
    deps.logger.warn(`[queries.${fn}] example keys unavailable`, { kind: r.error.kind });
    return out;
  }
  const asked = new Set(wanted);
  for (const x of r.data.data) {
    if (asked.has(x.id) && KEY_RE.test(x.key)) out.set(x.id, x.key);
  }
  return out;
}

/** Keys for `ids` (in `ids` order), only those present in the permission-filtered map; ≤ `limit`. */
export function keysFor(
  map: ReadonlyMap<string, string>,
  ids: readonly string[],
  limit: number,
): string[] {
  const keys: string[] = [];
  for (const id of ids) {
    const key = map.get(id);
    if (key !== undefined && !keys.includes(key)) keys.push(key);
  }
  return keys.slice(0, limit);
}
