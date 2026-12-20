/**
 * `LoggerPort` that records everything, plus privacy/shape assertions for the log contract
 * (`logger.error('[module.function] Description', { primitives only })`).
 */
import type { LogContext, LoggerPort } from '@/app/ports';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  readonly seq: number;
  readonly level: LogLevel;
  readonly message: string;
  /** Deep copy of the context passed by the caller (`{}` when none). */
  readonly context: LogContext;
}

/**
 * @example
 * const logger = new CapturingLogger();
 * logger.error('[sync.chunk] write failed', { runId: 'r1', n: 3 });
 * logger.has('error', 'write failed'); // true
 * assertNoPii(logger.entries, ['alice@example.com']);
 */
export class CapturingLogger implements LoggerPort {
  readonly entries: LogEntry[] = [];

  debug(message: string, context?: LogContext): void {
    this.record('debug', message, context);
  }
  info(message: string, context?: LogContext): void {
    this.record('info', message, context);
  }
  warn(message: string, context?: LogContext): void {
    this.record('warn', message, context);
  }
  error(message: string, context?: LogContext): void {
    this.record('error', message, context);
  }

  /** Entries at exactly `level`. */
  byLevel(level: LogLevel): LogEntry[] {
    return this.entries.filter((e) => e.level === level);
  }

  /** Entries whose message contains `substring`, optionally restricted to a level. */
  find(substring: string, level?: LogLevel): LogEntry[] {
    return this.entries.filter(
      (e) => e.message.includes(substring) && (level === undefined || e.level === level),
    );
  }

  /** `true` when at least one entry matches. */
  has(level: LogLevel, substring: string): boolean {
    return this.find(substring, level).length > 0;
  }

  messages(): string[] {
    return this.entries.map((e) => e.message);
  }

  clear(): void {
    this.entries.length = 0;
  }

  private record(level: LogLevel, message: string, context: LogContext | undefined): void {
    const copy: Record<string, LogContext[string]> = {};
    for (const [k, v] of Object.entries(context ?? {})) {
      copy[k] = Array.isArray(v) ? [...(v as readonly (string | number)[])] : v;
    }
    this.entries.push({ seq: this.entries.length, level, message, context: copy });
  }
}

function serialise(entry: LogEntry): string {
  return `${entry.message}\n${JSON.stringify(entry.context)}`;
}

/** Entries whose message or context mention any forbidden string (case-sensitive). */
export function findPii(entries: readonly LogEntry[], forbidden: readonly string[]): LogEntry[] {
  const needles = forbidden.filter((f) => f.length > 0);
  return entries.filter((e) => {
    const text = serialise(e);
    return needles.some((n) => text.includes(n));
  });
}

/**
 * Throws when any entry leaks a forbidden string (accountIds, names, emails, ticket text…).
 * Empty needles are rejected: they would match everything and make the assertion vacuous.
 */
export function assertNoPii(
  entries: readonly LogEntry[],
  forbiddenStrings: readonly string[],
): void {
  if (forbiddenStrings.length === 0 || forbiddenStrings.some((s) => s.length === 0)) {
    throw new Error('assertNoPii: forbiddenStrings must be non-empty strings');
  }
  const leaks = findPii(entries, forbiddenStrings);
  if (leaks.length > 0) {
    const first = leaks[0];
    throw new Error(
      `assertNoPii: ${String(leaks.length)} log entr${leaks.length === 1 ? 'y' : 'ies'} leaked forbidden data` +
        (first ? ` (first: [${first.level}] ${first.message.slice(0, 80)})` : ''),
    );
  }
}

const MESSAGE_PREFIX = /^\[[A-Za-z0-9_.-]+\] \S/;
const MAX_CONTEXT_STRING = 200;

/** Violations of the structured-logging contract (prefix `[module.fn]`, primitive context only). */
export function logShapeViolations(entries: readonly LogEntry[]): string[] {
  const out: string[] = [];
  for (const e of entries) {
    if (!MESSAGE_PREFIX.test(e.message))
      out.push(`#${String(e.seq)} message lacks "[module.fn] " prefix`);
    for (const [k, v] of Object.entries(e.context)) {
      const t = typeof v;
      const primitive =
        v === null || v === undefined || t === 'string' || t === 'number' || t === 'boolean';
      const shortArray =
        Array.isArray(v) &&
        (v as readonly unknown[]).every((x) => typeof x === 'string' || typeof x === 'number');
      if (!primitive && !shortArray) out.push(`#${String(e.seq)} context.${k} is not a primitive`);
      if (typeof v === 'string' && v.length > MAX_CONTEXT_STRING)
        out.push(`#${String(e.seq)} context.${k} is a long string`);
    }
  }
  return out;
}

/** Throws when {@link logShapeViolations} finds anything. */
export function assertLogShape(entries: readonly LogEntry[]): void {
  const v = logShapeViolations(entries);
  if (v.length > 0) throw new Error(`assertLogShape: ${v.join('; ')}`);
}
