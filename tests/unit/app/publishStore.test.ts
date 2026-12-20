import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Keys } from '@/app/keys';
import { collectGarbage, loadInventory, recordIntent, referencedKeys } from '@/app/publish/gc';
import { loadSnapshot, publishSnapshot, readManifest } from '@/app/publish/manifest';
import {
  SCHEMA_VERSION,
  RunSchema,
  ChunkRecordSchema,
  LeaseSchema,
  SnapshotManifestSchema,
} from '@/app/records';
import type { Run, SnapshotManifest } from '@/app/records';
import { readValidated } from '@/app/store';
import { mapLimit, chunk } from '@/app/util/mapLimit';
import { canonicalJson } from '@/app/util/canonicalJson';
import { encodeBlob } from '@/core/codec';
import { realCompressor } from '@tests/support/fakes';
import { createTestApp } from '@tests/support/harness';
import { JiraWorld } from '@tests/support/fakes';

const mkApp = () => createTestApp({ world: new JiraWorld() });
const manifest = (seq: number, over: Partial<SnapshotManifest> = {}): SnapshotManifest => ({
  schemaV: SCHEMA_VERSION,
  seq,
  computedAt: 1,
  lastFullAt: 1,
  source: 'live',
  settingsHash: 'abcdef0123456789',
  windowHours: 72,
  lossThreshold: 25,
  lookbackDays: 90,
  coverage: { analyzed: 1, eligible: 1, pct: 100 },
  degraded: [],
  shardVer: { '0': seq, '5': seq },
  keys: {
    agg: Keys.agg('PK', seq),
    gd: Keys.guardDigest('PK', seq),
    rp: Keys.replayDigest('PK', seq),
  },
  runId: `run-${String(seq)}`,
  unmappedStatuses: [],
  capped: false,
  ...over,
});
const run = (id: string, status: Run['status']): Run =>
  RunSchema.parse({
    runId: id,
    project: 'PK',
    type: 'full',
    status,
    startedAt: 1,
    updatedAt: 1,
    settingsHash: 'h',
    settings: {
      version: 1,
      enabled: true,
      statusOverrides: {},
      windowHours: 72,
      lossThreshold: 25,
      lookbackDays: 90,
      issueTypes: [],
      agentAccountIds: [],
      extraLexicon: [],
      excludedResolutions: [],
      sampleMode: false,
    },
    lookbackDays: 90,
    watermarkAt: 1,
    issueTotal: 0,
    chunkTotal: 0,
    chunkDone: 0,
    chunkDead: 0,
    errors: [],
    pointsUsed: 0,
    pointBudget: 1,
    degraded: [],
  });

describe('store.readValidated / records', () => {
  it('absent => undefined; valid => parsed; invalid => CORRUPT_BLOCK (key family only, no value leak); storage error propagates', async () => {
    const a = mkApp();
    const schema = z.object({ n: z.number() }).strict();
    const absent = await readValidated(a.storage, 'x:1', schema);
    expect(absent.success && absent.data).toBeUndefined();
    await a.storage.set('x:1', { n: 1 });
    const good = await readValidated(a.storage, 'x:1', schema);
    expect(good.success && good.data).toEqual({ n: 1 });
    await a.storage.set('x:2', { n: 'secret-ticket-text' });
    const bad = await readValidated(a.storage, 'x:2', schema);
    expect(!bad.success && bad.error.code).toBe('CORRUPT_BLOCK');
    expect(JSON.stringify(bad)).not.toContain('secret-ticket-text');
    expect(!bad.success && bad.error.details).toEqual({ key: 'x' });
    a.storage.failNext('get');
    expect((await readValidated(a.storage, 'x:1', schema)).success).toBe(false);
  });
  it('strict schemas reject unknown keys; run defaults attempts', () => {
    expect(
      LeaseSchema.safeParse({ runId: 'r', expiresAt: 1, token: 'tokentoken', extra: 1 }).success,
    ).toBe(false);
    expect(SnapshotManifestSchema.safeParse({ ...manifest(1), seq: -1 }).success).toBe(false);
    expect(
      SnapshotManifestSchema.safeParse({
        ...manifest(1),
        coverage: { analyzed: 1, eligible: 1, pct: 101 },
      }).success,
    ).toBe(false);
    expect(run('r1', 'queued').attempts).toEqual({ watchdog: 0, finalize: 0 });
    expect(ChunkRecordSchema.safeParse({}).success).toBe(false);
  });
  it('readManifest: corrupt/unknown-schema manifest => NOT_SYNCED (EC-47); absent => undefined', async () => {
    const a = mkApp();
    const none = await readManifest(a.deps, 'PK');
    expect(none.success && none.data).toBeUndefined();
    await a.storage.set(Keys.manifest('PK'), { ...manifest(1), schemaV: 2 });
    const bad = await readManifest(a.deps, 'PK');
    expect(!bad.success && bad.error.code).toBe('NOT_SYNCED');
    a.storage.clearFaults();
    a.storage.failNext('get');
    const err = await readManifest(a.deps, 'PK');
    expect(!err.success && err.error.code).not.toBe('NOT_SYNCED');
  });
});

