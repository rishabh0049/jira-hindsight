/** SEC-08 / SEC-09 / EC-68: the dev-only e2e web trigger is inert in production and token-gated everywhere else. */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { enableProject } from '@/app/settings/service';
import { OffsetClock } from '@/handlers/e2eClock';
import { createE2eWebtrigger } from '@/handlers/e2eWebtrigger';
import type { WebTriggerRequest } from '@/handlers/e2eWebtrigger';
import { makeEnv } from '../integration/api/support';

const TOKEN = 'e2e-secret-token-for-tests';
const req = (
  method: string,
  path: string,
  init: Partial<WebTriggerRequest> = {},
): WebTriggerRequest => ({
  method,
  path,
  headers: { 'x-hindsight-e2e': [TOKEN] },
  ...init,
});
const body = (o: unknown): string => JSON.stringify(o);
const json = (r: { body: string }): Record<string, unknown> =>
  JSON.parse(r.body) as Record<string, unknown>;

const ROUTES: [string, string][] = [
  ['GET', '/health'],
  ['POST', '/sync'],
  ['GET', '/snapshot'],
  ['POST', '/reset'],
  ['POST', '/clock'],
  ['GET', '/nope'],
];

describe('EC-68 / SEC-09: disabled (no E2E_TOKEN) ⇒ every route is a 404', () => {
  it.each([undefined, ''])(
    'token=%j: 404 on every route, even with a header; warns once; touches nothing',
    async (token) => {
      const env = makeEnv({ issues: 30 });
      const handler = createE2eWebtrigger(env.deps, { token: () => token });
      for (const [m, p] of ROUTES) {
        const r = await handler({
          method: m,
          path: p,
          headers: { 'x-hindsight-e2e': [token ?? 'anything'] },
          body: body({ projectKey: 'PK' }),
        });
        expect(r.statusCode, `${m} ${p}`).toBe(404);
        expect(r.headers['Content-Type']).toEqual(['application/json']);
        expect(typeof r.body).toBe('string');
      }
      expect(
        env.logger.byLevel('warn').filter((e) => e.message.includes('[e2e.webtrigger]')),
      ).toHaveLength(1);
      expect(env.storage.calls).toHaveLength(0);
      expect(env.jira.callLog).toHaveLength(0);
    },
  );
});

describe('SEC-08: token required, constant-time compare', () => {
  it('missing / wrong / prefix / longer tokens ⇒ 401 and no work', async () => {
    const env = makeEnv({ issues: 30 });
    const handler = createE2eWebtrigger(env.deps, { token: () => TOKEN });
    for (const headers of [
      undefined,
      {},
      { 'x-hindsight-e2e': [''] },
      { 'x-hindsight-e2e': ['wrong'] },
      { 'x-hindsight-e2e': [TOKEN.slice(0, -1)] },
      { 'x-hindsight-e2e': [`${TOKEN}x`] },
      { 'x-other': [TOKEN] },
    ]) {
      const r = await handler({
        method: 'GET',
        path: '/health',
        ...(headers === undefined ? {} : { headers }),
      });
      expect(r.statusCode).toBe(401);
    }
    expect(env.storage.calls).toHaveLength(0);
  });

  it('uses CryptoPort.timingSafeEqual (never ===) with the supplied and expected values', async () => {
    const env = makeEnv({ issues: 10 });
    const spy = vi.spyOn(env.deps.crypto, 'timingSafeEqual');
    const handler = createE2eWebtrigger(env.deps, { token: () => TOKEN });
    await handler(req('GET', '/health'));
    await handler({ method: 'GET', path: '/health', headers: { 'x-hindsight-e2e': ['a'] } });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenNthCalledWith(1, TOKEN, TOKEN);
    expect(spy).toHaveBeenNthCalledWith(2, 'a', TOKEN);
    const src = readFileSync(
      new URL('../../src/handlers/e2eWebtrigger.ts', import.meta.url),
      'utf8',
    );
    expect(src).toContain('timingSafeEqual(');
    expect(src).not.toMatch(/supplied\s*[!=]==|[!=]==\s*supplied/);
  });

  it('header name is case-insensitive; never logs the token', async () => {
    const env = makeEnv({ issues: 10 });
    const handler = createE2eWebtrigger(env.deps, { token: () => TOKEN });
    const ok = await handler({
      method: 'GET',
      path: '/health',
      headers: { 'X-HINDSIGHT-E2E': [TOKEN] },
    });
    expect(ok.statusCode).toBe(200);
    await handler({ method: 'GET', path: '/health', headers: { 'x-hindsight-e2e': ['bad'] } });
    expect(JSON.stringify(env.logger.entries)).not.toContain(TOKEN);
  });
});

