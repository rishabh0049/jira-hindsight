import { describe, expect, it, vi } from 'vitest';
import * as fc from 'fast-check';
import { checkProperty } from '@tests/support/prop';
import { QUEUE_MAX_BYTES_PER_PUSH, QUEUE_MAX_EVENTS_PER_PUSH } from '@/app/ports';
import type { QueueEvent } from '@/app/ports';
import {
  QUEUE_PAYLOAD_BUDGET_BYTES,
  SYNC_QUEUE_KEY,
  classifyQueueError,
  createForgeQueue,
  queueErrorToAppError,
  splitIntoBatches,
} from '@/adapters/forge/queue';
import {
  EventsError,
  InternalServerError,
  InvalidPayloadError,
  InvalidPushSettingsError,
  InvalidQueueNameError,
  InvocationLimitReachedError,
  NoEventsToPushError,
  PartialSuccessError,
  PayloadTooBigError,
  RateLimitError,
  TooManyEventsError,
  createFakeQueue,
} from './support/fakeQueue';

/** Test events are deliberately loose (extra fields, sizes): they bypass the SyncEvent union at the call site. */
type LooseEvent = Omit<QueueEvent, 'body'> & { body: Record<string, unknown> };

const chunkEvent = (n: number, idCount = 50): LooseEvent => ({
  body: {
    type: 'chunk',
    runId: 'r1',
    n,
    projectKey: 'PROJ',
    ids: Array.from({ length: idCount }, (_, i) => String(10_000 + i)),
  },
  concurrency: { key: 'sync:PROJ', limit: 3 },
});

const bytesOf = (events: unknown): number => Buffer.byteLength(JSON.stringify(events), 'utf8');

function setup() {
  const h = createFakeQueue();
  const warn = vi.fn();
  const real = createForgeQueue({
    Queue: h.Queue,
    logger: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
  });
  const queue = { push: (events: readonly LooseEvent[]) => real.push(events as never) };
  return { h, queue, warn };
}

describe('queue adapter: construction & trivial cases', () => {
  it('uses the manifest queue key and constructs lazily', async () => {
    const { h, queue } = setup();
    expect(h.constructedWith).toHaveLength(0);
    await queue.push([chunkEvent(0)]);
    expect(h.constructedWith).toEqual([{ key: SYNC_QUEUE_KEY }]);
    await queue.push([chunkEvent(1)]);
    expect(h.constructedWith).toHaveLength(1);
  });

  it('empty push is a no-op (the SDK would throw NoEventsToPushError)', async () => {
    const { h, queue } = setup();
    expect(await queue.push([])).toEqual({ success: true, data: undefined });
    expect(h.pushes).toHaveLength(0);
  });

  it('an invalid queue name surfaces as INTERNAL (programmer error), not a throw', async () => {
    const h = createFakeQueue();
    const queue = createForgeQueue({ Queue: h.Queue, key: 'bad key!' });
    expect(await queue.push([chunkEvent(0)] as never)).toMatchObject({
      success: false,
      error: { code: 'INTERNAL', retryable: false },
    });
  });

  it('passes body/delay/concurrency in the SDK shape (payload wrapped in `body`) and omits undefined options', async () => {
    const { h, queue } = setup();
    await queue.push([
      { body: { type: 'finalize', runId: 'r', projectKey: 'P' } },
      {
        body: { type: 'resume', runId: 'r', projectKey: 'P' },
        delayInSeconds: 900,
        concurrency: { key: 'k', limit: 1 },
      },
    ]);
    expect(h.pushes[0]).toEqual([
      { body: { type: 'finalize', runId: 'r', projectKey: 'P' } },
      {
        body: { type: 'resume', runId: 'r', projectKey: 'P' },
        delayInSeconds: 900,
        concurrency: { key: 'k', limit: 1 },
      },
    ]);
    expect(Object.keys(h.pushes[0]?.[0] ?? {})).toEqual(['body']);
  });
});

