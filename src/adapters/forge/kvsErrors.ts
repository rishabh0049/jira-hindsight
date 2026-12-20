/**
 * Classification of `@forge/kvs` failures into AppErrors.
 *
 * Documented codes (`RATE_LIMIT_EXCEEDED`, `MAX_SIZE`, `MAX_DEPTH`, `KEY_TOO_SHORT`/`KEY_TOO_LONG`/`INVALID_KEY`) are
 * matched exactly. SPIKE S4: the code/status of a `keyPolicy: FAIL_IF_EXISTS` conflict is documented NOWHERE, and
 * the rest of the table is a guess. We therefore classify defensively on `responseDetails.status` first and fall back
 * to `code`/`message` substring matching. ALL such guessing lives in `KVS_RULES` below (table-driven, unit-tested);
 * when the spike records the real codes, only this table changes. An unrecognised error is never read as "exists":
 * lease/claim acquisition fails closed.
 */
import { appError } from '../../shared/result';
import type { AppError } from '../../shared/result';
import { readNumber, readObject, readString } from './errorShape';

export type KvsFailureKind =
  | 'THROTTLED'
  | 'TOO_LARGE'
  | 'INVALID_KEY'
  | 'KEY_EXISTS'
  | 'UNAUTHORIZED'
  | 'TRANSIENT'
  | 'UNKNOWN';

export type KvsOp = 'get' | 'set' | 'setIfAbsent' | 'delete' | 'transact';

export interface KvsErrorFacts {
  /** `responseDetails.status` (HTTP) when the SDK surfaced an API error. */
  status?: number;
  /** `ForgeKvsAPIError.code`, upper-cased. */
  code?: string;
  /** Lower-cased message used for matching ONLY (never logged or returned: it may embed keys/values). */
  message?: string;
  /** True when the value looks like a `ForgeKvsAPIError` (has `responseDetails.status` or a string `code`). */
  isApiError: boolean;
}

