import { makeResolver } from '@forge/resolver';
import { describe, expect, it } from 'vitest';
import { createRovoRouter } from '@/handlers/rovoRouter';
import { createSyncConsumer } from '@/handlers/syncConsumer';
import { createScheduledSync } from '@/handlers/scheduledSync';
import { createWatchdog } from '@/handlers/watchdog';
import { INTERACTIVE_RATE, TokenBucketLimiter } from '@/handlers/rateLimit';
import { createUiResolverHandlers, UI_RATE } from '@/handlers/uiResolver';
import type { DefName, Defs } from '@/shared/defs';
import { USE_CASES } from '@/app/queries';
import { enableProject } from '@/app/settings/service';
import { makeEnv } from './support';

const ALL: DefName[] = [
  'getBootstrap',
  'getOverview',
  'getEdgeDetail',
  'getTrends',
  'getReplay',
  'getGuardBrief',
  'markGuardSeen',
  'startSync',
  'getSyncStatus',
  'getRunHistory',
  'saveSettings',
  'enableProject',
  'purgeData',
];

describe('createUiResolverHandlers', () => {
  it('implements every Defs function (and the use-case table matches)', () => {
    const env = makeEnv({ empty: true });
    const h = createUiResolverHandlers(env.deps);
    expect(Object.keys(h).sort()).toEqual([...ALL].sort());
    expect(Object.keys(USE_CASES).sort()).toEqual([...ALL].sort());
  });

  it('principal = context.accountId only; payload accountId is ignored (SEC-01)', async () => {
    const env = makeEnv({ issues: 20 });
    const h = createUiResolverHandlers(env.deps);
    const noUser = await h.getOverview({
      payload: { projectKey: 'PK', mode: 'sample' },
      context: {},
    });
    expect(noUser).toMatchObject({ success: false, error: { code: 'UNAUTHORIZED' } });
    const spoof = await h.getOverview({
      payload: {
        projectKey: 'PK',
        mode: 'sample',
        accountId: env.world.people.alice.accountId,
      } as never,
      context: {},
    });
    expect(spoof).toMatchObject({ success: false, error: { code: 'UNAUTHORIZED' } });
    env.as(env.world.people.bob);
    const ok = await h.getOverview({
      payload: { projectKey: 'PK', mode: 'sample' },
      context: { accountId: env.world.people.bob.accountId },
    });
    expect(ok.success).toBe(true);
  });

  it('works through the real @forge/resolver makeResolver entry', async () => {
    const env = makeEnv({ issues: 20 });
    env.as(env.world.people.bob);
    const entry = makeResolver<Defs>(createUiResolverHandlers(env.deps));
    const out = (await entry(
      // @forge/resolver derives `context.accountId` from the runtime principal (2nd arg), ignoring anything in `context`.
      {
        call: { functionKey: 'getSyncStatus', payload: { projectKey: 'PK' } },
        context: { accountId: 'spoofed-by-client' },
      },
      { principal: { accountId: env.world.people.bob.accountId } },
    )) as { success: boolean };
    expect(out).toMatchObject({ success: true, data: null });
    const anon = await entry(
      { call: { functionKey: 'getSyncStatus', payload: { projectKey: 'PK' } }, context: {} },
      {},
    );
    expect(anon).toMatchObject({ success: false, error: { code: 'UNAUTHORIZED' } });
  });

  it('rate limiter: 30 burst then RATE_LIMITED with retryAfterSec; refills at 10/s; per-user buckets', async () => {
    const env = makeEnv({ issues: 20 });
    const h = createUiResolverHandlers(env.deps);
    env.as(env.world.people.bob);
    const bob = env.world.people.bob.accountId;
    const call = (accountId: string) =>
      h.getSyncStatus({ payload: { projectKey: 'PK' }, context: { accountId } });
    for (let i = 0; i < UI_RATE.burst; i++) expect((await call(bob)).success).toBe(true);
    const limited = await call(bob);
    expect(limited).toMatchObject({
      success: false,
      error: { code: 'RATE_LIMITED', retryable: true, details: { retryAfterSec: 1 } },
    });
    // another user is unaffected
    expect((await call(env.world.people.alice.accountId)).success).toBe(true);
    await env.clock.advance(1000); // +10 tokens
    for (let i = 0; i < 10; i++) expect((await call(bob)).success).toBe(true);
    expect((await call(bob)).success).toBe(false);
  });

  it('outer try/catch: an unexpected throw becomes INTERNAL with no internals', async () => {
    const env = makeEnv({ issues: 20 });
    const boom = {
      ...env.deps,
      clock: {
        now: () => {
          throw new Error('SECRET internals');
        },
        sleep: env.clock.sleep.bind(env.clock),
      },
    };
    const h = createUiResolverHandlers(boom);
    const r = await h.getRunHistory({
      payload: { projectKey: 'PK' },
      context: { accountId: 'abc123' },
    });
    expect(r).toMatchObject({ success: false, error: { code: 'INTERNAL' } });
    expect(JSON.stringify(r)).not.toContain('SECRET');
    expect(JSON.stringify(env.logger.entries)).not.toContain('SECRET');
  });
});

