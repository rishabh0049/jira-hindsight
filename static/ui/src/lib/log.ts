/**
 * Structured UI logging (house style: `[module.function] Description` + a context object of primitives).
 * Never pass ticket text, summaries, names, e-mails or account ids.
 */
/* eslint-disable no-console -- this is the single sanctioned console sink of the UI bundle */

type LogContext = Readonly<Record<string, string | number | boolean | null | undefined>>;

export const log = {
  warn(message: string, context?: LogContext): void {
    if (context === undefined) console.warn(message);
    else console.warn(message, context);
  },
  error(message: string, context?: LogContext): void {
    if (context === undefined) console.error(message);
    else console.error(message, context);
  },
};