export function readKvsErrorFacts(err: unknown): KvsErrorFacts {
  const status = readNumber(readObject(err, 'responseDetails'), 'status');
  const code = readString(err, 'code')?.toUpperCase();
  const message = readString(err, 'message')?.toLowerCase();
  return {
    ...(status !== undefined ? { status } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(message !== undefined ? { message } : {}),
    isApiError: status !== undefined || code !== undefined,
  };
}

interface KvsRule {
  kind: KvsFailureKind;
  /** Matches when `status` is in this list. */
  statuses?: readonly number[];
  /** Matches when the (upper-cased) `code` matches. */
  code?: RegExp;
  /** Matches (message heuristics) ONLY when the status is 400, 422 or unknown. */
  message?: RegExp;
}

/**
 * Ordered: first match wins. Codes documented at developer.atlassian.com/platform/forge/storage-reference/handling-errors-kvs
 * (`KEY_TOO_SHORT`, `KEY_TOO_LONG`, `INVALID_KEY`, `MAX_SIZE`, `MAX_DEPTH`, `RATE_LIMIT_EXCEEDED` = 429; transactions
 * over quota fail with `TOO_MANY_REQUESTS`) are matched exactly; everything else is a SPIKE S4 guess that stays until
 * the live run records the real values (notably the `FAIL_IF_EXISTS` conflict, which no Forge page documents).
 */
export const KVS_RULES: readonly KvsRule[] = [
  // SPIKE S4: throttling → 429 (documented platform behaviour) or a code naming it.
  { kind: 'THROTTLED', statuses: [429], code: /THROTTL|RATE_?LIMIT|TOO_MANY_REQUESTS/ },
  // Oversize value: documented `MAX_SIZE` / `MAX_DEPTH` (400); the rest is a SPIKE S4 guess (413, size-naming codes).
  {
    kind: 'TOO_LARGE',
    statuses: [413],
    code: /MAX_(SIZE|DEPTH)|TOO_?LARGE|TOO_?BIG|VALUE_SIZE|PAYLOAD_SIZE|SIZE_LIMIT|SIZE_EXCEED|ENTITY_SIZE|STORAGE_LIMIT/,
    message:
      /too (large|big)|size limit|exceeds? (the )?(maximum|max|limit)|maximum (allowed )?size/,
  },
  // Bad key: documented `KEY_TOO_SHORT` / `KEY_TOO_LONG` / `INVALID_KEY` (400).
  {
    kind: 'INVALID_KEY',
    code: /INVALID_?KEY|KEY_(TOO_?(LONG|SHORT)|INVALID|FORMAT|LENGTH)|ILLEGAL_?KEY/,
  },
  // SPIKE S4: FAIL_IF_EXISTS violation → 409/412 or a code naming it.
  {
    kind: 'KEY_EXISTS',
    statuses: [409, 412],
    code: /ALREADY_?EXIST|KEY_?EXISTS|DUPLICATE|FAIL_IF_EXISTS|KEY_POLICY/,
    message: /already exists?|key exists|exists already|fail_if_exists/,
  },
  { kind: 'UNAUTHORIZED', statuses: [401, 403], code: /UNAUTHORI[SZ]ED|FORBIDDEN|PERMISSION/ },
  {
    kind: 'TRANSIENT',
    statuses: [408, 500, 502, 503, 504],
    code: /TIMEOUT|UNAVAILABLE|INTERNAL_?(SERVER_)?ERROR/,
  },
];

function matches(rule: KvsRule, facts: KvsErrorFacts): boolean {
  if (
    rule.statuses !== undefined &&
    facts.status !== undefined &&
    rule.statuses.includes(facts.status)
  ) {
    return true;
  }
  if (rule.code !== undefined && facts.code !== undefined && rule.code.test(facts.code))
    return true;
  const messageEligible =
    facts.status === undefined || facts.status === 400 || facts.status === 422;
  return (
    rule.message !== undefined &&
    messageEligible &&
    facts.message !== undefined &&
    rule.message.test(facts.message)
  );
}

/**
 * A missing key. The SDK (`@forge/kvs` 2.1.5) already turns `KEY_NOT_FOUND` into `undefined`, but the error reference
 * documents the code as `NOT_FOUND`; accept both so a docs/SDK mismatch can never turn "no such key" into a failure.
 */
export function isKvsNotFound(err: unknown): boolean {
  const code = readKvsErrorFacts(err).code;
  return code === 'KEY_NOT_FOUND' || code === 'NOT_FOUND';
}

export function classifyKvsError(err: unknown): KvsFailureKind {
  const facts = readKvsErrorFacts(err);
  for (const rule of KVS_RULES) {
    if (matches(rule, facts)) return rule.kind;
  }
  // Any other 5xx is transient; remaining 4xx are permanent; no status at all (network/TypeError) is transient.
  if (facts.status !== undefined && facts.status >= 500) return 'TRANSIENT';
  if (!facts.isApiError) return 'TRANSIENT';
  return 'UNKNOWN';
}

/** Maps a thrown value to an AppError. Messages are fixed strings: SDK messages may embed keys/values. */
export function kvsErrorToAppError(err: unknown, op: KvsOp): AppError {
  const facts = readKvsErrorFacts(err);
  const kind = classifyKvsError(err);
  const details = {
    op,
    kind,
    ...(facts.status !== undefined ? { status: facts.status } : {}),
    ...(facts.code !== undefined ? { code: facts.code } : {}),
  };
  switch (kind) {
    case 'THROTTLED':
      return appError('RATE_LIMITED', `Storage ${op} was throttled`, { retryable: true, details });
    case 'TOO_LARGE':
      return appError('STORAGE_LIMIT', `Storage ${op} rejected: value too large`, {
        retryable: false,
        details,
      });
    case 'INVALID_KEY':
      return appError('STORAGE_LIMIT', `Storage ${op} rejected: invalid key`, {
        retryable: false,
        details,
      });
    case 'KEY_EXISTS':
      // `setIfAbsent` turns this into `ok(false)` before we get here; elsewhere it is a write conflict.
      return appError('CONFLICT', `Storage ${op} conflicted with an existing key`, {
        retryable: op === 'transact',
        details,
      });
    case 'UNAUTHORIZED':
      return appError('UPSTREAM', `Storage ${op} was not authorised`, {
        retryable: false,
        details,
      });
    case 'TRANSIENT':
      return appError('UPSTREAM', `Storage ${op} failed transiently`, { retryable: true, details });
    case 'UNKNOWN':
      return appError('UPSTREAM', `Storage ${op} failed`, { retryable: false, details });
  }
}