describe('publishSnapshot', () => {
  const claimOf = (a: ReturnType<typeof mkApp>, seq: number) =>
    a.dump()[Keys.publishClaim('PK', seq)];

  it('first publish: claim + manifest + extra ops commit atomically', async () => {
    const a = mkApp();
    const r = await publishSnapshot(a.deps, {
      projectKey: 'PK',
      runId: 'run-1',
      prev: undefined,
      next: manifest(1),
      extraOps: [{ type: 'set', key: 'extra:1', value: 1 }],
    });
    expect(r.success).toBe(true);
    expect(claimOf(a, 1)).toEqual({ runId: 'run-1', expiresAt: a.clock.now() + 3_600_000 });
    expect(a.storage.has('extra:1')).toBe(true);
    const mf = await readManifest(a.deps, 'PK');
    expect(mf.success && mf.data?.seq).toBe(1);
  });

  it('seq mismatch (not prev.seq + 1) is rejected as INTERNAL and writes nothing', async () => {
    const a = mkApp();
    const r = await publishSnapshot(a.deps, {
      projectKey: 'PK',
      runId: 'run-1',
      prev: undefined,
      next: manifest(3),
      extraOps: [],
    });
    expect(!r.success && r.error.code).toBe('INTERNAL');
    expect(a.storage.keys()).toEqual([]);
  });

  it('same run re-delivered (claim already ours) proceeds; a different live run => CONCURRENT_PUBLISH', async () => {
    const a = mkApp();
    await a.storage.set(Keys.run('PK', 'run-1'), run('run-1', 'finalizing'));
    await a.storage.setIfAbsent(Keys.publishClaim('PK', 1), { runId: 'run-1' });
    const same = await publishSnapshot(a.deps, {
      projectKey: 'PK',
      runId: 'run-1',
      prev: undefined,
      next: manifest(1),
      extraOps: [],
    });
    expect(same.success).toBe(true);

    const b = mkApp();
    await b.storage.set(Keys.run('PK', 'run-1'), run('run-1', 'finalizing'));
    await b.storage.setIfAbsent(Keys.publishClaim('PK', 1), { runId: 'run-1' });
    const other = await publishSnapshot(b.deps, {
      projectKey: 'PK',
      runId: 'run-2',
      prev: undefined,
      next: manifest(1),
      extraOps: [],
    });
    expect(!other.success && other.error.code).toBe('CONCURRENT_PUBLISH');
    expect(b.storage.has(Keys.manifest('PK'))).toBe(false);
  });

  it('regression: a claim left by a FAILED (or vanished) run does not block publishing', async () => {
    for (const holder of ['failed', 'missing'] as const) {
      const a = mkApp();
      if (holder === 'failed') await a.storage.set(Keys.run('PK', 'run-1'), run('run-1', 'failed'));
      await a.storage.setIfAbsent(Keys.publishClaim('PK', 1), { runId: 'run-1' });
      const r = await publishSnapshot(a.deps, {
        projectKey: 'PK',
        runId: 'run-2',
        prev: undefined,
        next: manifest(1),
        extraOps: [],
      });
      expect(r.success).toBe(true);
      expect(claimOf(a, 1)).toEqual({ runId: 'run-2', expiresAt: a.clock.now() + 3_600_000 });
    }
  });

  it('pointer moved since read: CONCURRENT_PUBLISH; already published by this very run: no-op success', async () => {
    const a = mkApp();
    await a.storage.set(Keys.manifest('PK'), manifest(1, { runId: 'other' }));
    const r = await publishSnapshot(a.deps, {
      projectKey: 'PK',
      runId: 'run-9',
      prev: undefined,
      next: manifest(1),
      extraOps: [],
    });
    expect(!r.success && r.error.code).toBe('CONCURRENT_PUBLISH');
    const b = mkApp();
    await b.storage.set(Keys.manifest('PK'), manifest(1, { runId: 'run-1' }));
    const again = await publishSnapshot(b.deps, {
      projectKey: 'PK',
      runId: 'run-1',
      prev: undefined,
      next: manifest(1),
      extraOps: [],
    });
    expect(again.success).toBe(true);
  });

  it('storage failures at each step surface as failures (claim, holder read, manifest read, transact)', async () => {
    for (const op of ['setIfAbsent', 'get', 'transact'] as const) {
      const a = mkApp();
      a.storage.failNext(op);
      const r = await publishSnapshot(a.deps, {
        projectKey: 'PK',
        runId: 'run-1',
        prev: undefined,
        next: manifest(1),
        extraOps: [],
      });
      expect(r.success).toBe(false);
    }
  });
});

