/**
 * Snapshot publication & reading (ADR-0004, ADR-0014).
 *
 * WRITE: `agg/gd/rp/blk` keys are immutable and written first; a single `transact` then flips the manifest pointer.
 * Before that transact a per-seq CLAIM (`setIfAbsent pub:{PK}:{seq}`) guarantees at most one RUN can publish seq N.
 * READ: read the manifest once (strongly consistent), then the exact keys it names; if a key vanished (GC race) re-read
 * the manifest once, else STALE_SNAPSHOT_RETRY.
 */
import type { AggregateSnapshot, GuardDigest, ReplayDigest } from '../../core/aggregate/types';
import { decodeBlob } from '../../core/codec';
import { appError, fail, failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import { tryClaim } from '../claims';
import { Keys, TTL } from '../keys';
import { BlobEnvelopeSchema, RunSchema, SnapshotManifestSchema } from '../records';
import type { SnapshotManifest } from '../records';
import { readValidated } from '../store';
import type { TransactOp } from '../ports/storage';

export async function readManifest(
  deps: Pick<AppDeps, 'storage'>,
  projectKey: string,
): Promise<Result<SnapshotManifest | undefined>> {
  const r = await readValidated(deps.storage, Keys.manifest(projectKey), SnapshotManifestSchema);
  if (r.success) return r;
  if (r.error.code === 'CORRUPT_BLOCK') {
    // Unknown/newer schema or tampering: treat as "not synced" and let a full resync repair it.
    return failWith('NOT_SYNCED', 'The stored snapshot is unreadable. Run a full sync.', {
      details: { reason: 'manifest' },
    });
  }
  return r;
}

export interface LoadedSnapshot {
  manifest: SnapshotManifest;
  agg?: AggregateSnapshot;
  guard?: GuardDigest;
  replay?: ReplayDigest;
}

export interface SnapshotParts {
  agg?: boolean;
  guard?: boolean;
  replay?: boolean;
}

export async function loadSnapshot(
  deps: Pick<AppDeps, 'storage' | 'compressor' | 'logger'>,
  projectKey: string,
  parts: SnapshotParts,
): Promise<Result<LoadedSnapshot | undefined>> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const mf = await readManifest(deps, projectKey);
    if (!mf.success) return mf;
    const manifest = mf.data;
    if (manifest === undefined) return ok(undefined);

    const wanted: { part: keyof SnapshotParts; key: string }[] = [];
    if (parts.agg) wanted.push({ part: 'agg', key: manifest.keys.agg });
    if (parts.guard) wanted.push({ part: 'guard', key: manifest.keys.gd });
    if (parts.replay) wanted.push({ part: 'replay', key: manifest.keys.rp });
    const got = await deps.storage.getMany<string>(wanted.map((w) => w.key));
    if (!got.success) return got;
    if (wanted.some((w) => !got.data.has(w.key))) continue; // GC raced us: re-read the manifest

    const out: LoadedSnapshot = { manifest };
    for (const w of wanted) {
      const encoded = got.data.get(w.key);
      if (typeof encoded !== 'string') return corrupt(w.part);
      const decoded = decodeBlob(encoded, { compressor: deps.compressor });
      if (!decoded.success) return decoded;
      if (!BlobEnvelopeSchema.safeParse(decoded.data).success) return corrupt(w.part);
      if (w.part === 'agg') out.agg = decoded.data as AggregateSnapshot;
      else if (w.part === 'guard') out.guard = decoded.data as GuardDigest;
      else out.replay = decoded.data as ReplayDigest;
    }
    return ok(out);
  }
  deps.logger.warn('[publish.loadSnapshot] snapshot keys missing twice', { project: projectKey });
  return fail(
    appError('STALE_SNAPSHOT_RETRY', 'The data was just refreshed. Please retry.', {
      retryable: true,
    }),
  );
}

function corrupt(part: string): Result<never> {
  return failWith('CORRUPT_BLOCK', 'A stored snapshot part failed validation.', {
    details: { part },
  });
}

export interface PublishInput {
  projectKey: string;
  runId: string;
  /** The manifest this run read when it started finalizing. */
  prev: SnapshotManifest | undefined;
  next: SnapshotManifest;
  /** Additional ops committed atomically with the pointer flip (run record, ring, lease delete…). */
  extraOps: readonly TransactOp[];
  /**
   * The stored manifest is unreadable (corrupt / unknown schema) and a FULL run is replacing it: the sequence cannot
   * continue from `prev`, so the seq check and the "pointer unchanged" check tolerate an unreadable pointer.
   */
  repair?: boolean;
}

