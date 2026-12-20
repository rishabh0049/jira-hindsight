import { describe, expect, it } from 'vitest';
import type { TransactOp } from '@/app/ports';
import { FakeClock, InMemoryStorage } from '@tests/support/fakes';

const KB = 1024;
const mk = (opts: ConstructorParameters<typeof InMemoryStorage>[0] = {}) => {
  const clock = new FakeClock();
  return { clock, s: new InMemoryStorage({ clock, ...opts }) };
};
const code = (r: { success: boolean; error?: { code: string } }) =>
  r.success ? 'ok' : r.error?.code;

describe('InMemoryStorage basics', () => {
  it('round-trips, returns undefined for absent, and never aliases', async () => {
    const { s } = mk();
    const v = { a: [1, 2], d: new Date(0), u: undefined };
    expect((await s.set('k', v)).success).toBe(true);
    v.a.push(3);
    const got = await s.get<{ a: number[]; d: string }>('k');
    expect(got.success && got.data).toEqual({ a: [1, 2], d: '1970-01-01T00:00:00.000Z' });
    if (got.success && got.data) got.data.a.push(9);
    expect(s.dump()).toEqual({ k: { a: [1, 2], d: '1970-01-01T00:00:00.000Z' } });
    const miss = await s.get('nope');
    expect(miss.success && miss.data).toBeUndefined();
    const many = await s.getMany<unknown>(['k', 'nope']);
    expect(many.success && [...many.data.keys()]).toEqual(['k']);
    expect((await s.delete('k')).success).toBe(true);
    expect((await s.delete('k')).success).toBe(true);
    expect(s.has('k')).toBe(false);
  });

  it('rejects null/undefined/circular/bigint values as VALIDATION', async () => {
    const { s } = mk();
    const circ: Record<string, unknown> = {};
    circ.self = circ;
    for (const v of [null, undefined, circ, 10n])
      expect(code(await s.set('k', v))).toBe('VALIDATION');
    expect(s.keys()).toEqual([]);
  });
});

describe('limits', () => {
  it('value size is measured in UTF-8 JSON bytes (240 KiB)', async () => {
    const { s } = mk();
    expect((await s.set('a', 'x'.repeat(240 * KB - 2))).success).toBe(true);
    const over = await s.set('b', 'x'.repeat(240 * KB - 1));
    expect(code(over)).toBe('STORAGE_LIMIT');
    expect(!over.success && over.error.retryable).toBe(false);
    expect(code(await s.set('c', '€'.repeat(81 * KB)))).toBe('STORAGE_LIMIT');
    expect(s.sizeOf('a')).toBe(240 * KB);
  });

  it('key rules: non-empty, <=500, Forge charset', async () => {
    const { s } = mk();
    expect((await s.set('a'.repeat(500), 1)).success).toBe(true);
    for (const k of ['', 'a'.repeat(501), 'bad/key', 'cfg:{PK}', '   ']) {
      expect(code(await s.set(k, 1))).toBe('STORAGE_LIMIT');
      expect(code(await s.get(k))).toBe('STORAGE_LIMIT');
      expect(code(await s.delete(k))).toBe('STORAGE_LIMIT');
    }
    expect((await s.set('mf:PK.1_x-y #z', 1)).success).toBe(true);
    expect(code(await s.getMany(['ok', 'bad/key']))).toBe('STORAGE_LIMIT');
  });

  it('nesting depth <= 31', async () => {
    const { s } = mk();
    const nest = (n: number): unknown => {
      let v: unknown = 1;
      for (let i = 0; i < n; i += 1) v = { v };
      return v;
    };
    expect((await s.set('ok', nest(31))).success).toBe(true);
    expect(code(await s.set('deep', nest(32)))).toBe('STORAGE_LIMIT');
    expect((await s.set('str', { s: '{[[{"\\"' })).success).toBe(true);
  });

  it('batch key limit is configurable', async () => {
    const { s } = mk({ limits: { maxBatchKeys: 2 } });
    expect(code(await s.getMany(['a', 'b', 'c']))).toBe('STORAGE_LIMIT');
  });
});

