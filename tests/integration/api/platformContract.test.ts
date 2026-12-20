/**
 * Handler-level contract tests: the argument/return SHAPES that the Forge platform really uses for web triggers and
 * Rovo actions (developer.atlassian.com runtime-reference/web-trigger, function-reference/arguments, rovo-action,
 * and the `@forge/api` `WebTriggerRequest` / `WebTriggerResponse` types), as opposed to the shapes our own unit
 * tests used to assume.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { WebTriggerRequest as ForgeWebTriggerRequest, WebTriggerResponse } from '@forge/api';
import { createRovoRouter, normalizeRovoContext } from '@/handlers/rovoRouter';
import { DEFAULT_MAX_WAIT_MS, createE2eWebtrigger } from '@/handlers/e2eWebtrigger';
import { makeEnv } from './support';
import type { ApiEnv } from './support';

const TOKEN = 'contract-test-token';
const WEBTRIGGER_ID = 'XUBR5WnG2Hk2V52APDdGaRSDm';

/** A request exactly as the platform builds it: `path` INCLUDES the trigger id, `userPath` is the caller's suffix. */
function platformRequest(
  method: ForgeWebTriggerRequest['method'],
  userPath: string,
  extra: Partial<ForgeWebTriggerRequest> & { prefix?: string } = {},
): ForgeWebTriggerRequest & { userPath: string } {
  const { prefix = `/x1/${WEBTRIGGER_ID}`, ...rest } = extra;
  return {
    method,
    path: `${prefix}${userPath}`,
    userPath,
    headers: { 'x-hindsight-e2e': [TOKEN], 'Content-Type': ['application/json'] },
    queryParameters: {},
    body: '',
    ...rest,
  };
}

function expectDynamicResponse(r: WebTriggerResponse): void {
  expect(Number.isInteger(r.statusCode)).toBe(true);
  expect(typeof r.body).toBe('string');
  expect(r.headers).toBeDefined();
  for (const values of Object.values(r.headers ?? {})) {
    expect(Array.isArray(values)).toBe(true);
    expect(values.every((v) => typeof v === 'string')).toBe(true);
  }
  expect(() => JSON.parse(JSON.stringify(r))).not.toThrow(); // "result must be JSON-compatible" (else platform 500)
}

describe('e2e web trigger against the real platform request shape (`path` carries /x1/<id>, `userPath` the suffix)', () => {
  it('routes on userPath: /health, /enable, /snapshot work behind the platform prefix (v1 /x1/ and v2 /public/)', async () => {
    const env = makeEnv({ issues: 30 });
    const h = createE2eWebtrigger(env.deps, { token: () => TOKEN, maxWaitMs: 0 });

    const health = await h(platformRequest('GET', '/health'));
    expect(health.statusCode).toBe(200);
    expectDynamicResponse(health);

    const v2 = await h(platformRequest('GET', '/health', { prefix: `/public/${WEBTRIGGER_ID}` }));
    expect(v2.statusCode).toBe(200);

    const enable = await h(
      platformRequest('POST', '/enable', { body: JSON.stringify({ projectKey: 'PK' }) }),
    );
    expect(enable.statusCode).toBe(200);
    expectDynamicResponse(enable);

    const snap = await h(
      platformRequest('GET', '/snapshot', { queryParameters: { projectKey: ['PK'] } }),
    );
    expect(snap.statusCode).toBe(404); // enabled but never synced: a real 404 from the route, not a routing miss
    expect(JSON.parse(snap.body)).toMatchObject({ error: { code: 'NOT_SYNCED' } });
    expectDynamicResponse(snap);
  });

  it('with no caller suffix (userPath "") nothing but a 404 is served; the platform prefix alone never selects a route', async () => {
    const env = makeEnv({ issues: 30 });
    const h = createE2eWebtrigger(env.deps, { token: () => TOKEN });
    for (const userPath of ['', '/', '/x1', '/nope']) {
      const r = await h(platformRequest('POST', userPath, { body: '{"projectKey":"PK"}' }));
      expect(r.statusCode, JSON.stringify(userPath)).toBe(404);
    }
  });

  it('unauthenticated and disabled answers are valid dynamic responses too (401 / 404)', async () => {
    const env = makeEnv({ issues: 30 });
    const noToken = createE2eWebtrigger(env.deps, { token: () => undefined });
    const off = await noToken(platformRequest('GET', '/health'));
    expect(off.statusCode).toBe(404);
    expectDynamicResponse(off);
    const wrong = await createE2eWebtrigger(env.deps, { token: () => TOKEN })(
      platformRequest('GET', '/health', { headers: { 'x-hindsight-e2e': ['nope'] } }),
    );
    expect(wrong.statusCode).toBe(401);
    expectDynamicResponse(wrong);
  });

  it('answers 202 well inside the 55 s the platform allows a web trigger function', () => {
    expect(DEFAULT_MAX_WAIT_MS).toBeLessThan(55_000);
    expect(DEFAULT_MAX_WAIT_MS).toBeGreaterThan(0);
  });
});

