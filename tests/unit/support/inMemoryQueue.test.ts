import { describe, expect, it } from 'vitest';
import type { QueueEvent, SyncEvent, SyncOutcome } from '@/app/ports';
import { FakeClock, InMemoryQueue } from '@tests/support/fakes';

const start = (n = 0): SyncEvent => ({
  type: 'start',
  projectKey: `P${String(n)}`,
  trigger: 'manual',
});
const chunk = (n: number): SyncEvent => ({
  type: 'chunk',
  runId: 'r',
  part: 0,
  n,
  projectKey: 'PK',
  ids: [String(n)],
});
const ev = (body: SyncEvent, extra: Partial<QueueEvent> = {}): QueueEvent => ({ body, ...extra });
const mk = (o: ConstructorParameters<typeof InMemoryQueue>[0] = {}) => {
  const clock = new FakeClock();
  return { clock, q: new InMemoryQueue({ clock, ...o }) };
};
const code = (r: { success: boolean; error?: { code: string } }) =>
  r.success ? 'ok' : r.error?.code;

describe('push validation', () => {
  it('rejects bad bodies, delays, concurrency, sizes', async () => {
    const { q } = mk();
    for (const body of [[], null, 'x', 5])
      expect(code(await q.push([ev(body as never)]))).toBe('VALIDATION');
    expect(code(await q.push([null as never]))).toBe('VALIDATION');
    for (const d of [-1, 901, Number.NaN])
      expect(code(await q.push([ev(start(), { delayInSeconds: d })]))).toBe('VALIDATION');
    expect(code(await q.push([ev(start(), { delayInSeconds: 900 })]))).toBe('ok');
    expect(code(await q.push([ev(start(), { concurrency: { key: '', limit: 1 } })]))).toBe(
      'VALIDATION',
    );
    expect(code(await q.push([ev(start(), { concurrency: { key: 'k', limit: 0 } })]))).toBe(
      'VALIDATION',
    );
    const circ: Record<string, unknown> = {};
    circ.c = circ;
    expect(code(await q.push([ev(circ as never)]))).toBe('VALIDATION');
    const big = {
      type: 'chunk',
      runId: 'r',
      part: 0,
      n: 1,
      projectKey: 'PK',
      ids: ['x'.repeat(101 * 1024)],
    } as SyncEvent;
    expect(code(await q.push([ev(big)]))).toBe('VALIDATION');
    expect((await q.push([])).success).toBe(true);
  });

  it('splits large pushes like the production adapter (default)', async () => {
    const { q } = mk({ eventsPerMinute: Infinity });
    await q.push(Array.from({ length: 120 }, (_, i) => ev(chunk(i))));
    expect(q.pushRequests.map((r) => r.events)).toEqual([50, 50, 20]);
    expect(q.pushed).toHaveLength(120);
    const bulky = (i: number): SyncEvent => ({
      type: 'chunk',
      runId: 'r',
      part: 0,
      n: i,
      projectKey: 'PK',
      ids: ['y'.repeat(60 * 1024)],
    });
    const r2 = mk({ eventsPerMinute: Infinity }).q;
    await r2.push([ev(bulky(1)), ev(bulky(2)), ev(bulky(3)), ev(bulky(4))]);
    expect(r2.pushRequests.map((r) => r.events)).toEqual([3, 1]);
  });

  it('strict mode behaves like the raw SDK', async () => {
    const { q } = mk({ strictPushLimits: true, eventsPerMinute: Infinity });
    expect(code(await q.push(Array.from({ length: 51 }, (_, i) => ev(chunk(i)))))).toBe(
      'VALIDATION',
    );
    expect(code(await q.push(Array.from({ length: 50 }, (_, i) => ev(chunk(i)))))).toBe('ok');
    const bulky: SyncEvent = {
      type: 'chunk',
      runId: 'r',
      part: 0,
      n: 1,
      projectKey: 'PK',
      ids: ['y'.repeat(60 * 1024)],
    };
    expect(code(await q.push([ev(bulky), ev(bulky), ev(bulky), ev(bulky)]))).toBe('VALIDATION');
  });

  it('500 events/min limit with partial acceptance across split requests', async () => {
    const { q, clock } = mk({ eventsPerMinute: 60 });
    const r = await q.push(Array.from({ length: 120 }, (_, i) => ev(chunk(i))));
    expect(code(r)).toBe('RATE_LIMITED');
    expect(!r.success && r.error.retryable).toBe(true);
    expect(!r.success && r.error.details?.accepted).toBe(50);
    expect(q.pushed).toHaveLength(50);
    await clock.advance(60_001);
    expect(code(await q.push([ev(chunk(1))]))).toBe('ok');
    const d = mk();
    expect(code(await d.q.push(Array.from({ length: 500 }, (_, i) => ev(chunk(i)))))).toBe('ok');
    expect(code(await d.q.push([ev(chunk(1))]))).toBe('RATE_LIMITED');
  });

  it('failNextPush (before and after accept)', async () => {
    const { q } = mk();
    q.failNextPush();
    expect(code(await q.push([ev(start())]))).toBe('UPSTREAM');
    expect(q.pendingCount).toBe(0);
    q.failNextPush('RATE_LIMITED', { afterAccept: true });
    expect(code(await q.push([ev(start())]))).toBe('RATE_LIMITED');
    expect(q.pendingCount).toBe(1);
    q.failNextPush({ code: 'INTERNAL', message: 'x', retryable: false }, { times: 1 });
    expect(code(await q.push([ev(start())]))).toBe('INTERNAL');
  });
});

