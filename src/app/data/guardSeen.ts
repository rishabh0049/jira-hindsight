/**
 * Guard exposure bookkeeping (plan/04 §8 "proof"): `exp:{issueId}` = first time the Guard was shown for an issue
 * (issue id + timestamp + edge, NEVER a user), and `gi:{PK}` = first time the Guard was shown in a project
 * (the proof baseline). Both are create-if-absent ⇒ idempotent. NON-BLOCKING: failures are logged, never raised.
 */
import type { AppDeps } from '../context';
import { Keys, TTL } from '../keys';

export async function recordGuardExposure(
  deps: Pick<AppDeps, 'storage' | 'clock' | 'logger'>,
  input: { projectKey: string; issueId: string; edgeId: string },
): Promise<{ firstForIssue: boolean | null }> {
  const now = deps.clock.now();
  let firstForIssue: boolean | null = null;
  const exp = await deps.storage.setIfAbsent(
    Keys.exposure(input.issueId),
    { firstSeen: now, edge: input.edgeId },
    { ttlSeconds: TTL.exposure },
  );
  if (exp.success) firstForIssue = exp.data;
  else {
    deps.logger.warn('[data.guardSeen] exposure write failed', {
      project: input.projectKey,
      code: exp.error.code,
    });
  }
  const gi = await deps.storage.setIfAbsent(Keys.guardInstall(input.projectKey), now);
  if (!gi.success) {
    deps.logger.warn('[data.guardSeen] install marker write failed', {
      project: input.projectKey,
      code: gi.error.code,
    });
  }
  return { firstForIssue };
}