describe('Rovo action router with the real Forge function arguments', () => {
  let env: ApiEnv;
  let accountId: string;
  beforeAll(async () => {
    env = makeEnv({ issues: 120 });
    await env.sync();
    const id = env.as(env.world.people.bob).accountId;
    if (typeof id !== 'string' || id === '') throw new Error('fixture user has no accountId');
    accountId = id;
  });

  const INSTALL = 'ari:cloud:jira::site/11111111-2222-3333-4444-555555555555';

  it('normalizeRovoContext: reads principal.accountId (function-arguments reference) and the flat accountId', () => {
    const none = (): undefined => undefined;
    expect(
      normalizeRovoContext({ installContext: INSTALL, principal: { accountId } }, none),
    ).toEqual({ accountId });
    expect(normalizeRovoContext({ accountId, moduleKey: 'get-handoff-trend' }, none)).toEqual({
      accountId,
      moduleKey: 'get-handoff-trend',
    });
    // principal wins over a flat value; blanks and non-strings are never an identity
    expect(normalizeRovoContext({ principal: { accountId }, accountId: 'other' }, none)).toEqual({
      accountId,
    });
    for (const bad of [
      undefined,
      null,
      'x',
      5,
      {},
      { principal: {} },
      { principal: { accountId: ' ' } },
      { accountId: 7 },
    ]) {
      expect(normalizeRovoContext(bad, none), JSON.stringify(bad)).toEqual({});
    }
    // module key: explicit context value, else the runtime fallback
    expect(normalizeRovoContext({}, () => 'find-leaky-handoffs')).toEqual({
      moduleKey: 'find-leaky-handoffs',
    });
  });

  it('a call whose context has ONLY principal.accountId (no flat accountId) is authenticated and answers', async () => {
    const router = createRovoRouter(env.deps, () => undefined);
    const r = await router(
      {
        projectKey: 'PK',
        // platform bookkeeping the action payload really carries (rovo-action reference)
        context: { cloudId: 'c1', moduleKey: 'get-handoff-trend', jira: { projectKey: 'PK' } },
      },
      { installContext: INSTALL, principal: { accountId } },
    );
    expect(r).toMatchObject({ success: true, data: { weeks: 12 } }); // trend (payload.context.moduleKey), not leaky edges
  });

  it('the module key may come from the runtime (getAppContext) when neither argument carries it', async () => {
    const router = createRovoRouter(env.deps, () => 'get-handoff-trend');
    const r = await router({ projectKey: 'PK' }, { principal: { accountId } });
    expect(r).toMatchObject({ success: true, data: { weeks: 12 } });
  });

  it('SEC-01: identity is never taken from the payload (LLM-authored inputs or payload.context)', async () => {
    const router = createRovoRouter(env.deps, () => undefined);
    for (const payload of [
      { projectKey: 'PK', accountId },
      { projectKey: 'PK', context: { accountId, principal: { accountId } } },
    ]) {
      const r = await router(payload, { installContext: INSTALL });
      expect(r.success, JSON.stringify(payload)).toBe(false);
    }
    expect(await router({ projectKey: 'PK' }, undefined)).toMatchObject({
      success: false,
      error: { code: 'UNAUTHORIZED' },
    });
  });

  it('an unknown / unbrowsable project key is a structured failure, never a throw', async () => {
    const router = createRovoRouter(env.deps, () => undefined);
    const r = await router({ projectKey: 'ZZ' }, { principal: { accountId } });
    expect(r.success).toBe(false);
  });
});
