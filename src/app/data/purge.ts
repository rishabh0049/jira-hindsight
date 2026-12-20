/**
 * Purge all stored data of ONE project (FR-16, EC-62, SEC-03). Leaves the install-wide `salt`/`schema` keys.
 *
 * Works on a CORRUPT manifest: nothing is parsed through a schema before deleting — raw values are only inspected
 * defensively for key names. Discovery sources (inventory, manifest, run records, run ring) are deleted LAST so a
 * partially failed purge can simply be retried. Only keys of well-known shapes belonging to this project / its own
 * runs are ever deleted (a tampered inventory cannot make us delete foreign keys).
 */
import { failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import { PROJECT_KEY_RE } from '../../shared/vocab';
import { CFG_CLAIM_GENERATIONS, Keys } from '../keys';
import { ACTIVE_RUN_STATUSES } from '../records';
import { setProjectIndexed } from '../settings/service';
import { failRun } from '../sync/fail';
import { loadRun } from '../sync/run';

type PurgeDeps = Pick<AppDeps, 'storage' | 'logger' | 'clock'>;

const BATCH = 25;
const READ_BATCH = 50;
const MAX_PARTS = 6;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const nonNegInt = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000 ? v : undefined;
const RUN_ID_RE = /^[0-9a-z]{4,64}$/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function existing(deps: PurgeDeps, keys: readonly string[]): Promise<Result<Set<string>>> {
  const found = new Set<string>();
  for (let i = 0; i < keys.length; i += READ_BATCH) {
    const r = await deps.storage.getMany<unknown>(keys.slice(i, i + READ_BATCH));
    if (!r.success) return r;
    for (const k of r.data.keys()) found.add(k);
  }
  return ok(found);
}

async function deleteAll(deps: PurgeDeps, keys: readonly string[]): Promise<Result<number>> {
  const present = await existing(deps, keys);
  if (!present.success) return present;
  const todo = [...present.data].sort();
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    const r = await deps.storage.transact(batch.map((key) => ({ type: 'delete' as const, key })));
    if (!r.success) return r;
  }
  return ok(todo.length);
}

/** Chunk-result keys of one run: `chunk:`/`cd:` for every chunk n and every continuation part (best effort). */
async function chunkKeys(deps: PurgeDeps, runId: string, chunkTotal: number): Promise<string[]> {
  const keys: string[] = [];
  let frontier = Array.from({ length: chunkTotal }, (_, n) => ({ n, part: 0 }));
  while (frontier.length > 0) {
    const markers = frontier.map((f) => Keys.chunkDone(runId, f.n, f.part));
    for (const f of frontier)
      keys.push(Keys.chunk(runId, f.n, f.part), Keys.chunkDone(runId, f.n, f.part));
    const got = new Map<string, unknown>();
    for (let i = 0; i < markers.length; i += READ_BATCH) {
      const r = await deps.storage.getMany<unknown>(markers.slice(i, i + READ_BATCH));
      if (!r.success) return keys; // best effort: TTL (7 d) reaps what we could not enumerate
      for (const [k, v] of r.data) got.set(k, v);
    }
    frontier = frontier
      .filter((f) => {
        const m = got.get(Keys.chunkDone(runId, f.n, f.part));
        return isObj(m) && m.c === true && f.part + 1 < MAX_PARTS;
      })
      .map((f) => ({ n: f.n, part: f.part + 1 }));
  }
  return keys;
}

/**
 * Fails the in-flight run (if any) so every handler that re-reads it stops: a handler that still sees an ACTIVE run
 * keeps writing (chunks, and — worst — a whole new snapshot) while we delete. Best effort: a corrupt record must not
 * block the purge.
 */
async function haltActiveRun(
  deps: PurgeDeps,
  pk: string,
  candidates: readonly unknown[],
): Promise<void> {
  for (const id of candidates) {
    if (typeof id !== 'string' || !RUN_ID_RE.test(id)) continue;
    const run = await loadRun(deps, pk, id);
    if (!run.success || run.data === undefined) continue;
    if (ACTIVE_RUN_STATUSES.has(run.data.status)) await failRun(deps, run.data, 'PURGED');
  }
}