describe('queue adapter: delay and concurrency validation (EC-52)', () => {
  it.each([0, 1, 450, 900])('delayInSeconds %s is accepted', async (d) => {
    const { h, queue } = setup();
    expect((await queue.push([{ ...chunkEvent(0), delayInSeconds: d }])).success).toBe(true);
    expect(h.pushes[0]?.[0]?.delayInSeconds).toBe(d);
  });

  it.each([-1, 901, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'delayInSeconds %s is VALIDATION, nothing pushed',
    async (d) => {
      const { h, queue } = setup();
      const r = await queue.push([chunkEvent(0), { ...chunkEvent(1), delayInSeconds: d }]);
      expect(r).toMatchObject({ success: false, error: { code: 'VALIDATION', retryable: false } });
      expect(h.pushes).toHaveLength(0);
    },
  );

  it.each([
    { key: '', limit: 3 },
    { key: '  ', limit: 3 },
    { key: 'k', limit: 0 },
    { key: 'k', limit: 1.5 },
    { key: 'k', limit: -2 },
  ])('invalid concurrency %j is VALIDATION', async (concurrency) => {
    const { h, queue } = setup();
    expect(await queue.push([{ ...chunkEvent(0), concurrency }])).toMatchObject({
      success: false,
      error: { code: 'VALIDATION' },
    });
    expect(h.pushes).toHaveLength(0);
  });

  it('rejects a non-object body and a non-serialisable body', async () => {
    const { queue } = setup();
    expect(await queue.push([{ body: [] as never }])).toMatchObject({
      success: false,
      error: { code: 'VALIDATION' },
    });
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    expect(await queue.push([{ body: cyc }])).toMatchObject({
      success: false,
      error: { code: 'VALIDATION' },
    });
    expect(await queue.push([{ body: { n: 1n } }])).toMatchObject({
      success: false,
      error: { code: 'VALIDATION' },
    });
  });
});

describe('queue adapter: batch splitting by count and bytes (EC-50)', () => {
  it('splits 120 small events into 50/50/20 preserving order', async () => {
    const { h, queue } = setup();
    const events = Array.from({ length: 120 }, (_, i) => chunkEvent(i, 3));
    expect((await queue.push(events)).success).toBe(true);
    expect(h.pushes.map((p) => p.length)).toEqual([50, 50, 20]);
    expect(h.pushes.flat().map((e) => e.body.n)).toEqual(
      events.map((e) => (e.body as { n: number }).n),
    );
  });

  it('exactly 50 events is a single push', async () => {
    const { h, queue } = setup();
    await queue.push(Array.from({ length: 50 }, (_, i) => chunkEvent(i, 1)));
    expect(h.pushes).toHaveLength(1);
  });

  it('splits by bytes: every push stays within the 200 KB limit as the SDK measures it', async () => {
    const { h, queue } = setup();
    const big = (n: number): LooseEvent => ({
      body: { type: 'chunk', n, blob: 'x'.repeat(30_000) },
    });
    const events = Array.from({ length: 20 }, (_, i) => big(i)); // 600 KB total
    expect((await queue.push(events)).success).toBe(true);
    expect(h.pushes.length).toBeGreaterThan(3);
    for (const p of h.pushes) {
      expect(bytesOf(p)).toBeLessThanOrEqual(QUEUE_MAX_BYTES_PER_PUSH);
      expect(bytesOf(p)).toBeLessThanOrEqual(QUEUE_PAYLOAD_BUDGET_BYTES);
      expect(p.length).toBeLessThanOrEqual(QUEUE_MAX_EVENTS_PER_PUSH);
    }
    expect(h.pushes.flat()).toHaveLength(20);
  });

  it('one event larger than the budget is VALIDATION and NOTHING is pushed (no partial pushes)', async () => {
    const { h, queue } = setup();
    const r = await queue.push([
      chunkEvent(0),
      { body: { blob: 'x'.repeat(QUEUE_MAX_BYTES_PER_PUSH) } },
    ]);
    expect(r).toMatchObject({ success: false, error: { code: 'VALIDATION', retryable: false } });
    expect(h.pushes).toHaveLength(0);
  });

  it('multi-byte payloads are measured in UTF-8 bytes', async () => {
    const { h, queue } = setup();
    const events = Array.from({ length: 4 }, (_, i): LooseEvent => ({
      body: { n: i, s: '€'.repeat(20_000) },
    })); // 60 KB each
    await queue.push(events);
    expect(h.pushes.length).toBe(2);
    for (const p of h.pushes) expect(bytesOf(p)).toBeLessThanOrEqual(QUEUE_MAX_BYTES_PER_PUSH);
  });

  it('property: byte estimate is exact and batches never exceed limits, order preserved', async () => {
    await checkProperty(
      fc.property(
        fc.array(
          fc.record({
            n: fc.nat(),
            s: fc.string({ maxLength: 3000, unit: 'binary' }),
            d: fc.option(fc.integer({ min: 0, max: 900 }), { nil: undefined }),
          }),
          { maxLength: 150 },
        ),
        (items) => {
          const sized = items.map((it) => {
            const event = {
              body: { n: it.n, s: it.s },
              ...(it.d !== undefined ? { delayInSeconds: it.d } : {}),
            };
            return { event, bytes: bytesOf(event) };
          });
          const batches = splitIntoBatches(sized);
          expect(batches.flat().map((b) => b.event)).toEqual(sized.map((s) => s.event));
          for (const b of batches) {
            expect(b.length).toBeGreaterThan(0);
            expect(b.length).toBeLessThanOrEqual(QUEUE_MAX_EVENTS_PER_PUSH);
            expect(bytesOf(b.map((x) => x.event))).toBeLessThanOrEqual(QUEUE_PAYLOAD_BUDGET_BYTES);
          }
        },
      ),
    );
  });
});

describe('queue adapter: SDK error classification', () => {
  const table: readonly (readonly [
    string,
    Error,
    ReturnType<typeof classifyQueueError>,
    string,
    boolean,
  ])[] = [
    [
      'RateLimitError',
      new RateLimitError('Too many requests.'),
      'RATE_LIMIT',
      'RATE_LIMITED',
      true,
    ],
    ['InternalServerError', new InternalServerError('500', 500), 'SERVER', 'UPSTREAM', true],
    [
      'InvocationLimitReachedError',
      new InvocationLimitReachedError('cyclic'),
      'CYCLIC',
      'UPSTREAM',
      false,
    ],
    [
      'InvalidPushSettingsError',
      new InvalidPushSettingsError('delay'),
      'INVALID',
      'VALIDATION',
      false,
    ],
    ['InvalidPayloadError', new InvalidPayloadError('body'), 'INVALID', 'VALIDATION', false],
    ['NoEventsToPushError', new NoEventsToPushError('none'), 'INVALID', 'VALIDATION', false],
    ['InvalidQueueNameError', new InvalidQueueNameError('name'), 'BAD_QUEUE', 'INTERNAL', false],
    ['PayloadTooBigError', new PayloadTooBigError('big'), 'TOO_BIG', 'VALIDATION', false],
    ['TooManyEventsError', new TooManyEventsError('many'), 'TOO_MANY', 'VALIDATION', false],
    [
      'PartialSuccessError',
      new PartialSuccessError('part', { jobId: 'j' }, []),
      'PARTIAL',
      'UPSTREAM',
      true,
    ],
    ['base EventsError', new EventsError('?'), 'UNKNOWN', 'UPSTREAM', true],
    ['network TypeError', new TypeError('fetch failed'), 'UNKNOWN', 'UPSTREAM', true],
  ];
  it.each(table)('%s', (_n, err, kind, code, retryable) => {
    expect(classifyQueueError(err)).toBe(kind);
    expect(queueErrorToAppError(err, 5)).toMatchObject({ code, retryable });
  });

  it('classifies a SUBCLASS by walking the constructor chain (SDK errors do not set `name`)', () => {
    class MyRate extends RateLimitError {}
    expect(new MyRate('x').name).toBe('Error');
    expect(classifyQueueError(new MyRate('x'))).toBe('RATE_LIMIT');
    expect(classifyQueueError('string')).toBe('UNKNOWN');
    expect(classifyQueueError(null)).toBe('UNKNOWN');
  });

  it('PartialSuccessError reports ONLY the count of failed events — never their payloads', async () => {
    const { h, queue, warn } = setup();
    const secretEvent = { body: { type: 'chunk', ids: ['999111'], note: 'TICKET-SECRET' } };
    h.failWhen = () =>
      new PartialSuccessError('Failed to process 2 event(s).', { jobId: 'j' }, [
        { errorMessage: 'bad TICKET-SECRET', event: secretEvent },
        { errorMessage: 'bad', event: secretEvent },
      ]);
    const r = await queue.push([chunkEvent(0), chunkEvent(1), chunkEvent(2)]);
    expect(r).toMatchObject({
      success: false,
      error: { code: 'UPSTREAM', retryable: true, details: { failedCount: 2, batchSize: 3 } },
    });
    expect(JSON.stringify(r)).not.toContain('TICKET-SECRET');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('TICKET-SECRET');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('999111');
  });

  it('PartialSuccessError without a failed-event list still reports failedCount 0', () => {
    expect(
      queueErrorToAppError(new PartialSuccessError('x', { jobId: 'j' }, []), 4).details,
    ).toMatchObject({ failedCount: 0, batchSize: 4 });
  });

  it('a failure mid-way stops further pushes and reports progress; the whole call is safe to retry (idempotent consumers)', async () => {
    const { h, queue } = setup();
    h.failWhen = (i) => (i === 1 ? new RateLimitError('slow down') : undefined);
    const r = await queue.push(Array.from({ length: 120 }, (_, i) => chunkEvent(i, 2)));
    expect(r).toMatchObject({
      success: false,
      error: {
        code: 'RATE_LIMITED',
        retryable: true,
        details: { pushedBatches: 1, totalBatches: 3 },
      },
    });
    expect(h.pushes).toHaveLength(2);
  });

  it('InternalServerError keeps the numeric error code only', () => {
    expect(
      queueErrorToAppError(new InternalServerError('500 oops', 503, 'details'), 1).details,
    ).toMatchObject({ errorCode: 503 });
    expect(queueErrorToAppError(new InternalServerError('500 oops'), 1).details).not.toHaveProperty(
      'errorCode',
    );
  });
});

describe('queue adapter: platform disagrees about size -> bisect', () => {
  it('PayloadTooBigError on a multi-event push is split in halves until accepted', async () => {
    const { h, queue, warn } = setup();
    h.failWhen = (_i, events) =>
      events.length > 6 ? new PayloadTooBigError('The maximum payload size is 200KB.') : undefined;
    const r = await queue.push(Array.from({ length: 24 }, (_, i) => chunkEvent(i, 2)));
    expect(r.success).toBe(true);
    const accepted = h.pushes.filter((p) => p.length <= 6).flat();
    expect(accepted.map((e) => e.body.n)).toEqual(Array.from({ length: 24 }, (_, i) => i));
    expect(warn).toHaveBeenCalled();
  });

  it('TooManyEventsError bisects too', async () => {
    const { h, queue } = setup();
    h.failWhen = (_i, events) =>
      events.length > 10 ? new TooManyEventsError('more than 10') : undefined;
    expect((await queue.push(Array.from({ length: 40 }, (_, i) => chunkEvent(i, 1)))).success).toBe(
      true,
    );
  });

  it('a single event the platform still rejects as too big is a non-retryable failure (no infinite bisect)', async () => {
    const { h, queue } = setup();
    h.failWhen = () => new PayloadTooBigError('too big');
    const r = await queue.push([chunkEvent(0), chunkEvent(1)]);
    expect(r).toMatchObject({ success: false, error: { code: 'VALIDATION', retryable: false } });
    expect(h.pushes.length).toBeLessThanOrEqual(3);
  });

  it('if the second half fails after the first succeeded, the failure is returned', async () => {
    const { h, queue } = setup();
    h.failWhen = (_i, events) => {
      if (events.length > 2) return new TooManyEventsError('x');
      return events.some((e) => e.body.n === 3) ? new RateLimitError('slow') : undefined;
    };
    const r = await queue.push(Array.from({ length: 4 }, (_, i) => chunkEvent(i, 1)));
    expect(r).toMatchObject({ success: false, error: { code: 'RATE_LIMITED' } });
  });
});
