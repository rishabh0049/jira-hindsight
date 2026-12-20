import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_SLEEP_MS, createSystemClock } from '@/adapters/forge/clock';
import {
  MAX_LOG_ARRAY_ITEMS,
  MAX_LOG_MESSAGE_CHARS,
  MAX_LOG_STRING_CHARS,
  createEnvLogger,
  createJsonLogger,
  formatLogLine,
  parseLogLevel,
} from '@/adapters/forge/logger';
import type { LogSink } from '@/adapters/forge/logger';

describe('system clock', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('now() reads the wall clock', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    expect(createSystemClock().now()).toBe(1_700_000_000_000);
  });

  it('sleep resolves after the requested delay (and not before)', async () => {
    vi.useFakeTimers();
    const clock = createSystemClock();
    let done = false;
    const p = clock.sleep(1500).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(1499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toBe(true);
  });

  it.each([0, -5, Number.NaN, Number.NEGATIVE_INFINITY])(
    'sleep(%s) resolves immediately',
    async (ms) => {
      await expect(createSystemClock().sleep(ms)).resolves.toBeUndefined();
    },
  );

  it('sleep caps absurd delays at the Forge invocation ceiling', async () => {
    vi.useFakeTimers();
    let done = false;
    const p = createSystemClock()
      .sleep(Number.MAX_SAFE_INTEGER)
      .then(() => {
        done = true;
      });
    await vi.advanceTimersByTimeAsync(MAX_SLEEP_MS);
    await p;
    expect(done).toBe(true);
  });
});

function sink(): { s: LogSink; lines: Record<'debug' | 'info' | 'warn' | 'error', string[]> } {
  const lines = {
    debug: [] as string[],
    info: [] as string[],
    warn: [] as string[],
    error: [] as string[],
  };
  return {
    lines,
    s: {
      debug: (l) => lines.debug.push(l),
      info: (l) => lines.info.push(l),
      warn: (l) => lines.warn.push(l),
      error: (l) => lines.error.push(l),
    },
  };
}

describe('json logger', () => {
  it('writes one JSON object per line on the matching console method', () => {
    const { s, lines } = sink();
    const log = createJsonLogger({ level: 'debug', sink: s });
    log.debug('[m.f] d', { n: 1 });
    log.info('[m.f] i', { ok: true, s: 'x', z: null });
    log.warn('[m.f] w');
    log.error('[m.f] e', { ids: [1, 'b'] });
    expect(JSON.parse(lines.debug[0] ?? '')).toEqual({ level: 'debug', msg: '[m.f] d', n: 1 });
    expect(JSON.parse(lines.info[0] ?? '')).toEqual({
      level: 'info',
      msg: '[m.f] i',
      ok: true,
      s: 'x',
      z: null,
    });
    expect(JSON.parse(lines.warn[0] ?? '')).toEqual({ level: 'warn', msg: '[m.f] w' });
    expect(JSON.parse(lines.error[0] ?? '')).toEqual({
      level: 'error',
      msg: '[m.f] e',
      ids: [1, 'b'],
    });
  });

  it('respects the level threshold (info default) and silent', () => {
    const { s, lines } = sink();
    const log = createJsonLogger({ sink: s });
    log.debug('no');
    log.info('yes');
    expect(lines.debug).toHaveLength(0);
    expect(lines.info).toHaveLength(1);
    const quiet = sink();
    const silent = createJsonLogger({ level: 'silent', sink: quiet.s });
    silent.error('no');
    expect(quiet.lines.error).toHaveLength(0);
  });

  it('SEC-07: drops non-primitive context (objects, errors, functions, symbols, bigint) and counts them', () => {
    const line = formatLogLine(
      'info',
      'm',
      {
        keep: 1,
        issue: { fields: { summary: 'secret ticket text' } } as never,
        err: new Error('boom with PII') as never,
        fn: (() => 1) as never,
        sym: Symbol('x') as never,
        big: 10n as never,
        nested: [[1]] as never,
        mixed: [1, { a: 1 }] as never,
        omitted: undefined,
      },
      undefined,
    );
    const parsed = JSON.parse(line) as Record<string, unknown>;
    expect(parsed).toEqual({ level: 'info', msg: 'm', keep: 1, _dropped: 7 });
    expect(line).not.toContain('secret ticket text');
    expect(line).not.toContain('boom with PII');
  });

  it('context cannot spoof reserved keys', () => {
    const line = formatLogLine(
      'warn',
      'real',
      { level: 'error', msg: 'fake', _dropped: 99, a: 1 },
      undefined,
    );
    expect(JSON.parse(line)).toEqual({ level: 'warn', msg: 'real', a: 1, _dropped: 3 });
  });

  it('truncates long strings, messages and arrays to protect the 200 KB log budget', () => {
    const long = 'x'.repeat(5000);
    const parsed = JSON.parse(
      formatLogLine(
        'info',
        long,
        { s: long, arr: Array.from({ length: 100 }, (_, i) => i) },
        undefined,
      ),
    ) as { msg: string; s: string; arr: number[] };
    expect(parsed.msg.length).toBe(MAX_LOG_MESSAGE_CHARS + 1);
    expect(parsed.s.length).toBe(MAX_LOG_STRING_CHARS + 1);
    expect(parsed.arr).toHaveLength(MAX_LOG_ARRAY_ITEMS);
  });

  it('serialises non-finite numbers as strings so JSON stays valid', () => {
    const parsed = JSON.parse(
      formatLogLine('info', 'm', { a: Number.NaN, b: Number.POSITIVE_INFINITY }, undefined),
    ) as Record<string, unknown>;
    expect(parsed).toMatchObject({ a: 'NaN', b: 'Infinity' });
  });

  it('merges constant base fields (context wins on conflict)', () => {
    const { s, lines } = sink();
    const log = createJsonLogger({ sink: s, base: { app: 'hindsight', v: 1 } });
    log.info('m', { v: 2 });
    expect(JSON.parse(lines.info[0] ?? '')).toEqual({
      level: 'info',
      msg: 'm',
      app: 'hindsight',
      v: 2,
    });
  });

  it('defaults to the global console', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    createJsonLogger().info('hello', { a: 1 });
    expect(spy).toHaveBeenCalledWith('{"level":"info","msg":"hello","a":1}');
  });

  it.each([
    ['debug', 'debug'],
    [' WARN ', 'warn'],
    ['Error', 'error'],
    ['silent', 'silent'],
    ['nonsense', 'info'],
    ['', 'info'],
    [undefined, 'info'],
    ['toString', 'info'],
  ] as const)('parseLogLevel(%j) -> %s', (raw, expected) => {
    expect(parseLogLevel(raw)).toBe(expected);
  });

  it('createEnvLogger reads LOG_LEVEL', () => {
    const spy = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    createEnvLogger({ LOG_LEVEL: 'debug' }).debug('x');
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockClear();
    createEnvLogger({}).debug('x');
    expect(spy).not.toHaveBeenCalled();
  });
});