export async function purgeProject(
  deps: PurgeDeps,
  projectKey: string,
): Promise<Result<{ deleted: number }>> {
  const pk = projectKey;
  // Defence in depth: callers validate, but a destructive service must not rely on that alone.
  if (!PROJECT_KEY_RE.test(pk)) {
    return failWith('VALIDATION', 'Invalid project key.', { details: { field: 'projectKey' } });
  }
  // pk is format-validated (PROJECT_KEY_RE) by every caller; escaped anyway.
  // eslint-disable-next-line security/detect-non-literal-regexp
  const owned = new RegExp(`^(agg|gd|rp|blk):${escapeRe(pk)}:`);

  // 1. stop the scheduler from picking the project up (non-blocking: a corrupt index must not block the purge)
  const idx = await setProjectIndexed(deps, pk, false);
  if (!idx.success) {
    deps.logger.warn('[data.purge] could not update enabled-projects index', {
      project: pk,
      code: idx.error.code,
    });
  }

  // 2. discover keys from RAW values (never schema-parsed)
  const raw = await deps.storage.getMany<unknown>([
    Keys.inventory(pk),
    Keys.manifest(pk),
    Keys.runs(pk),
    Keys.cfg(pk),
    Keys.lease(pk),
  ]);
  if (!raw.success) return raw;
  const snapshotKeys = new Set<string>();
  const inv = raw.data.get(Keys.inventory(pk));
  if (isObj(inv) && Array.isArray(inv.keys)) {
    for (const k of inv.keys) if (typeof k === 'string' && owned.test(k)) snapshotKeys.add(k);
  }
  let maxSeq = 0;
  const mf = raw.data.get(Keys.manifest(pk));
  if (isObj(mf)) {
    maxSeq = nonNegInt(mf.seq) ?? 0;
    if (isObj(mf.keys)) {
      for (const k of [mf.keys.agg, mf.keys.gd, mf.keys.rp]) {
        if (typeof k === 'string' && owned.test(k)) snapshotKeys.add(k);
      }
    }
    if (isObj(mf.shardVer)) {
      for (const [shard, ver] of Object.entries(mf.shardVer)) {
        const s = nonNegInt(Number(shard));
        const v = nonNegInt(ver);
        if (s !== undefined && v !== undefined) snapshotKeys.add(Keys.block(pk, s, v));
      }
    }
  }
  for (const k of snapshotKeys) {
    const seq = nonNegInt(Number(k.split(':')[2]));
    if (seq !== undefined && /^(agg|gd|rp):/.test(k)) maxSeq = Math.max(maxSeq, seq);
  }
  const ring = raw.data.get(Keys.runs(pk));
  const holder = raw.data.get(Keys.lease(pk));
  await haltActiveRun(deps, pk, [
    Array.isArray(ring) && isObj(ring[0]) ? ring[0].runId : undefined,
    isObj(holder) ? holder.runId : undefined,
  ]);
  // Run ids from every place that names one (ring, last published run, current lease), so one corrupt source is not fatal.
  const runIdSet = new Set<string>();
  const noteRun = (v: unknown): void => {
    if (typeof v === 'string' && RUN_ID_RE.test(v)) runIdSet.add(v);
  };
  if (Array.isArray(ring)) for (const e of ring) if (isObj(e)) noteRun(e.runId);
  if (isObj(mf)) noteRun(mf.runId);
  const lease = raw.data.get(Keys.lease(pk));
  if (isObj(lease)) noteRun(lease.runId);
  const runIds = [...runIdSet].sort();
  const cfg = raw.data.get(Keys.cfg(pk));
  const cfgVersion = isObj(cfg) ? (nonNegInt(cfg.version) ?? 0) : 0;

  // 3. per-run keys
  const runKeys = runIds.map((id) => Keys.run(pk, id));
  const runRecords =
    runKeys.length === 0
      ? ok(new Map<string, unknown>())
      : await deps.storage.getMany<unknown>(runKeys);
  if (!runRecords.success) return runRecords;
  const perRun: string[] = [];
  for (const id of runIds) {
    perRun.push(Keys.plan(id), Keys.catalog(id), Keys.progress(id), Keys.feed(id));
    const rec = runRecords.data.get(Keys.run(pk, id));
    const total = isObj(rec) ? (nonNegInt(rec.chunkTotal) ?? 0) : 0;
    perRun.push(...(await chunkKeys(deps, id, total)));
  }

  // 4. claims/leases keyed by the project
  const claims = [Keys.lease(pk), Keys.guardInstall(pk)];
  for (let gen = 0; gen < CFG_CLAIM_GENERATIONS; gen++) {
    claims.push(Keys.cfgClaim(pk, cfgVersion, gen), Keys.cfgClaim(pk, cfgVersion + 1, gen));
  }
  for (let seq = Math.max(1, maxSeq - 1); seq <= maxSeq + 1; seq++)
    claims.push(Keys.publishClaim(pk, seq));

  // 5. delete bulk data first, discovery sources last (retry-safe)
  let deleted = 0;
  for (const group of [
    [...snapshotKeys, ...perRun],
    [...claims, ...runKeys],
    [Keys.runs(pk), Keys.manifest(pk), Keys.cfg(pk), Keys.inventory(pk)],
  ]) {
    const r = await deleteAll(deps, group);
    if (!r.success) {
      deps.logger.error('[data.purge] deletion failed', {
        project: pk,
        code: r.error.code,
        deleted,
      });
      return failWith('UPSTREAM', 'Could not delete all data. Please retry.', { retryable: true });
    }
    deleted += r.data;
  }
  deps.logger.info('[data.purge] project data purged', { project: pk, deleted });
  return ok({ deleted });
}