describe('TTL and setIfAbsent', () => {
  it('expired keys are invisible everywhere and can be re-created', async () => {
    const { s, clock } = mk();
    await s.set('t', 1, { ttlSeconds: 10 });
    await s.transact([{ type: 'set', key: 'u', value: 2, ttlSeconds: 5 }]);
    expect(s.expiresAt('t')).toBe(clock.now() + 10_000);
    await clock.advance(6000);
    expect(s.has('u')).toBe(false);
    await clock.advance(5000);
    const g = await s.get('t');
    expect(g.success && g.data).toBeUndefined();
    const m = await s.getMany(['t']);
    expect(m.success && m.data.size).toBe(0);
    const created = await s.setIfAbsent('t', 'new');
    expect(created.success && created.data).toBe(true);
    expect(s.keys()).toEqual(['t']);
    expect(s.totalBytes()).toBeGreaterThan(0);
  });

  it('rejects bad TTLs', async () => {
    const { s } = mk();
    for (const ttlSeconds of [0, -1, Number.NaN]) {
      expect(code(await s.set('k', 1, { ttlSeconds }))).toBe('VALIDATION');
    }
  });

  it('setIfAbsent is atomic under concurrency', async () => {
    const { s } = mk();
    const rs = await Promise.all(
      Array.from({ length: 10 }, (_, i) => s.setIfAbsent('lease:PK', { i })),
    );
    expect(rs.filter((r) => r.success && r.data)).toHaveLength(1);
    expect(code(await s.setIfAbsent('bad/key', 1))).toBe('STORAGE_LIMIT');
  });
});

describe('transact', () => {
  const sets = (n: number, size = 10): TransactOp[] =>
    Array.from({ length: n }, (_, i) => ({
      type: 'set',
      key: `k${String(i)}`,
      value: 'x'.repeat(size),
    }));

  it('25 ops ok, 26 fail; empty is a no-op', async () => {
    const { s } = mk();
    expect((await s.transact([])).success).toBe(true);
    expect((await s.transact(sets(25))).success).toBe(true);
    expect(code(await s.transact(sets(26)))).toBe('STORAGE_LIMIT');
    expect(s.keys()).toHaveLength(25);
  });

  it('is all-or-nothing', async () => {
    const { s } = mk();
    await s.set('keep', 'old');
    const r = await s.transact([
      { type: 'set', key: 'keep', value: 'new' },
      { type: 'delete', key: 'other' },
      { type: 'set', key: 'big', value: 'x'.repeat(241 * KB) },
    ]);
    expect(code(r)).toBe('STORAGE_LIMIT');
    expect(s.dump()).toEqual({ keep: 'old' });
    expect(
      code(
        await s.transact([
          { type: 'set', key: 'a', value: 1 },
          { type: 'set', key: 'bad/k', value: 1 },
        ]),
      ),
    ).toBe('STORAGE_LIMIT');
    expect(s.keys()).toEqual(['keep']);
  });

  it('applies sets and deletes together; duplicate keys and bad ops rejected', async () => {
    const { s } = mk();
    await s.set('gone', 1);
    expect(
      (
        await s.transact([
          { type: 'delete', key: 'gone' },
          { type: 'set', key: 'new', value: { a: 1 } },
        ])
      ).success,
    ).toBe(true);
    expect(s.dump()).toEqual({ new: { a: 1 } });
    expect(
      code(
        await s.transact([
          { type: 'set', key: 'd', value: 1 },
          { type: 'delete', key: 'd' },
        ]),
      ),
    ).toBe('VALIDATION');
    expect(code(await s.transact([{ type: 'nope', key: 'x' } as never]))).toBe('VALIDATION');
    expect(code(await s.transact([null as never]))).toBe('VALIDATION');
    expect(code(await s.transact([{ type: 'set', key: 'v', value: undefined }]))).toBe(
      'VALIDATION',
    );
  });

  it('enforces the 4 MB payload cap', async () => {
    const { s } = mk();
    expect(code(await s.transact(sets(20, 230 * KB)))).toBe('STORAGE_LIMIT');
    expect(s.keys()).toEqual([]);
  });
});

describe('rate limits', () => {
  it('writes beyond the per-minute budget are RATE_LIMITED (retryable) and recover', async () => {
    const { s, clock } = mk({ writesPerMinute: 3 });
    for (let i = 0; i < 3; i += 1) expect((await s.set(`k${String(i)}`, 1)).success).toBe(true);
    const r = await s.set('k9', 1);
    expect(code(r)).toBe('RATE_LIMITED');
    expect(!r.success && r.error.retryable).toBe(true);
    expect(!r.success && r.error.details?.retryAfterMs).toBe(60_000);
    expect(s.has('k9')).toBe(false);
    await clock.advance(60_001);
    expect((await s.set('k9', 1)).success).toBe(true);
  });

  it('counts 10 KB units; transact is one write; reads have their own budget', async () => {
    const { s } = mk({ writesPerMinute: 4, readsPerMinute: 2 });
    expect((await s.set('big', 'x'.repeat(25 * KB))).success).toBe(true); // 3 units
    expect(
      (await s.transact([{ type: 'set', key: 't', value: 'x'.repeat(100 * KB) }])).success,
    ).toBe(true); // 1 unit
    expect(code(await s.set('z', 1))).toBe('RATE_LIMITED');
    expect((await s.get('big')).success).toBe(true); // 3 units -> over budget afterwards
    expect(code(await s.get('t'))).toBe('RATE_LIMITED');
  });
});

