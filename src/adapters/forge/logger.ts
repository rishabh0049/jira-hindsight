/**
 * Structured JSON-lines logger over `console.*` (Forge collects stdout/stderr per invocation).
 *
 * THE ONLY FILE ALLOWED TO USE `console` (see eslint.config.mjs). Privacy rules enforced here, not by convention:
 *  - context values must be primitives (or short arrays of string|number); everything else is DROPPED and counted
 *    in `_dropped`, so an accidental `{ issue }` / `{ fields }` / `Error` never reaches the logs;
 *  - strings are truncated so a stray free-text value cannot flood the 200 KB/invocation log budget;
 *  - reserved keys (`level`, `msg`) cannot be spoofed by context.
 * Level comes from the `LOG_LEVEL` variable (`debug|info|warn|error|silent`, default `info`).
 */
import type { LogContext, LoggerPort } from '../../app/ports';

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export type LogThreshold = LogLevel | 'silent';

const RANK: Readonly<Record<LogThreshold, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

export const MAX_LOG_STRING_CHARS = 256;
export const MAX_LOG_MESSAGE_CHARS = 300;
export const MAX_LOG_ARRAY_ITEMS = 20;

export interface LogSink {
  debug(line: string): void;
  info(line: string): void;
  warn(line: string): void;
  error(line: string): void;
}

export interface JsonLoggerOptions {
  level?: LogThreshold;
  /** Defaults to the global `console`. */
  sink?: LogSink;
  /** Constant fields added to every line (primitives only), e.g. `{ app: 'hindsight' }`. */
  base?: LogContext;
}

export function parseLogLevel(raw: string | undefined): LogThreshold {
  const v = raw?.trim().toLowerCase();
  return v !== undefined && v in RANK ? (v as LogThreshold) : 'info';
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

const DROP: unique symbol = Symbol('drop');
type Sanitised = string | number | boolean | null | (string | number)[];

function sanitiseValue(value: unknown): Sanitised | typeof DROP {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
      return truncate(value, MAX_LOG_STRING_CHARS);
    case 'number':
      return Number.isFinite(value) ? value : String(value);
    case 'boolean':
      return value;
    case 'object': {
      if (!Array.isArray(value)) return DROP;
      const out: (string | number)[] = [];
      for (const item of value.slice(0, MAX_LOG_ARRAY_ITEMS) as unknown[]) {
        if (typeof item === 'string') out.push(truncate(item, MAX_LOG_STRING_CHARS));
        else if (typeof item === 'number' && Number.isFinite(item)) out.push(item);
        else return DROP;
      }
      return out;
    }
    case 'undefined':
    case 'function':
    case 'symbol':
    case 'bigint':
      return DROP;
  }
  return DROP;
}

/** Pure formatter, exported for tests. */
export function formatLogLine(
  level: LogLevel,
  message: string,
  context: LogContext | undefined,
  base: LogContext | undefined,
): string {
  const fields: Record<string, Sanitised> = {};
  let dropped = 0;
  for (const source of [base, context]) {
    if (source === undefined) continue;
    for (const [key, raw] of Object.entries(source)) {
      if (key === 'level' || key === 'msg' || key === '_dropped') {
        dropped += 1;
        continue;
      }
      if (raw === undefined) continue; // optional context values are simply absent
      const v = sanitiseValue(raw);
      if (v === DROP) dropped += 1;
      else fields[key] = v;
    }
  }
  const line: Record<string, unknown> = {
    level,
    msg: truncate(message, MAX_LOG_MESSAGE_CHARS),
    ...fields,
  };
  if (dropped > 0) line._dropped = dropped;
  return JSON.stringify(line);
}

export function createJsonLogger(options: JsonLoggerOptions = {}): LoggerPort {
  const threshold = RANK[options.level ?? 'info'];
  const sink: LogSink = options.sink ?? console;
  const emit = (level: LogLevel, message: string, context?: LogContext): void => {
    if (RANK[level] < threshold) return;
    sink[level](formatLogLine(level, message, context, options.base));
  };
  return {
    debug: (m, c) => {
      emit('debug', m, c);
    },
    info: (m, c) => {
      emit('info', m, c);
    },
    warn: (m, c) => {
      emit('warn', m, c);
    },
    error: (m, c) => {
      emit('error', m, c);
    },
  };
}

/** Logger configured from the environment (`LOG_LEVEL`). */
export function createEnvLogger(env: Readonly<Record<string, string | undefined>>): LoggerPort {
  return createJsonLogger({ level: parseLogLevel(env.LOG_LEVEL) });
}