/**
 * Claims snapshot seq `seq` for `runId` (`setIfAbsent pub:{PK}:{seq}`, TTL'd). Idempotent for the same run. A claim held
 * by a run that is gone or `failed` is taken over; one held by a live run ⇒ CONCURRENT_PUBLISH (retryable).
 *
 * The finalizer claims BEFORE it writes the seq-qualified (`blk|agg|gd|rp`) keys: those keys are immutable once
 * published, which only holds if no second run can be writing the same seq at the same time.
 */
export async function claimSeq(
  deps: Pick<AppDeps, 'storage' | 'logger' | 'clock'>,
  projectKey: string,
  seq: number,
  runId: string,
): Promise<Result<void>> {
  const claimKey = Keys.publishClaim(projectKey, seq);
  const now = deps.clock.now();
  const body = { runId, expiresAt: now + TTL.publishClaim * 1000 };
  const claim = await tryClaim(deps.storage, claimKey, body, TTL.publishClaim, now);
  if (!claim.success) return claim;
  if (claim.data.won) return ok(undefined);
  const holderRunId = (claim.data.holder as { runId?: unknown } | undefined)?.runId;
  // Same run re-delivered after a crash between claim and commit: deterministic content ⇒ safe to proceed.
  if (holderRunId === runId) return ok(undefined);
  // A claim may be taken over when it is STALE (past its logical expiry — KVS sweeps expired keys lazily, so the
  // physical TTL alone would keep blocking — or invisible) or when its holder run is gone/`failed` (a failed run never
  // publishes, e.g. it crashed at the pointer flip).
  let reusable = claim.data.stale;
  if (!reusable) {
    const gone = await holderGone(
      deps,
      projectKey,
      typeof holderRunId === 'string' ? holderRunId : undefined,
    );
    if (!gone.success) return gone;
    reusable = gone.data;
  }
  if (reusable) {
    const deleted = await deps.storage.delete(claimKey);
    if (!deleted.success) return deleted;
    const retaken = await deps.storage.setIfAbsent(claimKey, body, {
      ttlSeconds: TTL.publishClaim,
    });
    if (!retaken.success) return retaken;
    if (retaken.data) return ok(undefined);
  }
  deps.logger.warn('[publish.claimSeq] another run owns this seq', {
    project: projectKey,
    seq,
  });
  return failWith('CONCURRENT_PUBLISH', 'Another sync published first.', { retryable: true });
}

export async function publishSnapshot(
  deps: Pick<AppDeps, 'storage' | 'logger' | 'clock'>,
  input: PublishInput,
): Promise<Result<void>> {
  const { projectKey, runId, prev, next } = input;
  const expectedSeq = (prev?.seq ?? 0) + 1;
  if (input.repair !== true && next.seq !== expectedSeq) {
    return failWith('INTERNAL', 'Publish sequence mismatch.', { retryable: false });
  }

  // 1. claim seq N for this run (already held by us when the finalizer claimed before writing)
  const claimed = await claimSeq(deps, projectKey, next.seq, runId);
  if (!claimed.success) return claimed;

  // 2. the pointer must be unchanged since we read it
  const current = await readManifest(deps, projectKey);
  if (!current.success) {
    if (!(input.repair === true && current.error.code === 'NOT_SYNCED')) return current;
  } else if ((current.data?.seq ?? 0) !== (prev?.seq ?? 0)) {
    if (current.data?.runId === runId && current.data.seq === next.seq) return ok(undefined); // already published by us
    return failWith('CONCURRENT_PUBLISH', 'The snapshot changed while syncing.', {
      retryable: true,
    });
  }

  // 3. atomic flip
  const ops: TransactOp[] = [
    { type: 'set', key: Keys.manifest(projectKey), value: next },
    ...input.extraOps,
  ];
  return deps.storage.transact(ops);
}

/** Whether the run holding a claim is gone or `failed` (so the claim protects nothing). */
async function holderGone(
  deps: Pick<AppDeps, 'storage'>,
  projectKey: string,
  holderRunId: string | undefined,
): Promise<Result<boolean>> {
  if (holderRunId === undefined) return ok(true);
  const holderRun = await readValidated(deps.storage, Keys.run(projectKey, holderRunId), RunSchema);
  if (!holderRun.success) return holderRun;
  return ok(holderRun.data === undefined || holderRun.data.status === 'failed');
}
