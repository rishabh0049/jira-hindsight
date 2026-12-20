/**
 * Result<T,E> — house style: return `{ success, data | error }` across module boundaries; never throw.
 * Throwing is reserved for programmer errors (invariant violations) and is caught at handler boundaries.
 * Dependency-free leaf (shared by core, app, handlers and the UI bundle).
 */
import type { ErrorCode } from './vocab';

export interface AppError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
}

export type Result<T, E = AppError> =
  { readonly success: true; readonly data: T } | { readonly success: false; readonly error: E };

export function ok<T>(data: T): Result<T, never> {
  return { success: true, data };
}

export function fail<E>(error: E): Result<never, E> {
  return { success: false, error };
}

export function isOk<T, E>(r: Result<T, E>): r is { readonly success: true; readonly data: T } {
  return r.success;
}

export function isFail<T, E>(r: Result<T, E>): r is { readonly success: false; readonly error: E } {
  return !r.success;
}

export function mapResult<T, U, E>(r: Result<T, E>, f: (data: T) => U): Result<U, E> {
  return r.success ? ok(f(r.data)) : r;
}

export function andThen<T, U, E>(r: Result<T, E>, f: (data: T) => Result<U, E>): Result<U, E> {
  return r.success ? f(r.data) : r;
}

/** Programmer-error escape hatch (tests, scripts, invariants). Never use on a user path. */
export function unwrap<T, E>(r: Result<T, E>): T {
  if (r.success) return r.data;
  throw new Error(`unwrap() on failure: ${JSON.stringify(r.error)}`);
}

const RETRYABLE_BY_DEFAULT: Readonly<Record<ErrorCode, boolean>> = {
  UNAUTHORIZED: false,
  FORBIDDEN: false,
  VALIDATION: false,
  NOT_FOUND: false,
  NOT_SYNCED: false,
  CONFLICT: false,
  ALREADY_RUNNING: false,
  RATE_LIMITED: true,
  UPSTREAM: true,
  STORAGE_LIMIT: false,
  STALE_SNAPSHOT_RETRY: true,
  CORRUPT_BLOCK: false,
  PROJECT_INACCESSIBLE: false,
  CONCURRENT_PUBLISH: true,
  PARTIAL: false,
  INTERNAL: false,
};

export function appError(
  code: ErrorCode,
  message: string,
  opts?: { retryable?: boolean; details?: Readonly<Record<string, unknown>> },
): AppError {
  const base = { code, message, retryable: opts?.retryable ?? RETRYABLE_BY_DEFAULT[code] };
  return opts?.details === undefined ? base : { ...base, details: opts.details };
}

/** Shorthand for `fail(appError(...))`. */
export function failWith(
  code: ErrorCode,
  message: string,
  opts?: { retryable?: boolean; details?: Readonly<Record<string, unknown>> },
): Result<never> {
  return fail(appError(code, message, opts));
}

/**
 * Converts an unknown thrown value into an AppError WITHOUT leaking its message/stack
 * (they can contain ticket text or internals). The original is only logged by the caller.
 */
export function internalError(_cause?: unknown): AppError {
  return appError('INTERNAL', 'Something went wrong. Please try again.', { retryable: false });
}

/** Thrown by `core` on programmer errors (violated invariants). Caught at handler boundaries → INTERNAL. */
export class InvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvariantError';
  }
}
