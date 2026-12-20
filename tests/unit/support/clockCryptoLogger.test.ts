import { describe, expect, it } from 'vitest';
import {
  CapturingLogger,
  DEFAULT_NOW,
  FakeClock,
  FakeCrypto,
  Rng,
  assertLogShape,
  assertNoPii,
  findPii,
  logShapeViolations,
  mulberry32,
  realCompressor,
} from '@tests/support/fakes';

describe('FakeClock', () => {
  it('starts at DEFAULT_NOW and advance resolves sleeps in deadline/creation order', async () => {
    const clock = new FakeClock();
    expect(clock.now()).toBe(DEFAULT_NOW);
    expect(clock.iso()).toBe('2026-06-15T12:00:00.000Z');
    const order: string[] = [];
    const a = clock.sleep(100).then(() => order.push('a100'));
    const b = clock.sleep(50).then(() => order.push('b50'));
    const c = clock.sleep(100).then(() => order.push('c100'));
    expect(clock.pendingTimers).toBe(3);
    expect(clock.nextDeadline()).toBe(DEFAULT_NOW + 50);
    await clock.advance(100);
    await Promise.all([a, b, c]);
    expect(order).toEqual(['b50', 'a100', 'c100']);
    expect(clock.now()).toBe(DEFAULT_NOW + 100);
  });

  it('honours cascaded sleeps inside one advance', async () => {
    const clock = new FakeClock();
    let done = false;
    void (async () => {
      await clock.sleep(100);
      await clock.sleep(100);
      done = true;
    })();
    await clock.advance(250);
    expect(done).toBe(true);
    expect(clock.sleeps).toEqual([100, 100]);
    expect(clock.totalSlept).toBe(200);
    clock.resetSleeps();
    expect(clock.sleepLog).toEqual([]);
  });

  it('records but immediately resolves non-positive sleeps', async () => {
    const clock = new FakeClock();
    await clock.sleep(0);
    await clock.sleep(-5);
    await clock.sleep(Number.NaN);
    expect(clock.pendingTimers).toBe(0);
    expect(clock.sleeps).toHaveLength(3);
    expect(clock.totalSlept).toBe(0);
  });

  it('set() fires due timers forward and just sets backward', async () => {
    const clock = new FakeClock({ start: 1000 });
    const p = clock.sleep(10);
    clock.set(2000);
    await p;
    expect(clock.now()).toBe(2000);
    clock.set(500);
    expect(clock.now()).toBe(500);
  });

  it('runNext / runAll / runaway guard', async () => {
    const clock = new FakeClock();
    expect(await clock.runNext()).toBe(false);
    void clock.sleep(5);
    void clock.sleep(9);
    expect(await clock.runAll()).toBe(2);
    expect(clock.now()).toBe(DEFAULT_NOW + 9);
    const loop = async (): Promise<void> => {
      for (;;) await clock.sleep(1);
    };
    void loop();
    await expect(clock.runAll(5)).rejects.toThrow(/runaway/);
  });

  it('auto-advance models concurrent sleeps on one virtual timeline', async () => {
    const clock = new FakeClock({ autoAdvance: true });
    const finished: number[] = [];
    await Promise.all([
      clock.sleep(100).then(() => finished.push(100)),
      clock.sleep(50).then(() => finished.push(50)),
    ]);
    expect(finished).toEqual([50, 100]);
    expect(clock.now()).toBe(DEFAULT_NOW + 100);
  });

  it('setAutoAdvance(true) wakes pending sleeps', async () => {
    const clock = new FakeClock();
    const p = clock.sleep(1000);
    expect(clock.autoAdvance).toBe(false);
    clock.setAutoAdvance(true);
    await p;
    expect(clock.now()).toBe(DEFAULT_NOW + 1000);
    clock.setAutoAdvance(false);
    await clock.flush();
  });
});

