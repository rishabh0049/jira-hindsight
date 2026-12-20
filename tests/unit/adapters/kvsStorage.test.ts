import { describe, expect, it, vi } from 'vitest';
import { KVS_MAX_VALUE_BYTES } from '@/app/ports';
import {
  KVS_MAX_TRANSACTION_BYTES,
  createKvsStorage,
  jsonByteLength,
  toKvsTtl,
} from '@/adapters/forge/kvsStorage';
import { createFakeKvs, FakeKvsApiError } from './support/fakeKvs';

function setup() {
  const kvs = createFakeKvs();
  const warn = vi.fn();
  const storage = createKvsStorage({
    kvs,
    logger: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
  });
  return { kvs, storage, warn };
}

describe('toKvsTtl', () => {
  it.each([
    [604_800, { value: 7, unit: 'DAYS' }],
    [10_368_000, { value: 120, unit: 'DAYS' }],
    [1_200, { value: 20, unit: 'MINUTES' }],
    [7_200, { value: 2, unit: 'HOURS' }],
    [90, { value: 90, unit: 'SECONDS' }],
    [1, { value: 1, unit: 'SECONDS' }],
    [59.2, { value: 1, unit: 'MINUTES' }],
  ] as const)('%s s -> %j', (seconds, expected) => {
    expect(toKvsTtl(seconds)).toEqual({ success: true, data: expected });
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('rejects %s', (s) => {
    const r = toKvsTtl(s);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.code).toBe('VALIDATION');
  });
});

describe('jsonByteLength', () => {
  it('counts UTF-8 bytes of the JSON form and is undefined for unserialisable values', () => {
    expect(jsonByteLength({ a: 'é' })).toBe(Buffer.byteLength('{"a":"é"}'));
    expect(jsonByteLength(undefined)).toBeUndefined();
    expect(jsonByteLength(() => 1)).toBeUndefined();
    expect(jsonByteLength(10n)).toBeUndefined();
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    expect(jsonByteLength(cyc)).toBeUndefined();
  });
});

describe('kvs storage: get/set/delete', () => {
  it('round-trips values and returns undefined for a missing key', async () => {
    const { storage } = setup();
    expect(await storage.set('mf:PROJ', { seq: 1 })).toEqual({ success: true, data: undefined });
    expect(await storage.get('mf:PROJ')).toEqual({ success: true, data: { seq: 1 } });
    expect(await storage.get('nope')).toEqual({ success: true, data: undefined });
  });

  it('maps ttlSeconds to the SDK ttl option and omits options when there is no ttl', async () => {
    const { storage, kvs } = setup();
    await storage.set('chunk:r:1', { a: 1 }, { ttlSeconds: 7 * 86_400 });
    await storage.set('plain', 1);
    expect(kvs.ttls.get('chunk:r:1')).toEqual({ value: 7, unit: 'DAYS' });
    expect(kvs.setOptionsSeen).toEqual([{ ttl: { value: 7, unit: 'DAYS' } }, undefined]);
  });

  it('rejects an invalid ttl before any network call', async () => {
    const { storage, kvs } = setup();
    const r = await storage.set('k', 1, { ttlSeconds: 0 });
    expect(r).toMatchObject({ success: false, error: { code: 'VALIDATION' } });
    expect(kvs.calls).toHaveLength(0);
  });

  it('EC: value > 240 KiB is STORAGE_LIMIT with NO network call', async () => {
    const { storage, kvs } = setup();
    const big = { blob: 'x'.repeat(KVS_MAX_VALUE_BYTES) };
    const r = await storage.set('big', big);
    expect(r).toMatchObject({ success: false, error: { code: 'STORAGE_LIMIT', retryable: false } });
    expect(kvs.calls).toHaveLength(0);
  });

  it('a value of exactly the limit is accepted', async () => {
    const { storage } = setup();
    const overhead = Buffer.byteLength(JSON.stringify({ b: '' }));
    const ok = { b: 'x'.repeat(KVS_MAX_VALUE_BYTES - overhead) };
    expect(jsonByteLength(ok)).toBe(KVS_MAX_VALUE_BYTES);
    expect((await storage.set('edge', ok)).success).toBe(true);
    expect((await storage.set('edge2', { b: `${ok.b}x` })).success).toBe(false);
  });

  it('multi-byte characters are measured in bytes, not chars', async () => {
    const { storage } = setup();
    const r = await storage.set('mb', { s: '€'.repeat(90_000) }); // 270 KB of UTF-8, only 90k chars
    expect(r).toMatchObject({ success: false, error: { code: 'STORAGE_LIMIT' } });
  });

  it.each([
    ['empty key', ''],
    ['key over 500 chars', 'k'.repeat(501)],
  ])('%s -> STORAGE_LIMIT, no call', async (_n, key) => {
    const { storage, kvs } = setup();
    for (const r of [
      await storage.get(key),
      await storage.set(key, 1),
      await storage.delete(key),
      await storage.setIfAbsent(key, 1),
    ]) {
      expect(r).toMatchObject({ success: false, error: { code: 'STORAGE_LIMIT' } });
    }
    expect(kvs.calls).toHaveLength(0);
  });

  it('a 500-char key is allowed', async () => {
    const { storage } = setup();
    expect((await storage.set('k'.repeat(500), 1)).success).toBe(true);
  });

  it('unserialisable values are VALIDATION failures, not thrown', async () => {
    const { storage, kvs } = setup();
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    expect(await storage.set('c', cyc)).toMatchObject({
      success: false,
      error: { code: 'VALIDATION' },
    });
    expect(await storage.set('u', undefined)).toMatchObject({
      success: false,
      error: { code: 'VALIDATION' },
    });
    expect(kvs.calls).toHaveLength(0);
  });

  it('delete removes the key and is a no-op for absent keys', async () => {
    const { storage, kvs } = setup();
    await storage.set('a', 1);
    expect((await storage.delete('a')).success).toBe(true);
    expect((await storage.delete('a')).success).toBe(true);
    expect(kvs.store.has('a')).toBe(false);
  });

  it('FT-14: throttled writes are RATE_LIMITED + retryable; SDK failures never throw', async () => {
    const { storage, kvs } = setup();
    kvs.failWhen = (op) =>
      op === 'set' ? new FakeKvsApiError(429, 'TOO_MANY_REQUESTS') : undefined;
    expect(await storage.set('k', 1)).toMatchObject({
      success: false,
      error: { code: 'RATE_LIMITED', retryable: true },
    });
    kvs.failWhen = (op) => (op === 'get' ? new TypeError('fetch failed') : undefined);
    expect(await storage.get('k')).toMatchObject({
      success: false,
      error: { code: 'UPSTREAM', retryable: true },
    });
    kvs.failWhen = (op) => (op === 'delete' ? new FakeKvsApiError(500, 'X') : undefined);
    expect(await storage.delete('k')).toMatchObject({
      success: false,
      error: { code: 'UPSTREAM', retryable: true },
    });
  });

  it('SDK-side oversize rejection (413) maps to STORAGE_LIMIT', async () => {
    const { storage, kvs } = setup();
    kvs.failWhen = () => new FakeKvsApiError(413, 'PAYLOAD_TOO_LARGE');
    expect(await storage.set('k', 1)).toMatchObject({
      success: false,
      error: { code: 'STORAGE_LIMIT' },
    });
  });

  it('logs unrecognised errors (code/status only, never the message) at warn', async () => {
    const { storage, kvs, warn } = setup();
    kvs.failWhen = () => new FakeKvsApiError(418, 'TEAPOT', 'secret message agg:PROJ');
    await storage.get('k');
    expect(warn).toHaveBeenCalledTimes(1);
    const [msg, ctx] = warn.mock.calls[0] ?? [];
    expect(msg).toBe('[kvsStorage.classify] unrecognised storage error');
    expect(ctx).toEqual({ op: 'get', status: 418, code: 'TEAPOT' });
  });
});

describe('kvs storage: setIfAbsent (keyPolicy FAIL_IF_EXISTS, SPIKE S4)', () => {
  it('creates when absent (true), reports false when it already exists, and keeps the first value', async () => {
    const { storage, kvs } = setup();
    expect(await storage.setIfAbsent('lease:PROJ', { runId: 'a' })).toEqual({
      success: true,
      data: true,
    });
    expect(await storage.setIfAbsent('lease:PROJ', { runId: 'b' })).toEqual({
      success: true,
      data: false,
    });
    expect(kvs.store.get('lease:PROJ')).toEqual({ runId: 'a' });
    expect(kvs.setOptionsSeen[0]).toMatchObject({ keyPolicy: 'FAIL_IF_EXISTS' });
  });

  it('combines FAIL_IF_EXISTS with ttl (lease expiry)', async () => {
    const { storage, kvs } = setup();
    await storage.setIfAbsent('lease:X', 1, { ttlSeconds: 1200 });
    expect(kvs.setOptionsSeen[0]).toEqual({
      ttl: { value: 20, unit: 'MINUTES' },
      keyPolicy: 'FAIL_IF_EXISTS',
    });
  });

  it.each([
    new FakeKvsApiError(409, 'CONFLICT'),
    new FakeKvsApiError(412, 'PRECONDITION_FAILED'),
    new FakeKvsApiError(400, 'KEY_ALREADY_EXISTS'),
  ])('any recognised "exists" error (%j) is ok(false)', async (err) => {
    const { storage, kvs } = setup();
    kvs.failWhen = () => err;
    expect(await storage.setIfAbsent('k', 1)).toEqual({ success: true, data: false });
  });

  it('other failures are NOT swallowed as "exists"', async () => {
    const { storage, kvs } = setup();
    kvs.failWhen = () => new FakeKvsApiError(500, 'X');
    expect(await storage.setIfAbsent('k', 1)).toMatchObject({
      success: false,
      error: { code: 'UPSTREAM' },
    });
    kvs.failWhen = () => new FakeKvsApiError(429, 'X');
    expect(await storage.setIfAbsent('k', 1)).toMatchObject({
      success: false,
      error: { code: 'RATE_LIMITED' },
    });
  });

  it('FT-05: of two concurrent creators exactly one wins', async () => {
    const { storage } = setup();
    const results = await Promise.all([
      storage.setIfAbsent('lease:P', 'a'),
      storage.setIfAbsent('lease:P', 'b'),
    ]);
    expect(results.filter((r) => r.success && r.data).length).toBe(1);
  });
});

describe('kvs storage: getMany', () => {
  it('returns only the present keys, de-duplicates and validates keys', async () => {
    const { storage, kvs } = setup();
    await storage.set('a', 1);
    await storage.set('c', 3);
    kvs.calls.length = 0;
    const r = await storage.getMany<number>(['a', 'b', 'c', 'a']);
    expect(r.success && [...r.data.entries()]).toEqual([
      ['a', 1],
      ['c', 3],
    ]);
    expect(kvs.calls.filter((c) => c.startsWith('get:'))).toHaveLength(3);
    expect(await storage.getMany(['ok', ''])).toMatchObject({
      success: false,
      error: { code: 'STORAGE_LIMIT' },
    });
  });

  it('empty input is ok and makes no calls', async () => {
    const { storage, kvs } = setup();
    expect(await storage.getMany([])).toEqual({ success: true, data: new Map() });
    expect(kvs.calls).toHaveLength(0);
  });

  it('reads with bounded parallelism (never more than 10 in flight, and does use parallelism)', async () => {
    const { storage, kvs } = setup();
    kvs.latency = () => new Promise((r) => setTimeout(r, 2));
    const keys = Array.from({ length: 60 }, (_, i) => `k${i}`);
    for (const k of keys) kvs.store.set(k, k);
    const r = await storage.getMany<string>(keys);
    expect(r.success && r.data.size).toBe(60);
    expect(kvs.maxInFlight).toBe(10);
  });

  it('honours a custom concurrency and handles fewer keys than workers', async () => {
    const kvs = createFakeKvs();
    kvs.latency = () => new Promise((r) => setTimeout(r, 1));
    const storage = createKvsStorage({ kvs, getManyConcurrency: 3 });
    const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
    await storage.getMany(keys);
    expect(kvs.maxInFlight).toBe(3);
    kvs.maxInFlight = 0;
    await storage.getMany(['a']);
    expect(kvs.maxInFlight).toBe(1);
  });

  it('fails the whole call on a read error, deterministically (lowest key index) and stops early', async () => {
    const { storage, kvs } = setup();
    for (let i = 0; i < 100; i += 1) kvs.store.set(`k${i}`, i);
    kvs.failWhen = (_op, key) =>
      key === 'k5'
        ? new FakeKvsApiError(429, 'X')
        : key === 'k7'
          ? new FakeKvsApiError(500, 'X')
          : undefined;
    const r = await storage.getMany(Array.from({ length: 100 }, (_, i) => `k${i}`));
    expect(r).toMatchObject({ success: false, error: { code: 'RATE_LIMITED' } });
    expect(kvs.calls.length).toBeLessThan(100);
  });
});

describe('kvs storage: transact', () => {
  it('applies sets and deletes atomically with per-key ttl', async () => {
    const { storage, kvs } = setup();
    await storage.set('old', 1);
    const r = await storage.transact([
      { type: 'set', key: 'mf:P', value: { seq: 2 } },
      { type: 'set', key: 'run:P:1', value: { s: 'ok' }, ttlSeconds: 30 * 86_400 },
      { type: 'delete', key: 'old' },
    ]);
    expect(r.success).toBe(true);
    expect(kvs.store.get('mf:P')).toEqual({ seq: 2 });
    expect(kvs.store.has('old')).toBe(false);
    expect(kvs.ttls.get('run:P:1')).toEqual({ value: 30, unit: 'DAYS' });
    expect(kvs.ttls.has('mf:P')).toBe(false);
    expect(kvs.calls.filter((c) => c.startsWith('transact'))).toEqual(['transact:3']);
  });

  it('empty transaction is a no-op without a network call', async () => {
    const { storage, kvs } = setup();
    expect(await storage.transact([])).toEqual({ success: true, data: undefined });
    expect(kvs.calls).toHaveLength(0);
  });

  it('exactly 25 ops is allowed; 26 is STORAGE_LIMIT before the SDK is touched', async () => {
    const { storage, kvs } = setup();
    const mk = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ type: 'set' as const, key: `k${i}`, value: i }));
    expect((await storage.transact(mk(25))).success).toBe(true);
    kvs.calls.length = 0;
    expect(await storage.transact(mk(26))).toMatchObject({
      success: false,
      error: { code: 'STORAGE_LIMIT', retryable: false },
    });
    expect(kvs.calls).toHaveLength(0);
  });

  it('duplicate keys (even set+delete of the same key) are rejected up front', async () => {
    const { storage, kvs } = setup();
    expect(
      await storage.transact([
        { type: 'set', key: 'a', value: 1 },
        { type: 'delete', key: 'a' },
      ]),
    ).toMatchObject({ success: false, error: { code: 'STORAGE_LIMIT' } });
    expect(kvs.calls).toHaveLength(0);
  });

  it('rejects an invalid key, an oversize value and an invalid ttl anywhere in the batch (all-or-nothing)', async () => {
    const { storage, kvs } = setup();
    const huge = { x: 'x'.repeat(KVS_MAX_VALUE_BYTES) };
    for (const bad of [
      { type: 'set' as const, key: '', value: 1 },
      { type: 'set' as const, key: 'big', value: huge },
      { type: 'set' as const, key: 'ttl', value: 1, ttlSeconds: -5 },
      { type: 'delete' as const, key: 'k'.repeat(501) },
      { type: 'set' as const, key: 'u', value: undefined },
    ]) {
      const r = await storage.transact([{ type: 'set', key: 'good', value: 1 }, bad]);
      expect(r.success).toBe(false);
    }
    expect(kvs.calls).toHaveLength(0);
    expect(kvs.store.size).toBe(0);
  });

  it('enforces the 4 MB transaction payload ceiling', async () => {
    const { storage } = setup();
    const chunkValue = { x: 'y'.repeat(200 * 1024) };
    const ops = Array.from({ length: 21 }, (_, i) => ({
      type: 'set' as const,
      key: `b${i}`,
      value: chunkValue,
    }));
    const total = ops.length * (jsonByteLength(chunkValue) ?? 0);
    expect(total).toBeGreaterThan(KVS_MAX_TRANSACTION_BYTES);
    expect(await storage.transact(ops)).toMatchObject({
      success: false,
      error: { code: 'STORAGE_LIMIT' },
    });
  });

  it('SDK transaction failure is mapped (409 retryable CONFLICT) and nothing is partially applied by the adapter', async () => {
    const { storage, kvs } = setup();
    kvs.failWhen = (op) => (op === 'transact' ? new FakeKvsApiError(409, 'CONFLICT') : undefined);
    const r = await storage.transact([{ type: 'set', key: 'a', value: 1 }]);
    expect(r).toMatchObject({ success: false, error: { code: 'CONFLICT', retryable: true } });
    expect(kvs.store.size).toBe(0);
  });
});
