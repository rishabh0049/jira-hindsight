/**
 * Per-project sync lease (plan/03 §5 "Concurrency control").
 *
 * Mutual exclusion is built on Forge's atomic `keyPolicy: 'FAIL_IF_EXISTS'` (StoragePort.setIfAbsent) plus a TTL,
 * with `expiresAt` embedded in the value so an expired-but-unswept key can be taken over. The lease is an
 * OPTIMISATION and fairness mechanism: correctness never depends on it alone — chunk processing is idempotent and
 * publish is guarded by a per-seq claim (see publish/manifest.ts), so even a lost-lease race cannot corrupt data.
 */
import { appError, fail, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import { Keys, TTL } from '../keys';
import { LeaseSchema } from '../records';
import type { Lease } from '../records';
import { readValidated } from '../store';
import { isTerminal, loadRun } from './run';

type LeaseDeps = Pick<AppDeps, 'storage' | 'clock' | 'crypto' | 'logger'>;

export type AcquireOutcome =
  { acquired: true; token: string } | { acquired: false; holderRunId: string };

export async function acquireLease(
  deps: LeaseDeps,
  projectKey: string,
  runId: string,
  ttlSeconds: number = TTL.lease,
): Promise<Result<AcquireOutcome>> {
  const key = Keys.lease(projectKey);
  const now = deps.clock.now();
  const token = deps.crypto.randomHex(12);
  const mine: Lease = { runId, expiresAt: now + ttlSeconds * 1000, token };

  const created = await deps.storage.setIfAbsent(key, mine, { ttlSeconds });
  if (!created.success) return created;
  if (created.data) return ok({ acquired: true, token });

  // Someone holds it (or an expired-but-unswept key remains). Inspect.
  const existing = await readValidated(deps.storage, key, LeaseSchema);
  if (!existing.success) return existing;
  if (existing.data === undefined) {
    // Vanished between the two calls: try once more.
    const retry = await deps.storage.setIfAbsent(key, mine, { ttlSeconds });
    if (!retry.success) return retry;
    if (retry.data) return ok({ acquired: true, token });
    // Still blocked although nothing is readable: an expired key the platform has not swept yet (it can linger for
    // ~48 h and still counts for FAIL_IF_EXISTS). Re-check, then clear it explicitly and claim once more.
    const recheck = await readValidated(deps.storage, key, LeaseSchema);
    if (!recheck.success) return recheck;
    if (recheck.data !== undefined) return ok({ acquired: false, holderRunId: recheck.data.runId });
    const cleared = await deps.storage.delete(key);
    if (!cleared.success) return cleared;
    const last = await deps.storage.setIfAbsent(key, mine, { ttlSeconds });
    if (!last.success) return last;
    return last.data
      ? ok({ acquired: true, token })
      : ok({ acquired: false, holderRunId: 'unknown' });
  }
  if (existing.data.expiresAt > now) {
    return ok({ acquired: false, holderRunId: existing.data.runId });
  }

  // Expired but unswept: takeover = verify-then-delete-then-create. The residual race (two takers) is safe by design
  // (see header); the loser's setIfAbsent fails and it reports "not acquired".
  const recheck = await readValidated(deps.storage, key, LeaseSchema);
  if (!recheck.success) return recheck;
  if (
    recheck.data !== undefined &&
    !deps.crypto.timingSafeEqual(recheck.data.token, existing.data.token)
  ) {
    return ok({ acquired: false, holderRunId: recheck.data.runId });
  }
  const deleted = await deps.storage.delete(key);
  if (!deleted.success) return deleted;
  const taken = await deps.storage.setIfAbsent(key, mine, { ttlSeconds });
  if (!taken.success) return taken;
  if (!taken.data) {
    const holder = await readValidated(deps.storage, key, LeaseSchema);
    return ok({
      acquired: false,
      holderRunId: holder.success && holder.data ? holder.data.runId : 'unknown',
    });
  }
  deps.logger.warn('[lease.acquire] took over an expired lease', { project: projectKey });
  return ok({ acquired: true, token });
}

/** Extends the lease if (and only if) we still hold it. Returns `false` if it was lost. */
export async function renewLease(
  deps: LeaseDeps,
  projectKey: string,
  runId: string,
  token: string,
  ttlSeconds: number = TTL.lease,
): Promise<Result<boolean>> {
  const key = Keys.lease(projectKey);
  const current = await readValidated(deps.storage, key, LeaseSchema);
  if (!current.success) return current;
  if (current.data === undefined || !deps.crypto.timingSafeEqual(current.data.token, token)) {
    return ok(false);
  }
  const next: Lease = { runId, expiresAt: deps.clock.now() + ttlSeconds * 1000, token };
  const written = await deps.storage.set(key, next, { ttlSeconds });
  if (!written.success) return written;
  return ok(true);
}

/** Releases the lease only if the token matches (never frees someone else's lease). */
export async function releaseLease(
  deps: LeaseDeps,
  projectKey: string,
  token: string,
): Promise<Result<boolean>> {
  const key = Keys.lease(projectKey);
  const current = await readValidated(deps.storage, key, LeaseSchema);
  if (!current.success) return current;
  if (current.data === undefined) return ok(false);
  if (!deps.crypto.timingSafeEqual(current.data.token, token)) return ok(false);
  const deleted = await deps.storage.delete(key);
  if (!deleted.success) return deleted;
  return ok(true);
}

/** Read-only inspection (watchdog / status). Expired leases read as absent. */
export async function currentLease(
  deps: Pick<AppDeps, 'storage' | 'clock'>,
  projectKey: string,
): Promise<Result<Lease | undefined>> {
  const current = await readValidated(deps.storage, Keys.lease(projectKey), LeaseSchema);
  if (!current.success) return current;
  if (current.data === undefined || current.data.expiresAt <= deps.clock.now())
    return ok(undefined);
  return ok(current.data);
}

export function leaseLost(): Result<never> {
  return fail(appError('CONCURRENT_PUBLISH', 'The sync lease was lost to another run.'));
}

/**
 * Extends the lease of `runId` without knowing its token (chunk handlers run in other invocations).
 * Non-blocking by contract: callers log and continue on failure.
 */
export async function extendLeaseForRun(
  deps: LeaseDeps,
  projectKey: string,
  runId: string,
  ttlSeconds: number = TTL.lease,
): Promise<Result<boolean>> {
  const key = Keys.lease(projectKey);
  const current = await readValidated(deps.storage, key, LeaseSchema);
  if (!current.success) return current;
  if (current.data?.runId !== runId) return ok(false);
  const next: Lease = { ...current.data, expiresAt: deps.clock.now() + ttlSeconds * 1000 };
  const written = await deps.storage.set(key, next, { ttlSeconds });
  if (!written.success) return written;
  return ok(true);
}

/** Releases the lease iff it belongs to `runId` (finalizer / failure paths). */
export async function releaseLeaseForRun(
  deps: Pick<AppDeps, 'storage'>,
  projectKey: string,
  runId: string,
): Promise<Result<boolean>> {
  const key = Keys.lease(projectKey);
  const current = await readValidated(deps.storage, key, LeaseSchema);
  if (!current.success) return current;
  if (current.data?.runId !== runId) return ok(false);
  const deleted = await deps.storage.delete(key);
  if (!deleted.success) return deleted;
  return ok(true);
}

/**
 * A lease whose run is already terminal is LEAKED: the finalizer/failure path released it, then a slower in-flight
 * `extendLeaseForRun` (read-modify-write, no CAS) re-created it. Left alone it would answer ALREADY_RUNNING for up
 * to a full lease TTL after the run ended. Releases it iff its holder run is terminal; returns whether it did.
 * A holder that is still active (or unreadable) is never touched.
 */
export async function reclaimLeakedLease(
  deps: Pick<AppDeps, 'storage' | 'logger'>,
  projectKey: string,
  holderRunId: string,
): Promise<Result<boolean>> {
  const holder = await loadRun(deps, projectKey, holderRunId);
  if (!holder.success) return holder;
  if (holder.data === undefined || !isTerminal(holder.data)) return ok(false);
  const released = await releaseLeaseForRun(deps, projectKey, holderRunId);
  if (!released.success) return released;
  if (released.data) {
    deps.logger.warn('[lease.reclaim] released a lease held by a finished run', {
      project: projectKey,
      runId: holderRunId,
    });
  }
  return released;
}