describe('routes with a valid token', () => {
  it('POST /sync (no wait) → 202 runId; drain; GET /snapshot → manifest+agg; POST /reset purges; 404 afterwards', async () => {
    const env = makeEnv({ issues: 80 });
    await enableProject(env.deps, 'PK');
    const h = createE2eWebtrigger(env.deps, { token: () => TOKEN, maxWaitMs: 0 });
    const sync = await h(req('POST', '/sync', { body: body({ projectKey: 'PK' }) }));
    expect(sync.statusCode).toBe(202);
    expect(json(sync)).toMatchObject({ status: 'running', runId: expect.any(String) as string });
    expect((await h(req('POST', '/sync', { body: body({ projectKey: 'PK' }) }))).statusCode).toBe(
      409,
    );
    await env.drain();
    const snap = await h(req('GET', 'snapshot/', { queryParameters: { projectKey: ['PK'] } }));
    expect(snap.statusCode).toBe(200);
    expect(json(snap)).toMatchObject({ manifest: { seq: 1 }, agg: { v: 1 } });
    const reset = await h(req('POST', '/reset', { body: body({ projectKey: 'PK' }) }));
    expect(reset.statusCode).toBe(200);
    expect(json(reset).deleted).toBeGreaterThan(5);
    expect(
      (await h(req('GET', '/snapshot', { queryParameters: { projectKey: ['PK'] } }))).statusCode,
    ).toBe(404);
  });

  it('POST /sync waits (polls the clock) until the run is terminal', async () => {
    const env = makeEnv({ issues: 60 });
    await enableProject(env.deps, 'PK');
    const clock = {
      now: () => env.clock.now(),
      sleep: async () => {
        await env.drain();
      },
    };
    const h = createE2eWebtrigger(
      { ...env.deps, clock },
      { token: () => TOKEN, pollMs: 1000, maxWaitMs: 50_000 },
    );
    const r = await h(req('POST', '/sync', { body: body({ projectKey: 'PK' }) }));
    expect(r.statusCode).toBe(200);
    expect(json(r)).toMatchObject({ status: 'completed', finalSeq: 1 });
  });

  it('POST /clock persists an offset through OffsetClock (and rejects junk)', async () => {
    const env = makeEnv({ issues: 10 });
    const oc = new OffsetClock(env.clock, env.storage);
    const h = createE2eWebtrigger({ ...env.deps, clock: oc }, { token: () => TOKEN, clock: oc });
    const t0 = oc.now();
    const r = await h(req('POST', '/clock', { body: body({ offsetMs: 3_600_000 }) }));
    expect(r.statusCode).toBe(200);
    expect(oc.now() - t0).toBe(3_600_000);
    const other = new OffsetClock(env.clock, env.storage);
    await other.load();
    expect(other.offset).toBe(3_600_000);
    for (const b of [{ offsetMs: 'x' }, { offsetMs: 1.5 }, { offsetMs: 9e12 }, {}]) {
      expect((await h(req('POST', '/clock', { body: body(b) }))).statusCode).toBe(400);
    }
    const noClock = createE2eWebtrigger(env.deps, { token: () => TOKEN });
    expect((await noClock(req('POST', '/clock', { body: body({ offsetMs: 1 }) }))).statusCode).toBe(
      400,
    );
  });

  it('input validation: bad JSON, oversized body, missing/invalid projectKey, wrong method ⇒ 4xx; internal errors ⇒ 500 (no details)', async () => {
    const env = makeEnv({ issues: 10 });
    const h = createE2eWebtrigger(env.deps, { token: () => TOKEN });
    expect((await h(req('POST', '/sync', { body: '{not json' }))).statusCode).toBe(400);
    expect((await h(req('POST', '/sync', { body: '[]' }))).statusCode).toBe(400);
    expect((await h(req('POST', '/sync', { body: 'x'.repeat(20_000) }))).statusCode).toBe(400);
    expect((await h(req('POST', '/sync', { body: body({}) }))).statusCode).toBe(400);
    expect(
      (await h(req('POST', '/reset', { body: body({ projectKey: 'pk; drop' }) }))).statusCode,
    ).toBe(400);
    expect((await h(req('GET', '/sync'))).statusCode).toBe(404);
    expect((await h(req('POST', '/snapshot'))).statusCode).toBe(404);
    expect((await h(req('POST', '/sync', { body: body({ projectKey: 'PK' }) }))).statusCode).toBe(
      400,
    ); // not enabled
    expect(
      (await h(req('GET', '/snapshot', { queryParameters: { projectKey: ['PK'] } }))).statusCode,
    ).toBe(404);
    const storage = new Proxy(env.storage, {
      get: (t, prop, recv): unknown =>
        prop === 'get'
          ? () => {
              throw new Error('SECRET');
            }
          : Reflect.get(t, prop, recv),
    });
    const boom = { ...env.deps, storage };
    const r = await createE2eWebtrigger(boom, { token: () => TOKEN })(
      req('GET', '/snapshot', { queryParameters: { projectKey: ['PK'] } }),
    );
    expect(r.statusCode).toBe(500);
    expect(r.body).not.toContain('SECRET');
  });
});
