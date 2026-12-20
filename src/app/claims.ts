/**
 * TTL'd create-if-absent claims with a LOGICAL expiry.
 *
 * KVS TTL deletion is lazy: an expired key stays invisible to reads but can keep blocking `FAIL_IF_EXISTS` for up to
 * ~48 h. A claim written with a physical TTL only would then block its resource long after it should have lapsed
 * (e.g. a settings version after a writer crashed between claim and write). So every claim value carries its own
 * `expiresAt`, and a claim that is past it — or that blocks while being invisible — is STALE and may be superseded.
 */
import { ok } from '../shared/result';
import type { Result } from '../shared/result';
import type { StoragePort } from './ports/storage';

export interface ClaimBody {
  /** Logical expiry (epoch ms). */
  expiresAt: number;
}

export type ClaimOutcome =
  | { won: true }
  | {
      won: false;
      /** The value found under the key (`undefined` when the key blocks but is invisible: lingering expired key). */
      holder: unknown;
      /** Logically expired (or invisible): the claim no longer protects anything and may be superseded. */
      stale: boolean;
    };

/** Logical expiry stored in a claim value; `undefined` for values without one (legacy shape). */
export function claimExpiresAt(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = (value as { expiresAt?: unknown }).expiresAt;
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export async function tryClaim(
  storage: StoragePort,
  key: string,
  body: ClaimBody & Record<string, unknown>,
  ttlSeconds: number,
  now: number,
): Promise<Result<ClaimOutcome>> {
  const created = await storage.setIfAbsent(key, body, { ttlSeconds });
  if (!created.success) return created;
  if (created.data) return ok({ won: true });
  const holder = await storage.get<unknown>(key);
  if (!holder.success) return holder;
  const expiresAt = claimExpiresAt(holder.data);
  const stale = holder.data === undefined || (expiresAt !== undefined && expiresAt <= now);
  return ok({ won: false, holder: holder.data, stale });
}
