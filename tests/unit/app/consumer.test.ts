import { describe, expect, it } from 'vitest';
import { handleSyncEvent, SyncEventSchema } from '@/app/sync/consumer';
import { createTestApp } from '@tests/support/harness';
import { JiraWorld } from '@tests/support/fakes';

describe('consumer router', () => {
  const app = () => createTestApp({ world: new JiraWorld() });

  it('drops malformed events (no retry loop) and never leaks their content', async () => {
    const a = app();
    for (const raw of [
      null,
      42,
      'x',
      {},
      { type: 'nope' },
      { type: 'chunk', runId: 'abcd', n: -1, part: 0, projectKey: 'PK', ids: [] },
      { type: 'chunk', runId: 'abcd', n: 0, part: 0, projectKey: 'pk', ids: [] },
      { type: 'chunk', runId: 'abcd', n: 0, part: 0, projectKey: 'PK', ids: ['abc'] },
      { type: 'finalize', runId: 'abcd', projectKey: 'PK', attempt: -2 },
      { type: 'start', projectKey: 'PK', trigger: 'hack' },
      { type: 'resume', runId: 'a', projectKey: 'PK' },
    ]) {
      expect(await handleSyncEvent(a.deps, raw, { retryCount: 0 })).toEqual({ status: 'ok' });
    }
    expect(a.logger.entries.filter((e) => e.message.includes('dropped malformed'))).toHaveLength(
      11,
    );
    expect(a.storage.keys()).toEqual([]);
  });

  it('dispatches each event type to its handler', async () => {
    const a = createTestApp({ issues: 60, seed: 2 });
    await a.enable();
    // start
    expect(
      await handleSyncEvent(
        a.deps,
        { type: 'start', projectKey: 'PK', trigger: 'manual' },
        { retryCount: 0 },
      ),
    ).toEqual({ status: 'ok' });
    expect(a.storage.keys('run:PK:')).toHaveLength(1);
    // duplicate start => ALREADY_RUNNING is swallowed
    expect(
      await handleSyncEvent(
        a.deps,
        { type: 'start', projectKey: 'PK', trigger: 'scheduled' },
        { retryCount: 0 },
      ),
    ).toEqual({ status: 'ok' });
    expect(a.logger.entries.some((e) => e.message.includes('did not create a run'))).toBe(true);
    // chunk + finalize + resume
    const chunks = a.queue.pushedBodies('chunk');
    expect(chunks.length).toBeGreaterThan(0);
    for (const c of chunks)
      expect(await handleSyncEvent(a.deps, c, { retryCount: 0 })).toEqual({ status: 'ok' });
    const fin = a.queue.pushedBodies('finalize')[0];
    expect(await handleSyncEvent(a.deps, fin, { retryCount: 0 })).toEqual({ status: 'ok' });
    expect((await a.manifest()).success).toBe(true);
    const mf = await a.manifest();
    expect(mf.success && mf.data?.seq).toBe(1);
    expect(
      await handleSyncEvent(
        a.deps,
        { type: 'resume', runId: 'doesnotexist', projectKey: 'PK' },
        { retryCount: 0 },
      ),
    ).toEqual({ status: 'ok' });
  });

  it('resume storage failure => retry (<3) then give up; thrown handler errors => retry then ok', async () => {
    const a = app();
    a.storage.failWhen((c) => c.op === 'get', 'UPSTREAM');
    const ev = { type: 'resume', runId: 'abcdef', projectKey: 'PK' };
    expect(await handleSyncEvent(a.deps, ev, { retryCount: 0 })).toEqual({
      status: 'retry',
      retryAfterSeconds: 60,
      reason: 'transient',
    });
    expect(await handleSyncEvent(a.deps, ev, { retryCount: 3 })).toEqual({ status: 'ok' });
    // an exception inside a handler is caught by the router
    const boom = {
      ...a.deps,
      storage: new Proxy(a.deps.storage, {
        get: () => () => {
          throw new Error('kaboom secret');
        },
      }),
    };
    const startEv = { type: 'start', projectKey: 'PK', trigger: 'manual' };
    expect(await handleSyncEvent(boom, startEv, { retryCount: 0 })).toEqual({
      status: 'retry',
      retryAfterSeconds: 60,
      reason: 'transient',
    });
    expect(await handleSyncEvent(boom, startEv, { retryCount: 5 })).toEqual({ status: 'ok' });
    expect(JSON.stringify(a.logger.entries)).not.toContain('kaboom');
  });

  it('schema accepts well-formed events of every type', () => {
    for (const ev of [
      { type: 'start', projectKey: 'PK', trigger: 'resume' },
      { type: 'chunk', runId: 'abcd', n: 0, part: 2, projectKey: 'PK', ids: ['1', '2'] },
      { type: 'finalize', runId: 'abcd', projectKey: 'PK', attempt: -1 },
      { type: 'resume', runId: 'abcd', projectKey: 'PK' },
    ])
      expect(SyncEventSchema.safeParse(ev).success).toBe(true);
  });
});
