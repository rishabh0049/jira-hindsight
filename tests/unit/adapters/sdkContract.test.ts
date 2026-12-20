/**
 * Contract tests against the REAL Forge SDK packages in node_modules (`@forge/kvs`, `@forge/events`, `@forge/api`),
 * with only the network transport stubbed (`__forge_fetch__` / the `Queue` api client). The other adapter tests use
 * hand-written fakes that encode OUR assumptions; these pin what the real SDK actually puts on the wire and which error
 * classes / codes it actually produces, so an assumption that disagrees with the platform fails here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NeedsAuthenticationError, ProductEndpointNotAllowedError } from '@forge/api';
import { RequestProductNotAllowedError } from '@forge/api';
import { Queue } from '@forge/events';
import { Keys } from '@/app/keys';
import { QUEUE_MAX_EVENTS_PER_PUSH } from '@/app/ports';
import type { QueueEvent } from '@/app/ports';
import { classifyThrown } from '@/adapters/forge/jiraErrors';
import { createKvsStorage } from '@/adapters/forge/kvsStorage';
import {
  QUEUE_MAX_EVENT_BYTES,
  QUEUE_PAYLOAD_BUDGET_BYTES,
  SYNC_QUEUE_KEY,
  createForgeQueue,
} from '@/adapters/forge/queue';
import type { QueueConstructor } from '@/adapters/forge/queue';
import { createDefaultSdk } from '@/adapters/forge/sdk';

// ───────────────────────────── @forge/kvs (real SDK, stubbed transport) ─────────────────────────────

interface KvsCall {
  target: unknown;
  path: string;
  body: Record<string, unknown>;
}
interface KvsReply {
  status?: number;
  json?: unknown;
}

function installKvsTransport(reply: (call: KvsCall) => KvsReply = () => ({})): KvsCall[] {
  const calls: KvsCall[] = [];
  vi.stubGlobal(
    '__forge_fetch__',
    (target: unknown, path: string, init: { body: string }): Promise<Response> => {
      const call: KvsCall = {
        target,
        path,
        body: JSON.parse(init.body) as Record<string, unknown>,
      };
      calls.push(call);
      const r = reply(call);
      return Promise.resolve(
        new Response(r.json === undefined ? null : JSON.stringify(r.json), {
          status: r.status ?? 200,
        }),
      );
    },
  );
  return calls;
}

const storage = () => createKvsStorage({ kvs: createDefaultSdk().kvs });
const apiError = (status: number, code: string): KvsReply => ({
  status,
  json: { code, message: `${code} (stub)` },
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('KVS adapter over the real @forge/kvs SDK', () => {
  it('set / setIfAbsent: wire format is POST /api/v1/set with {key,value,options:{ttl,keyPolicy}}', async () => {
    const calls = installKvsTransport();
    const s = storage();
    expect(await s.set('plain', { a: 1 })).toEqual({ success: true, data: undefined });
    expect(await s.set('ttl:k', 'v', { ttlSeconds: 20 * 60 })).toMatchObject({ success: true });
    expect(await s.setIfAbsent('claim:k', { runId: 'r' }, { ttlSeconds: 7 * 86_400 })).toEqual({
      success: true,
      data: true,
    });
    expect(calls.map((c) => c.path)).toEqual(['/api/v1/set', '/api/v1/set', '/api/v1/set']);
    expect(calls[0]?.body).toEqual({ key: 'plain', value: { a: 1 } });
    expect(calls[1]?.body).toEqual({
      key: 'ttl:k',
      value: 'v',
      options: { ttl: { value: 20, unit: 'MINUTES' } },
    });
    expect(calls[2]?.body).toEqual({
      key: 'claim:k',
      value: { runId: 'r' },
      options: { ttl: { value: 7, unit: 'DAYS' }, keyPolicy: 'FAIL_IF_EXISTS' },
    });
  });

  it('get: a hit unwraps `value`; a missing key (SDK `KEY_NOT_FOUND` AND the documented `NOT_FOUND`) is ok(undefined)', async () => {
    const calls = installKvsTransport((c) => {
      const key = c.body.key;
      if (key === 'hit') return { json: { key, value: { n: 1 } } };
      if (key === 'miss-sdk') return apiError(404, 'KEY_NOT_FOUND');
      return apiError(404, 'NOT_FOUND');
    });
    const s = storage();
    expect(await s.get('hit')).toEqual({ success: true, data: { n: 1 } });
    expect(await s.get('miss-sdk')).toEqual({ success: true, data: undefined });
    expect(await s.get('miss-docs')).toEqual({ success: true, data: undefined });
    expect(calls.every((c) => c.path === '/api/v1/get')).toBe(true);
  });

  it('delete: an absent key is a no-op under either not-found code', async () => {
    installKvsTransport((c) =>
      c.body.key === 'a' ? apiError(404, 'KEY_NOT_FOUND') : apiError(404, 'NOT_FOUND'),
    );
    const s = storage();
    expect(await s.delete('a')).toEqual({ success: true, data: undefined });
    expect(await s.delete('b')).toEqual({ success: true, data: undefined });
  });

  it('transact: POST /api/v1/transaction with set[]/delete[] (per-op ttl), no `check`', async () => {
    const calls = installKvsTransport();
    const r = await storage().transact([
      { type: 'set', key: 'mf:PK', value: { seq: 2 } },
      { type: 'set', key: 'run:PK:r1', value: { s: 'done' }, ttlSeconds: 30 * 86_400 },
      { type: 'delete', key: 'lease:PK' },
    ]);
    expect(r).toEqual({ success: true, data: undefined });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/api/v1/transaction');
    expect(calls[0]?.body).toEqual({
      set: [
        { key: 'mf:PK', value: { seq: 2 } },
        { key: 'run:PK:r1', value: { s: 'done' }, options: { ttl: { value: 30, unit: 'DAYS' } } },
      ],
      delete: [{ key: 'lease:PK' }],
    });
  });

  // Error codes documented at developer.atlassian.com/platform/forge/storage-reference/handling-errors-kvs and
  // limits-kvs-ce (a transaction over quota fails with TOO_MANY_REQUESTS). Raised by the REAL SDK as ForgeKvsAPIError.
  it.each([
    ['RATE_LIMIT_EXCEEDED', 429, 'RATE_LIMITED', true],
    ['TOO_MANY_REQUESTS', 429, 'RATE_LIMITED', true],
    ['MAX_SIZE', 400, 'STORAGE_LIMIT', false],
    ['MAX_DEPTH', 400, 'STORAGE_LIMIT', false],
    ['KEY_TOO_SHORT', 400, 'STORAGE_LIMIT', false],
    ['KEY_TOO_LONG', 400, 'STORAGE_LIMIT', false],
    ['INVALID_KEY', 400, 'STORAGE_LIMIT', false],
    ['PERMISSION_DENIED', 403, 'UPSTREAM', false],
    ['INTERNAL_SERVER_ERROR', 500, 'UPSTREAM', true],
  ] as const)(
    'documented KVS error %s (HTTP %i) -> %s (retryable=%s)',
    async (code, status, appCode, retryable) => {
      installKvsTransport(() => apiError(status, code));
      const s = storage();
      for (const r of [
        await s.set('k:1', 'v'),
        await s.get('k:1'),
        await s.transact([{ type: 'set', key: 'k:1', value: 'v' }]),
      ]) {
        expect(r.success).toBe(false);
        if (!r.success) {
          expect(r.error.code).toBe(appCode);
          expect(r.error.retryable).toBe(retryable);
          expect(r.error.details?.code).toBe(code);
        }
      }
    },
  );

  it('a non-JSON error body (UNKNOWN_ERROR from the SDK) is not misread as "exists" and is not a thrown exception', async () => {
    installKvsTransport(() => ({ status: 502 }));
    const r = await storage().setIfAbsent('k:1', 1);
    expect(r.success).toBe(false);
  });

  it('every storage key the app builds satisfies the documented key rules (2-500 chars, /^(?!\\s+$)[a-zA-Z0-9:._\\s-#]+$/)', () => {
    const documented = /^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/;
    const longestProject = 'ABCDEFGHIJ'; // PROJECT_KEY_RE allows 2-10 chars
    const runId = `${Date.now().toString(36)}deadbeef`;
    const keys: string[] = [
      Keys.schema,
      Keys.salt,
      Keys.cfgIndex,
      Keys.cfg(longestProject),
      Keys.cfgClaim(longestProject, 12),
      Keys.manifest(longestProject),
      Keys.publishClaim(longestProject, 3),
      Keys.agg(longestProject, 3),
      Keys.guardDigest(longestProject, 3),
      Keys.replayDigest(longestProject, 3),
      Keys.block(longestProject, 7, 2),
      Keys.run(longestProject, runId),
      Keys.runs(longestProject),
      Keys.chunk(runId, 1234, 2),
      Keys.chunkDone(runId, 1234, 2),
      Keys.plan(runId),
      Keys.catalog(runId),
      Keys.progress(runId),
      Keys.feed(runId),
      Keys.lease(longestProject),
      Keys.exposure('9223372036854775807'),
      Keys.guardInstall(longestProject),
      Keys.inventory(longestProject),
      'e2e:clock',
    ];
    for (const k of keys) {
      expect(k.length, k).toBeGreaterThanOrEqual(2);
      expect(k.length, k).toBeLessThanOrEqual(500);
      expect(documented.test(k), k).toBe(true);
    }
  });
});

// ───────────────────────────── @forge/events (real Queue, stubbed api client) ─────────────────────────────

interface QueueCall {
  path: string;
  body: { queueName: string; jobId: string; type: string; schema: string; payload: unknown[] };
}
interface QueueReply {
  status: number;
  json?: unknown;
}

/** The REAL `Queue` (validators, request envelope, response → error-class mapping) over a stubbed transport. */
function realQueue(
  reply: (call: QueueCall, index: number) => QueueReply = () => ({ status: 201 }),
): {
  Queue: QueueConstructor;
  calls: QueueCall[];
} {
  const calls: QueueCall[] = [];
  const client = (path: string, init?: { body?: unknown }): Promise<Response> => {
    const call: QueueCall = { path, body: JSON.parse(String(init?.body)) as QueueCall['body'] };
    const r = reply(call, calls.length);
    calls.push(call);
    return Promise.resolve(
      new Response(r.json === undefined ? null : JSON.stringify(r.json), { status: r.status }),
    );
  };
  class StubbedQueue extends Queue {
    constructor(params: { key: string }) {
      super(params, client);
    }
  }
  return { Queue: StubbedQueue, calls };
}