describe('delivery', () => {
  it('delivers FIFO, honours delays on the fake clock, gives consumers clones', async () => {
    const { q, clock } = mk();
    await q.push([
      ev(start(1), { delayInSeconds: 10 }),
      ev(start(2)),
      ev(start(3), { delayInSeconds: 5 }),
    ]);
    const seen: string[] = [];
    const rep = await q.drain(async (e) => {
      if (e.type === 'start') {
        seen.push(e.projectKey);
        e.projectKey = 'mutated';
      }
    });
    expect(seen).toEqual(['P2', 'P3', 'P1']);
    expect(q.pushed[0]?.body).toMatchObject({ projectKey: 'P1' });
    expect(rep).toMatchObject({ deliveries: 3, pending: 0, stoppedBy: 'empty' });
    expect(clock.now()).toBe(clock.start + 10_000);
    expect(q.isIdle()).toBe(true);
    expect(q.pushedBodies('start')).toHaveLength(3);
    expect(q.deliveriesOf('start')).toHaveLength(3);
  });

  it('retry outcomes redeliver with retryCount+1, retryData and the delay; 4 retries then dead letter', async () => {
    const { q, clock } = mk();
    await q.push([ev(chunk(1))]);
    const times: number[] = [];
    const data: unknown[] = [];
    await q.drain((_e, meta) => {
      times.push(clock.now() - clock.start);
      data.push(meta.retryData);
      const o: SyncOutcome = {
        status: 'retry',
        retryAfterSeconds: 30,
        reason: 'transient',
        retryData: { c: meta.retryCount },
      };
      return Promise.resolve(o);
    });
    expect(q.delivered.map((d) => d.retryCount)).toEqual([0, 1, 2, 3, 4]);
    expect(times).toEqual([0, 30_000, 60_000, 90_000, 120_000]);
    expect(data).toEqual([undefined, { c: 0 }, { c: 1 }, { c: 2 }, { c: 3 }]);
    expect(q.deadLetters).toMatchObject([
      { reason: 'max-retries', retryCount: 4, lastOutcome: 'retry' },
    ]);
  });

  it('succeeds on a later retry; clamps retryAfter and rejects oversized retryData', async () => {
    const { q, clock } = mk();
    await q.push([ev(chunk(1))]);
    await q.drain(async (_e, m) =>
      m.retryCount < 2
        ? { status: 'retry', retryAfterSeconds: 5000, reason: 'rate_limited' }
        : { status: 'ok' },
    );
    expect(q.delivered.map((d) => d.outcome)).toEqual(['retry', 'retry', 'ok']);
    expect(q.delivered[0]?.retryAfterSeconds).toBe(900);
    expect(clock.now() - clock.start).toBe(1_800_000);
    await q.push([ev(chunk(2))]);
    await q.drain(async () => ({
      status: 'retry',
      retryAfterSeconds: 1,
      reason: 'transient',
      retryData: { x: 'y'.repeat(5000) },
    }));
    expect(q.deadLetters.at(-1)?.reason).toBe('retry-data-too-large');
  });

  it('thrown errors back off exponentially then dead-letter', async () => {
    const { q, clock } = mk();
    await q.push([ev(chunk(1))]);
    const at: number[] = [];
    await q.drain(() => {
      at.push((clock.now() - clock.start) / 1000);
      return Promise.reject(new Error('boom'));
    });
    expect(at).toEqual([0, 10, 30, 70, 150]);
    expect(q.delivered.every((d) => d.outcome === 'error' && d.error === 'boom')).toBe(true);
    expect(q.deadLetters).toHaveLength(1);
  });

  it('fan-out from consumers is drained', async () => {
    const { q } = mk();
    await q.push([ev(start())]);
    await q.drain(async (e) => {
      if (e.type === 'start') await q.push([ev(chunk(1)), ev(chunk(2))]);
    });
    expect(q.delivered).toHaveLength(3);
  });
});