describe('fault injection', () => {
  it('failNext defaults to retryable UPSTREAM, accepts error codes and times', async () => {
    const { s } = mk();
    const h = s.failNext('set');
    const r = await s.set('a', 1);
    expect(code(r)).toBe('UPSTREAM');
    expect(!r.success && r.error.retryable).toBe(true);
    expect(h.hits).toBe(1);
    expect((await s.set('a', 1)).success).toBe(true);
    s.failNext('*', 'RATE_LIMITED', { times: 2 });
    expect(code(await s.get('a'))).toBe('RATE_LIMITED');
    expect(code(await s.delete('a'))).toBe('RATE_LIMITED');
    expect((await s.get('a')).success).toBe(true);
  });

  it('failWhen matches by predicate; cancel stops it', async () => {
    const { s } = mk();
    const h = s.failWhen((c) => c.keys.some((k) => k.startsWith('mf:')));
    expect(code(await s.set('mf:PK', 1))).toBe('UPSTREAM');
    expect((await s.set('other', 1)).success).toBe(true);
    h.cancel();
    expect((await s.set('mf:PK', 1)).success).toBe(true);
  });

  it('failAfter(n) lets n calls through then fails the rest (crash)', async () => {
    const { s } = mk();
    s.failAfter(2, 'set', { code: 'INTERNAL', message: 'boom', retryable: false });
    expect((await s.set('a', 1)).success).toBe(true);
    expect((await s.get('a')).success).toBe(true);
    expect((await s.set('b', 1)).success).toBe(true);
    expect(code(await s.set('c', 1))).toBe('INTERNAL');
    expect(code(await s.set('d', 1))).toBe('INTERNAL');
    s.clearFaults();
    expect((await s.set('e', 1)).success).toBe(true);
  });

  it('afterCommit applies the write but reports failure (lost ack)', async () => {
    const { s } = mk();
    s.failNext('transact', undefined, { afterCommit: true });
    expect(code(await s.transact([{ type: 'set', key: 'a', value: 1 }]))).toBe('UPSTREAM');
    expect(s.dump()).toEqual({ a: 1 });
  });

  it('a throwing predicate surfaces as INTERNAL, not a throw', async () => {
    const { s } = mk();
    s.failWhen(() => {
      throw new Error('bug');
    });
    expect(code(await s.get('a'))).toBe('INTERNAL');
  });

  it('latency runs on the fake clock', async () => {
    const { s, clock } = mk();
    s.latency(250);
    const p = s.set('a', 1);
    await clock.flush();
    expect(s.has('a')).toBe(false);
    await clock.advance(250);
    expect((await p).success).toBe(true);
    expect(s.has('a')).toBe(true);
  });
});

describe('inspection, snapshots, stats', () => {
  it('tracks counts, bytes and call log; resetStats clears', async () => {
    const { s } = mk();
    await s.set('a', 'xx');
    await s.get('a');
    await s.getMany(['a']);
    await s.set('bad/key', 1);
    expect(s.opCounts).toMatchObject({ set: 2, get: 1, getMany: 1 });
    expect(s.bytesWritten).toBe(4);
    expect(s.bytesRead).toBe(8);
    expect(s.calls.map((c) => c.ok)).toEqual([true, true, true, false]);
    expect(s.calls[3]?.code).toBe('STORAGE_LIMIT');
    expect(s.keys('a')).toEqual(['a']);
    s.resetStats();
    expect(s.calls).toEqual([]);
    expect(s.opCounts.set).toBe(0);
  });

  it('recordCalls:false skips the log', async () => {
    const { s } = mk({ recordCalls: false });
    await s.set('a', 1);
    expect(s.calls).toEqual([]);
  });

  it('snapshot/restore/restart: persisted survives, in-flight does not', async () => {
    const { s, clock } = mk();
    await s.set('a', 1);
    await s.set('t', 2, { ttlSeconds: 100 });
    const snap = s.snapshot();
    await s.set('b', 2);
    s.failNext('get');
    s.latency(5);
    s.restore(snap);
    expect(s.keys()).toEqual(['a', 't']);
    expect((await s.get('a')).success).toBe(true);
    const fresh = new InMemoryStorage({ clock });
    fresh.restore(snap);
    expect(fresh.dump()).toEqual({ a: 1, t: 2 });
    expect(fresh.expiresAt('t')).toBe(snap.takenAt + 100_000);
    fresh.failNext('get');
    fresh.restart();
    expect((await fresh.get('a')).success).toBe(true);
  });

  it('seed bypasses counters and validates loudly', async () => {
    const { s } = mk();
    s.seed({ a: 1, b: 2 }, { ttlSeconds: 5 });
    expect(s.opCounts.set).toBe(0);
    expect(s.keys()).toEqual(['a', 'b']);
    expect(() => {
      s.seed({ 'bad/key': 1 });
    }).toThrow();
    expect(() => {
      s.seed({ k: undefined });
    }).toThrow();
  });
});
