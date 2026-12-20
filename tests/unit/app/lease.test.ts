import { describe, expect, it } from 'vitest';
import { Keys, TTL } from '@/app/keys';
import {
  acquireLease,
  currentLease,
  extendLeaseForRun,
  leaseLost,
  releaseLease,
  releaseLeaseForRun,
  renewLease,
} from '@/app/sync/lease';
import { createTestApp } from '@tests/support/harness';
import { JiraWorld } from '@tests/support/fakes';

const mk = () => createTestApp({ world: new JiraWorld(), autoAdvance: false });
const lease = (a: ReturnType<typeof mk>) =>
  a.dump()[Keys.lease('PK')] as { runId: string; expiresAt: number; token: string };

describe('lease', () => {
  it('acquire: free => acquired with a token; contended => holder runId; TTL stored', async () => {
    const a = mk();
    const one = await acquireLease(a.deps, 'PK', 'run-1');
    expect(one.success && one.data.acquired).toBe(true);
    expect(lease(a).expiresAt).toBe(a.clock.now() + TTL.lease * 1000);
    const two = await acquireLease(a.deps, 'PK', 'run-2');
    expect(two.success && two.data).toEqual({ acquired: false, holderRunId: 'run-1' });
    expect(lease(a).runId).toBe('run-1');
  });

  it('expired-but-unswept lease can be taken over (and the old token no longer works)', async () => {
    const a = mk();
    const one = await acquireLease(a.deps, 'PK', 'run-1');
    if (!one.success || !one.data.acquired) throw new Error('x');
    // simulate an unswept expired key: rewrite with a past expiresAt but a live TTL
    await a.storage.set(
      Keys.lease('PK'),
      { ...lease(a), expiresAt: a.clock.now() - 1 },
      { ttlSeconds: 600 },
    );
    const two = await acquireLease(a.deps, 'PK', 'run-2');
    expect(two.success && two.data.acquired).toBe(true);
    expect(lease(a).runId).toBe('run-2');
    const stale = await renewLease(a.deps, 'PK', 'run-1', one.data.token);
    expect(stale.success && stale.data).toBe(false);
    expect(a.logger.entries.some((e) => e.message.includes('took over'))).toBe(true);
  });

  it('takeover loses gracefully when someone else swapped the lease in between', async () => {
    const a = mk();
    await acquireLease(a.deps, 'PK', 'run-1');
    await a.storage.set(
      Keys.lease('PK'),
      { ...lease(a), expiresAt: a.clock.now() - 1 },
      { ttlSeconds: 600 },
    );
    let reads = 0;
    const base = a.deps.storage;
    const storage = new Proxy(base, {
      get(target, prop, recv) {
        if (prop !== 'get') return Reflect.get(target, prop, recv) as unknown;
        return async (key: string) => {
          if (key === Keys.lease('PK') && ++reads === 2) {
            // between the two reads another taker replaces the lease
            await base.set(
              Keys.lease('PK'),
              { runId: 'run-3', expiresAt: a.clock.now() + 99_999, token: 'zzzzzzzzzzzz' },
              { ttlSeconds: 600 },
            );
          }
          return base.get(key);
        };
      },
    });
    const deps = { ...a.deps, storage };
    const r = await acquireLease(deps, 'PK', 'run-2');
    expect(r.success && r.data).toEqual({ acquired: false, holderRunId: 'run-3' });
  });

  it('storage failures propagate as failures (never "acquired")', async () => {
    const a = mk();
    a.storage.failNext('setIfAbsent');
    const r = await acquireLease(a.deps, 'PK', 'run-1');
    expect(r.success).toBe(false);
    await a.storage.set(Keys.lease('PK'), { junk: true });
    const c = await acquireLease(a.deps, 'PK', 'run-1');
    expect(!c.success && c.error.code).toBe('CORRUPT_BLOCK');
  });

  it('renew extends only with the right token; release only with the right token', async () => {
    const a = mk();
    const one = await acquireLease(a.deps, 'PK', 'run-1');
    if (!one.success || !one.data.acquired) throw new Error('x');
    await a.clock.advance(60_000);
    const renewed = await renewLease(a.deps, 'PK', 'run-1', one.data.token);
    expect(renewed.success && renewed.data).toBe(true);
    expect(lease(a).expiresAt).toBe(a.clock.now() + TTL.lease * 1000);
    expect((await renewLease(a.deps, 'PK', 'run-1', 'wrong-token-xx')).success).toBe(true);
    const wrong = await releaseLease(a.deps, 'PK', 'wrong-token-xx');
    expect(wrong.success && wrong.data).toBe(false);
    expect(a.storage.has(Keys.lease('PK'))).toBe(true);
    const right = await releaseLease(a.deps, 'PK', one.data.token);
    expect(right.success && right.data).toBe(true);
    expect(a.storage.has(Keys.lease('PK'))).toBe(false);
    const gone = await releaseLease(a.deps, 'PK', one.data.token);
    expect(gone.success && gone.data).toBe(false);
    const renewGone = await renewLease(a.deps, 'PK', 'run-1', one.data.token);
    expect(renewGone.success && renewGone.data).toBe(false);
  });

  it('extendLeaseForRun / releaseLeaseForRun act only on the owning run (lease outlives a pause)', async () => {
    const a = mk();
    await acquireLease(a.deps, 'PK', 'run-1');
    const other = await extendLeaseForRun(a.deps, 'PK', 'run-2', 99999);
    expect(other.success && other.data).toBe(false);
    const ext = await extendLeaseForRun(a.deps, 'PK', 'run-1', 7200);
    expect(ext.success && ext.data).toBe(true);
    expect(lease(a).expiresAt).toBe(a.clock.now() + 7_200_000);
    const rel2 = await releaseLeaseForRun(a.deps, 'PK', 'run-2');
    expect(rel2.success && rel2.data).toBe(false);
    const rel = await releaseLeaseForRun(a.deps, 'PK', 'run-1');
    expect(rel.success && rel.data).toBe(true);
    expect((await extendLeaseForRun(a.deps, 'PK', 'run-1')).success).toBe(true);
    expect((await releaseLeaseForRun(a.deps, 'PK', 'run-1')).success).toBe(true);
  });

  it('currentLease hides expired leases; leaseLost is CONCURRENT_PUBLISH', async () => {
    const a = mk();
    expect((await currentLease(a.deps, 'PK')).success).toBe(true);
    await acquireLease(a.deps, 'PK', 'run-1');
    const live = await currentLease(a.deps, 'PK');
    expect(live.success && live.data?.runId).toBe('run-1');
    await a.storage.set(
      Keys.lease('PK'),
      { ...lease(a), expiresAt: a.clock.now() - 1 },
      { ttlSeconds: 600 },
    );
    const expired = await currentLease(a.deps, 'PK');
    expect(expired.success && expired.data).toBeUndefined();
    const l = leaseLost();
    expect(!l.success && l.error.code).toBe('CONCURRENT_PUBLISH');
  });
});