describe('chaos', () => {
  it('duplicate next/copies and probability (seeded)', async () => {
    const { q } = mk();
    q.duplicate({ next: 1, copies: 2 });
    await q.push([ev(chunk(1)), ev(chunk(2))]);
    await q.drain(async () => undefined);
    expect(q.delivered.filter((d) => d.body.type === 'chunk' && d.body.n === 1)).toHaveLength(3);
    expect(q.delivered.filter((d) => d.duplicate)).toHaveLength(2);
    expect(new Set(q.delivered.map((d) => d.eventId)).size).toBe(2);

    const run = async (seed: number): Promise<string[]> => {
      const x = mk({ seed });
      x.q.duplicate({ probability: 0.5 });
      await x.q.push(Array.from({ length: 20 }, (_, i) => ev(chunk(i))));
      await x.q.drain(async () => undefined);
      return x.q.delivered.map((d) => d.eventId);
    };
    expect(await run(4)).toEqual(await run(4));
    expect((await run(4)).length).toBeGreaterThan(20);
  });

  it('retry requests from duplicate deliveries are ignored', async () => {
    const { q } = mk();
    q.duplicate({ next: 1 });
    await q.push([ev(chunk(1))]);
    await q.drain(async (_e, m) =>
      m.duplicate
        ? { status: 'retry', retryAfterSeconds: 1, reason: 'transient' }
        : { status: 'ok' },
    );
    expect(q.delivered).toHaveLength(2);
    expect(q.deadLetters).toHaveLength(0);
  });

  it('ordering: lifo, seeded random, jitter', async () => {
    const order = async (cfg: (q: InMemoryQueue) => void): Promise<number[]> => {
      const { q } = mk();
      cfg(q);
      await q.push(Array.from({ length: 12 }, (_, i) => ev(chunk(i))));
      const seen: number[] = [];
      await q.drain(async (e) => {
        if (e.type === 'chunk') seen.push(e.n);
      });
      return seen;
    };
    const fifo = await order(() => undefined);
    expect(fifo).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(
      await order((q) => {
        q.setOrdering('lifo');
      }),
    ).toEqual([...fifo].reverse());
    const r1 = await order((q) => {
      q.reorder(9);
    });
    expect(r1).toEqual(
      await order((q) => {
        q.reorder(9);
      }),
    );
    expect(r1).not.toEqual(fifo);
    expect([...r1].sort((a, b) => a - b)).toEqual(fifo);
    const j = await order((q) => {
      q.delay(0, 5000);
    });
    expect(j).not.toEqual(fifo);
    const none = await order((q) => {
      q.delay(0);
    });
    expect(none).toEqual(fifo);
  });

  it('dropBeforeConsume: lost or redelivered, with predicate', async () => {
    const { q } = mk();
    q.dropBeforeConsume(1, { predicate: (e) => e.type === 'chunk' && e.n === 2 });
    q.dropBeforeConsume(1, { redeliver: true, redeliverAfterMs: 3000 });
    await q.push([ev(chunk(1)), ev(chunk(2)), ev(chunk(3))]);
    const seen: number[] = [];
    await q.drain(async (e) => {
      if (e.type === 'chunk') seen.push(e.n);
    });
    expect(q.lost).toHaveLength(1);
    expect(q.lost[0]?.body).toMatchObject({ n: 2 });
    expect(seen).toEqual([3, 1]);
  });

  it('crashAfterConsume runs the handler then redelivers as a duplicate', async () => {
    const { q } = mk();
    q.crashAfterConsume(1);
    await q.push([ev(chunk(1))]);
    let effects = 0;
    await q.drain(async () => {
      effects += 1;
    });
    expect(effects).toBe(2);
    expect(q.delivered.map((d) => [d.outcome, d.duplicate])).toEqual([
      ['ack-lost', false],
      ['ok', true],
    ]);
    q.clearChaos();
  });
});

describe('concurrency and drain controls', () => {
  it('per-key concurrency limit bounds in-flight consumers', async () => {
    const { q, clock } = mk();
    await q.push(
      Array.from({ length: 5 }, (_, i) =>
        ev(chunk(i), { concurrency: { key: 'sync:PK', limit: 2 } }),
      ),
    );
    let inflight = 0;
    let max = 0;
    await q.drain(
      async () => {
        inflight += 1;
        max = Math.max(max, inflight);
        await clock.sleep(100);
        inflight -= 1;
      },
      { parallelism: 8 },
    );
    expect(max).toBe(2);
    expect(clock.now() - clock.start).toBe(300);
  });

  it('parallelism without a key interleaves; limit/untilMs/guard', async () => {
    const { q, clock } = mk();
    await q.push(Array.from({ length: 4 }, (_, i) => ev(chunk(i))));
    let inflight = 0;
    let max = 0;
    await q.drain(
      async () => {
        inflight += 1;
        max = Math.max(max, inflight);
        await clock.sleep(10);
        inflight -= 1;
      },
      { parallelism: 3 },
    );
    expect(max).toBe(3);

    const x = mk();
    await x.q.push([ev(chunk(1)), ev(chunk(2), { delayInSeconds: 100 })]);
    const one = await x.q.drain(async () => undefined, { limit: 1 });
    expect(one).toMatchObject({
      deliveries: 1,
      stoppedBy: 'limit',
      pending: 1,
    });
    const until = await x.q.drain(async () => undefined, { untilMs: x.clock.now() + 10 });
    expect(until).toMatchObject({ deliveries: 0, stoppedBy: 'until', pending: 1 });
    expect(x.q.pendingEvents()[0]).toMatchObject({ retryCount: 0 });

    const s = mk();
    await s.q.push([ev(chunk(1))]);
    await expect(s.q.drain(async () => ({ status: 'ok' as const }), { guard: 0 })).rejects.toThrow(
      /retry storm/,
    );
    s.q.reset();
    expect(s.q.pushed).toEqual([]);
  });
});