/** Deliberately loose body (padding) so sizes can be dialled exactly; real events are the `SyncEvent` union. */
type LooseEvent = Omit<QueueEvent, 'body'> & { body: Record<string, unknown> };
const evt = (n: number, pad = 0): LooseEvent => ({
  body: { type: 'chunk', n, pad: 'x'.repeat(pad) },
  concurrency: { key: 'sync:PK', limit: 3 },
  delayInSeconds: 900,
});
const asEvents = (events: LooseEvent[]): QueueEvent[] => events as unknown as QueueEvent[];

describe('queue adapter over the real @forge/events Queue', () => {
  it('push request envelope: publish path, queueName, avi type, app-event schema, payload = our events', async () => {
    const { Queue: Q, calls } = realQueue();
    const q = createForgeQueue({ Queue: Q });
    expect(await q.push(asEvents([evt(1), evt(2)]))).toEqual({ success: true, data: undefined });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toMatch(/^\/webhook\/queue\/publish\//);
    expect(calls[0]?.body).toMatchObject({
      queueName: SYNC_QUEUE_KEY,
      type: 'avi:forge:app:event',
      schema: 'ari:cloud:ecosystem::forge/app-event-2',
      payload: [
        {
          body: { type: 'chunk', n: 1, pad: '' },
          concurrency: { key: 'sync:PK', limit: 3 },
          delayInSeconds: 900,
        },
        {
          body: { type: 'chunk', n: 2, pad: '' },
          concurrency: { key: 'sync:PK', limit: 3 },
          delayInSeconds: 900,
        },
      ],
    });
    expect(SYNC_QUEUE_KEY).toMatch(/^[a-zA-Z0-9-_]+$/); // SDK queue-name rule
    expect(SYNC_QUEUE_KEY.length).toBeLessThanOrEqual(36); // manifest consumer.queue maxLength
  });

  it('a push sized at OUR byte budget (50 events) is accepted by the real 50-event / 200 KB validators in ONE request', async () => {
    const { Queue: Q, calls } = realQueue();
    const q = createForgeQueue({ Queue: Q });
    const bytesOf = (e: LooseEvent): number => Buffer.byteLength(JSON.stringify(e));
    const overhead = bytesOf(evt(1000)); // same digit count as the events below
    const perEvent = Math.floor(
      (QUEUE_PAYLOAD_BUDGET_BYTES - 2 - (QUEUE_MAX_EVENTS_PER_PUSH - 1)) /
        QUEUE_MAX_EVENTS_PER_PUSH,
    );
    const events = Array.from({ length: QUEUE_MAX_EVENTS_PER_PUSH }, (_, i) =>
      evt(1000 + i, perEvent - overhead),
    );
    expect(events.reduce((sum, e) => sum + bytesOf(e), 0)).toBeGreaterThan(
      QUEUE_PAYLOAD_BUDGET_BYTES - 200,
    );
    expect(await q.push(asEvents(events))).toEqual({ success: true, data: undefined });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body.payload).toHaveLength(QUEUE_MAX_EVENTS_PER_PUSH);
    expect(Buffer.byteLength(JSON.stringify(calls[0]?.body.payload))).toBeLessThanOrEqual(
      200 * 1024,
    );
  });

  it('a single event is capped at 100 KB (long-running consumer limit) before the SDK is called; 90 KB goes through', async () => {
    const { Queue: Q, calls } = realQueue();
    const q = createForgeQueue({ Queue: Q });
    const tooBig = await q.push(asEvents([evt(1, QUEUE_MAX_EVENT_BYTES)]));
    expect(tooBig).toMatchObject({
      success: false,
      error: { code: 'VALIDATION', details: { reason: 'event_too_big' } },
    });
    expect(calls).toHaveLength(0);
    expect(await q.push(asEvents([evt(1, 90 * 1024)]))).toEqual({ success: true, data: undefined });
    expect(calls).toHaveLength(1);
  });

  it('51 events are split into 50 + 1 before the SDK ever sees them', async () => {
    const { Queue: Q, calls } = realQueue();
    const q = createForgeQueue({ Queue: Q });
    await q.push(asEvents(Array.from({ length: 51 }, (_, i) => evt(i))));
    expect(calls.map((c) => c.body.payload.length)).toEqual([50, 1]);
  });

  it('HTTP 429 -> RateLimitError -> RATE_LIMITED (retryable)', async () => {
    const q = createForgeQueue({ Queue: realQueue(() => ({ status: 429 })).Queue });
    const r = await q.push(asEvents([evt(1)]));
    expect(r).toMatchObject({ success: false, error: { code: 'RATE_LIMITED', retryable: true } });
  });

  it('HTTP 405 -> InvocationLimitReachedError (cyclic invocation guard) -> UPSTREAM, not retryable', async () => {
    const q = createForgeQueue({ Queue: realQueue(() => ({ status: 405 })).Queue });
    const r = await q.push(asEvents([evt(1)]));
    expect(r).toMatchObject({ success: false, error: { code: 'UPSTREAM', retryable: false } });
  });

  it('HTTP 202 {failedEvents} -> PartialSuccessError -> retryable UPSTREAM reporting only the count', async () => {
    const q = createForgeQueue({
      Queue: realQueue(() => ({
        status: 202,
        json: { failedEvents: [{ index: '1', errorMessage: 'boom' }], errorMessage: 'partial' },
      })).Queue,
    });
    const r = await q.push(asEvents([evt(1), evt(2), evt(3)]));
    expect(r).toMatchObject({
      success: false,
      error: { code: 'UPSTREAM', retryable: true, details: { kind: 'PARTIAL', failedCount: 1 } },
    });
    expect(JSON.stringify(r)).not.toContain('boom');
  });

  it('HTTP 413 on a multi-event push -> PayloadTooBigError -> the adapter bisects and succeeds', async () => {
    const { Queue: Q, calls } = realQueue((_c, i) =>
      i === 0 ? { status: 413, json: { errorMessage: 'too big' } } : { status: 201 },
    );
    const q = createForgeQueue({ Queue: Q });
    expect(await q.push(asEvents([evt(1), evt(2), evt(3), evt(4)]))).toEqual({
      success: true,
      data: undefined,
    });
    expect(calls.map((c) => c.body.payload.length)).toEqual([4, 2, 2]);
  });

  it('HTTP 500 -> InternalServerError -> retryable UPSTREAM', async () => {
    const q = createForgeQueue({
      Queue: realQueue(() => ({ status: 500, json: { message: 'oops', code: 9 } })).Queue,
    });
    expect(await q.push(asEvents([evt(1)]))).toMatchObject({
      success: false,
      error: { code: 'UPSTREAM', retryable: true },
    });
  });
});

// ───────────────────────────── @forge/api errors (real classes) ─────────────────────────────

describe('Jira failure classification with the real @forge/api error classes', () => {
  it.each([
    ['NeedsAuthenticationError', () => new NeedsAuthenticationError('consent needed', 'jira')],
    ['ProductEndpointNotAllowedError', () => new ProductEndpointNotAllowedError('/rest/api/3/x')],
    [
      'RequestProductNotAllowedError',
      () => new RequestProductNotAllowedError('jira', 'confluence'),
    ],
  ] as const)('%s -> PROJECT_INACCESSIBLE', (_name, make) => {
    expect(classifyThrown('op', make(), false).kind).toBe('PROJECT_INACCESSIBLE');
  });
});