describe('loadSnapshot', () => {
  const put = async (a: ReturnType<typeof mkApp>, seq: number): Promise<void> => {
    const m = manifest(seq);
    await a.storage.set(Keys.manifest('PK'), m);
    for (const [k, v] of [
      [m.keys.agg, 'agg'],
      [m.keys.gd, 'gd'],
      [m.keys.rp, 'rp'],
    ] as const) {
      const enc = encodeBlob({ v: 1, computedAt: 5, which: v }, { compressor: realCompressor });
      if (!enc.success) throw new Error('enc');
      await a.storage.set(k, enc.data);
    }
  };
  it('no manifest => undefined; parts are selective', async () => {
    const a = mkApp();
    const none = await loadSnapshot(a.deps, 'PK', { agg: true });
    expect(none.success && none.data).toBeUndefined();
    await put(a, 2);
    const s = await loadSnapshot(a.deps, 'PK', { guard: true });
    expect(s.success && [s.data?.agg, s.data?.guard !== undefined, s.data?.replay]).toEqual([
      undefined,
      true,
      undefined,
    ]);
    const all = await loadSnapshot(a.deps, 'PK', { agg: true, guard: true, replay: true });
    expect(all.success && all.data?.replay).toMatchObject({ which: 'rp' });
  });
  it('GC race: a missing key is retried once (manifest re-read) and then STALE_SNAPSHOT_RETRY', async () => {
    const a = mkApp();
    await put(a, 2);
    await a.storage.delete(Keys.agg('PK', 2));
    const r = await loadSnapshot(a.deps, 'PK', { agg: true });
    expect(!r.success && [r.error.code, r.error.retryable]).toEqual(['STALE_SNAPSHOT_RETRY', true]);
    expect(
      a.storage.calls.filter((c) => c.op === 'get' && c.keys[0] === Keys.manifest('PK')),
    ).toHaveLength(2);
  });
  it('corrupt part => CORRUPT_BLOCK; non-string part => CORRUPT_BLOCK; envelope missing => CORRUPT_BLOCK', async () => {
    const a = mkApp();
    await put(a, 2);
    await a.storage.set(Keys.agg('PK', 2), 'garbage');
    const r = await loadSnapshot(a.deps, 'PK', { agg: true });
    expect(!r.success && r.error.code).not.toBe('STALE_SNAPSHOT_RETRY');
    await a.storage.set(Keys.agg('PK', 2), { not: 'a string' });
    const r2 = await loadSnapshot(a.deps, 'PK', { agg: true });
    expect(!r2.success && r2.error.code).toBe('CORRUPT_BLOCK');
    const enc = encodeBlob({ hello: 1 }, { compressor: realCompressor });
    if (!enc.success) throw new Error('enc');
    await a.storage.set(Keys.agg('PK', 2), enc.data);
    const r3 = await loadSnapshot(a.deps, 'PK', { agg: true });
    expect(!r3.success && r3.error.code).toBe('CORRUPT_BLOCK');
  });
  it('storage errors propagate', async () => {
    const a = mkApp();
    await put(a, 2);
    a.storage.failNext('getMany');
    expect((await loadSnapshot(a.deps, 'PK', { agg: true })).success).toBe(false);
  });
});