describe('TokenBucketLimiter', () => {
  it('bounds memory (evicts the oldest users) and reports retry-after', () => {
    let now = 0;
    const l = new TokenBucketLimiter({ burst: 1, perSecond: 0.5, now: () => now, maxKeys: 3 });
    for (const k of ['a', 'b', 'c', 'd', 'e']) expect(l.take(k).allowed).toBe(true);
    expect(l.size).toBe(3);
    expect(l.take('e')).toEqual({ allowed: false, retryAfterSec: 2 });
    now += 2000;
    expect(l.take('e').allowed).toBe(true);
  });
});

describe('rovo router / consumer / schedulers over the real pipeline', () => {
  it('syncConsumer drives a full sync through handleSyncEvent (retryCount from retryContext)', async () => {
    const env = makeEnv({ issues: 80 });
    await enableProject(env.deps, 'PK');
    const consumer = createSyncConsumer(env.deps);
    await env.queue.push([{ body: { type: 'start', projectKey: 'PK', trigger: 'manual' } }]);
    const seen: (number | undefined)[] = [];
    await env.queue.drain(async (event, meta) => {
      seen.push(meta.retryCount);
      const out = await consumer({ body: event, retryContext: { retryCount: meta.retryCount } });
      expect(out).toBeUndefined();
    });
    expect(seen.length).toBeGreaterThan(2);
    expect(await env.storage.get('mf:PK')).toMatchObject({ success: true });
    expect(env.storage.has('mf:PK')).toBe(true);
  });

  it('syncConsumer: malformed events are dropped (no retry)', async () => {
    const env = makeEnv({ empty: true });
    expect(await createSyncConsumer(env.deps)({ body: { type: 'nope' } })).toBeUndefined();
  });

  it('scheduledSync / watchdog: enqueue and inspect without throwing', async () => {
    const env = makeEnv({ issues: 60 });
    await enableProject(env.deps, 'PK');
    await createScheduledSync(env.deps)();
    expect(env.queue.pendingCount).toBe(1);
    await createWatchdog(env.deps)();
    expect(env.logger.has('info', '[watchdog] done')).toBe(true);
    env.storage.failNext('*', 'UPSTREAM', { times: 100 });
    await createScheduledSync(env.deps)();
    await createWatchdog(env.deps)();
    expect(env.logger.has('error', '[handlers.scheduledSync] failed')).toBe(true);
    expect(env.logger.has('error', '[handlers.watchdog] failed')).toBe(true);
  });

  it('rovoRouter factory dispatches on context.moduleKey', async () => {
    const env = makeEnv({ issues: 80 });
    await env.sync();
    const router = createRovoRouter(env.deps);
    const ctx = {
      accountId: env.as(env.world.people.bob).accountId,
      moduleKey: 'find-leaky-handoffs',
    };
    const r = await router({ projectKey: 'PK', limit: 2 }, ctx);
    expect(r).toMatchObject({ success: true, truncated: false });
    expect(await router({ projectKey: 'pk' }, ctx)).toMatchObject({
      error: { code: 'VALIDATION' },
    });
  });

  it('rovoRouter rate limiter: burst then RATE_LIMITED; other users unaffected', async () => {
    const env = makeEnv({ issues: 40 });
    await env.sync();
    const router = createRovoRouter(env.deps);
    env.as(env.world.people.bob);
    const bob = env.world.people.bob.accountId;
    const call = (accountId: string) =>
      router({ projectKey: 'PK', limit: 2 }, { accountId, moduleKey: 'find-leaky-handoffs' });
    for (let i = 0; i < INTERACTIVE_RATE.burst; i++) expect((await call(bob)).success).toBe(true);
    expect(await call(bob)).toMatchObject({
      success: false,
      error: { code: 'RATE_LIMITED', retryable: true, details: { retryAfterSec: 1 } },
    });
    env.as(env.world.people.alice);
    expect((await call(env.world.people.alice.accountId)).success).toBe(true);
  });
});
