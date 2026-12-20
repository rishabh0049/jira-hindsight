/**
 * Structured logging. Format: `logger.error('[module.function] Description', { context })`.
 * Context values are primitives (or short primitive arrays) ONLY — never issue fields, comments, names or accountIds.
 */
export type LogValue = string | number | boolean | null | undefined | readonly (string | number)[];
export type LogContext = Readonly<Record<string, LogValue>>;

export interface LoggerPort {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
}