describe('gc / inventory', () => {
  it('referencedKeys covers agg/gd/rp and every shard version', () => {
    expect(referencedKeys('PK', undefined).size).toBe(0);
    const k = referencedKeys('PK', manifest(4));
    expect([...k].sort()).toEqual(['agg:PK:4', 'blk:PK:0:4', 'blk:PK:5:4', 'gd:PK:4', 'rp:PK:4']);
  });
  it('recordIntent is write-ahead, unions with the existing inventory, sorted/deduped', async () => {
    const a = mkApp();
    const i1 = await recordIntent(a.deps, 'PK', ['b', 'a']);
    expect(i1.success && i1.data).toEqual(['a', 'b']);
    const i2 = await recordIntent(a.deps, 'PK', ['b', 'c']);
    expect(i2.success && i2.data).toEqual(['a', 'b', 'c']);
    const inv = await loadInventory(a.deps, 'PK');
    expect(inv.success && inv.data).toEqual(['a', 'b', 'c']);
  });
  it('inventory overflow (>2000 keys) => STORAGE_LIMIT, and write failures propagate', async () => {
    const a = mkApp();
    const r = await recordIntent(
      a.deps,
      'PK',
      Array.from({ length: 2001 }, (_, i) => `k${String(i)}`),
    );
    expect(!r.success && r.error.code).toBe('STORAGE_LIMIT');
    a.storage.failNext('set');
    expect((await recordIntent(a.deps, 'PK', ['x'])).success).toBe(false);
    a.storage.failNext('get');
    expect((await recordIntent(a.deps, 'PK', ['x'])).success).toBe(false);
  });
  it('collectGarbage deletes orphans, keeps current + previous generations; failed deletes stay inventoried', async () => {
    const a = mkApp();
    const cur = manifest(3);
    const prev = manifest(2);
    const live = [...referencedKeys('PK', cur), ...referencedKeys('PK', prev)];
    const orphans = ['blk:PK:7:9', 'agg:PK:1', 'blk:PK:0:1'];
    for (const k of [...live, ...orphans]) await a.storage.set(k, 'v');
    const inv = [...live, ...orphans];
    const r = await collectGarbage(a.deps, 'PK', inv, cur, prev);
    expect(r.success && r.data.deleted).toBe(3);
    for (const o of orphans) expect(a.storage.has(o)).toBe(false);
    for (const k of live) expect(a.storage.has(k)).toBe(true);
    const stored = await loadInventory(a.deps, 'PK');
    expect(stored.success && stored.data.sort()).toEqual([...new Set(live)].sort());

    a.storage.failWhen((c) => c.op === 'transact', 'UPSTREAM');
    const again = await collectGarbage(a.deps, 'PK', [...live, 'zzz'], cur, prev);
    expect(again.success && again.data.deleted).toBe(0);
    const kept = await loadInventory(a.deps, 'PK');
    expect(kept.success && kept.data).toContain('zzz');
    a.storage.clearFaults();
    a.storage.failNext('set');
    expect((await collectGarbage(a.deps, 'PK', [], cur, undefined)).success).toBe(false);
  });
});

describe('util', () => {
  it('mapLimit preserves order, bounds concurrency', async () => {
    let active = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (x) => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      await Promise.resolve();
      active -= 1;
      return x * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBeLessThanOrEqual(3);
    expect(await mapLimit([], 3, (x: number) => Promise.resolve(x))).toEqual([]);
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
  it('canonicalJson sorts keys recursively and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [{ z: 1, y: undefined, x: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[{"x":2,"z":1}]},"b":1}',
    );
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });
});