describe('FakeCrypto / compressor', () => {
  it('randomHex is deterministic, unique per call and namespaced by seed', () => {
    const a = new FakeCrypto();
    const b = new FakeCrypto();
    const first = a.randomHex(8);
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    expect(b.randomHex(8)).toBe(first);
    expect(a.randomHex(8)).not.toBe(first);
    expect(a.calls).toBe(2);
    expect(new FakeCrypto({ seed: 'x' }).randomHex(8)).not.toBe(first);
    expect(a.randomHex(40)).toHaveLength(80);
    expect(a.randomHex(0)).toBe('');
  });

  it('readable mode returns the counter', () => {
    const c = new FakeCrypto({ readable: true });
    expect(c.randomHex(4)).toBe('00000001');
    expect(c.randomHex(4)).toBe('00000002');
  });

  it('real sha256/hmac vectors and constant-time compare', () => {
    const c = new FakeCrypto();
    expect(c.sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(c.hmacHex('Jefe', 'what do ya want for nothing?')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
    expect(c.timingSafeEqual('abc', 'abc')).toBe(true);
    expect(c.timingSafeEqual('abc', 'abd')).toBe(false);
    expect(c.timingSafeEqual('abc', 'abcd')).toBe(false);
  });

  it('gzip round-trips and is byte-deterministic', () => {
    const data = new TextEncoder().encode('hello hello hello hello');
    const z = realCompressor.gzip(data);
    expect(realCompressor.gzip(data)).toEqual(z);
    expect(realCompressor.gunzip(z)).toEqual(data);
  });
});

describe('CapturingLogger', () => {
  it('captures, filters, copies context and clears', () => {
    const log = new CapturingLogger();
    const ctx = { ids: [1, 2], n: 3 };
    log.debug('[a.b] d');
    log.info('[a.b] i');
    log.warn('[a.b] w');
    log.error('[sync.chunk] write failed', ctx);
    ctx.ids.push(3);
    expect(log.entries[3]?.context).toEqual({ ids: [1, 2], n: 3 });
    expect(log.byLevel('error')).toHaveLength(1);
    expect(log.has('error', 'write failed')).toBe(true);
    expect(log.has('warn', 'write failed')).toBe(false);
    expect(log.find('[a.b]')).toHaveLength(3);
    expect(log.messages()).toHaveLength(4);
    log.clear();
    expect(log.entries).toHaveLength(0);
  });

  it('assertNoPii detects leaks in message and context, rejects vacuous needles', () => {
    const log = new CapturingLogger();
    log.info('[x.y] hello', { who: 'alice@example.com' });
    expect(findPii(log.entries, ['alice@example.com'])).toHaveLength(1);
    expect(() => {
      assertNoPii(log.entries, ['alice@example.com']);
    }).toThrow(/leaked/);
    expect(() => {
      assertNoPii(log.entries, ['bob']);
    }).not.toThrow();
    expect(() => {
      assertNoPii(log.entries, ['']);
    }).toThrow(/non-empty/);
    expect(() => {
      assertNoPii(log.entries, []);
    }).toThrow();
  });

  it('shape checks flag missing prefix and non-primitive/long context', () => {
    const log = new CapturingLogger();
    log.info('[ok.fn] fine', { a: 1, b: 'x', c: [1, 'a'] });
    expect(logShapeViolations(log.entries)).toEqual([]);
    assertLogShape(log.entries);
    log.info('no prefix', { s: 'x'.repeat(300) });
    (log.entries[1] as { context: Record<string, unknown> }).context.o = { nested: true };
    expect(logShapeViolations(log.entries).length).toBe(3);
    expect(() => {
      assertLogShape(log.entries);
    }).toThrow();
  });
});

describe('Rng', () => {
  it('is deterministic and covers helpers', () => {
    const a = new Rng(5);
    const b = new Rng(5);
    expect([a.next(), a.int(1, 6)]).toEqual([b.next(), b.int(1, 6)]);
    expect(mulberry32(1)()).toBe(mulberry32(1)());
    expect(a.int(5, 2)).toBe(5);
    expect([true, false]).toContain(a.chance(0.5));
    expect(a.pick([7])).toBe(7);
    expect(() => a.pick([])).toThrow();
    expect(
      a.weighted([
        ['x', 1],
        ['y', 0],
      ]),
    ).toBe('x');
    expect(() => a.weighted([])).toThrow();
    expect(a.shuffle([1, 2, 3, 4]).sort()).toEqual([1, 2, 3, 4]);
    expect(Number.isFinite(a.normal(0, 1))).toBe(true);
  });
});
