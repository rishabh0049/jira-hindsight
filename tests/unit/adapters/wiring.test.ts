import { describe, expect, it, vi } from 'vitest';
import { createAdapters, createForgeAdapters } from '@/adapters';
import { createDefaultSdk } from '@/adapters/forge/sdk';
import * as handlers from '@/handlers';
import { createFakeKvs } from './support/fakeKvs';
import { createFakeQueue } from './support/fakeQueue';
import { createFakeJira } from './support/fakeJiraSdk';

describe('composition root', () => {
  it('wires every port against injected SDKs', async () => {
    const kvs = createFakeKvs();
    const q = createFakeQueue();
    const jira = createFakeJira(() => ({ json: [] }));
    const a = createAdapters({
      sdk: { jira: jira.sdk, kvs, Queue: q.Queue },
      env: { LOG_LEVEL: 'silent' },
    });
    expect((await a.storage.set('k', 1)).success).toBe(true);
    expect(
      (await a.queue.push([{ body: { type: 'finalize', runId: 'r', projectKey: 'P' } }] as never))
        .success,
    ).toBe(true);
    expect((await a.jira.getFields({ as: 'app', timeoutMs: 1000 })).success).toBe(true);
    expect(a.clock.now()).toBeGreaterThan(0);
    expect(a.crypto.sha256Hex('a')).toHaveLength(64);
    expect(a.compressor.gunzip(a.compressor.gzip(new Uint8Array([1])))).toEqual(
      new Uint8Array([1]),
    );
  });

  it('accepts custom logger/clock/queue key and defaults env to process.env', () => {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const clock = { now: () => 42, sleep: () => Promise.resolve() };
    const q = createFakeQueue();
    const a = createForgeAdapters({
      sdk: { jira: createFakeJira(() => ({})).sdk, kvs: createFakeKvs(), Queue: q.Queue },
      logger,
      clock,
      queueKey: 'other',
    });
    expect(a.logger).toBe(logger);
    expect(a.clock.now()).toBe(42);
    const b = createForgeAdapters({
      sdk: { jira: createFakeJira(() => ({})).sdk, kvs: createFakeKvs(), Queue: q.Queue },
    });
    expect(typeof b.logger.info).toBe('function');
  });

  it('default SDK bundle binds the real @forge packages without touching the network', () => {
    const sdk = createDefaultSdk();
    expect(sdk.jira.route`/rest/api/3/issue/${'DEMO-1'}`.value).toBe('/rest/api/3/issue/DEMO-1');
    expect(typeof sdk.jira.asApp().requestJira).toBe('function');
    expect(typeof sdk.jira.asUser().requestJira).toBe('function');
    expect(typeof sdk.kvs.transact().execute).toBe('function');
    expect(new sdk.Queue({ key: 'hindsight-sync' })).toBeDefined();
  });
});

describe('handler stubs', () => {
  it('export the six manifest entry points as functions', () => {
    expect(Object.keys(handlers).sort()).toEqual([
      'e2eWebtrigger',
      'rovoRouter',
      'scheduledSync',
      'syncConsumer',
      'uiResolver',
      'watchdog',
    ]);
    for (const fn of Object.values(handlers)) expect(typeof fn).toBe('function');
  });
});
