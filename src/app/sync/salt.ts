/**
 * Per-installation salt + pseudonymous tokens (ADR-0012). Tokens let the pure core exclude "the actor's own
 * comments" and detect bulk board cleanups WITHOUT ever handling or persisting an accountId.
 */
import { CONSTANTS } from '../../shared/vocab';
import { fail, failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { asActorTok } from '../../core/types';
import type { ActorTok, Ms } from '../../core/types';
import type { AppDeps } from '../context';
import { Keys } from '../keys';

export async function loadSalt(deps: Pick<AppDeps, 'storage' | 'crypto'>): Promise<Result<string>> {
  const existing = await deps.storage.get<string>(Keys.salt);
  if (!existing.success) return existing;
  if (typeof existing.data === 'string' && existing.data.length >= 16) return ok(existing.data);
  const candidate = deps.crypto.randomHex(16);
  const created = await deps.storage.setIfAbsent(Keys.salt, candidate);
  if (!created.success) return created;
  if (created.data) return ok(candidate);
  // Lost the race: read the winner's value.
  const winner = await deps.storage.get<string>(Keys.salt);
  if (!winner.success) return winner;
  if (typeof winner.data !== 'string' || winner.data.length < 16)
    return failWith('INTERNAL', 'Could not initialise the install salt.');
  return ok(winner.data);
}

export interface Tokenizers {
  tokenize: (accountId: string) => ActorTok;
  bulkToken: (actor: ActorTok, at: Ms) => string;
}

export function makeTokenizers(deps: Pick<AppDeps, 'crypto'>, salt: string): Tokenizers {
  const windowMs = CONSTANTS.BULK_MOVE_SEC * 1000;
  return {
    tokenize: (accountId) => asActorTok(deps.crypto.hmacHex(salt, `a:${accountId}`).slice(0, 16)),
    bulkToken: (actor, at) =>
      deps.crypto.hmacHex(salt, `b:${actor}:${Math.floor(at / windowMs)}`).slice(0, 16),
  };
}

/** Uniform [0,1) from the crypto port (production jitter); tests inject their own seeded generator instead. */
export function rngFromCrypto(deps: Pick<AppDeps, 'crypto'>): () => number {
  return () => parseInt(deps.crypto.randomHex(4), 16) / 0x1_0000_0000;
}

export function internalFailure(message: string): Result<never> {
  return fail({ code: 'INTERNAL', message, retryable: false });
}
