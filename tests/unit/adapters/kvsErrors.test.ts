import { describe, expect, it } from 'vitest';
import {
  classifyKvsError,
  kvsErrorToAppError,
  readKvsErrorFacts,
} from '@/adapters/forge/kvsErrors';
import type { KvsFailureKind } from '@/adapters/forge/kvsErrors';
import { FakeKvsApiError } from './support/fakeKvs';

/** SPIKE S4: these rows document the DEFENSIVE guesses; when the spike records real codes, add rows here. */
const TABLE: readonly (readonly [string, unknown, KvsFailureKind])[] = [
  ['429 throttled', new FakeKvsApiError(429, 'TOO_MANY_REQUESTS'), 'THROTTLED'],
  ['429 with unknown code', new FakeKvsApiError(429, 'WHATEVER'), 'THROTTLED'],
  ['code names throttling (status 400)', new FakeKvsApiError(400, 'THROTTLED'), 'THROTTLED'],
  ['code RATE_LIMIT_EXCEEDED', new FakeKvsApiError(503, 'RATE_LIMIT_EXCEEDED'), 'THROTTLED'],
  ['413 payload', new FakeKvsApiError(413, 'PAYLOAD_TOO_LARGE'), 'TOO_LARGE'],
  ['413 with opaque code', new FakeKvsApiError(413, 'X'), 'TOO_LARGE'],
  ['400 VALUE_TOO_LARGE', new FakeKvsApiError(400, 'VALUE_TOO_LARGE'), 'TOO_LARGE'],
  [
    '400 size in message',
    new FakeKvsApiError(400, 'BAD_REQUEST', 'Value exceeds the maximum size of 240 KiB'),
    'TOO_LARGE',
  ],
  [
    '400 "too large" message',
    new FakeKvsApiError(400, 'BAD_REQUEST', 'request entity too large'),
    'TOO_LARGE',
  ],
  ['400 invalid key', new FakeKvsApiError(400, 'INVALID_KEY'), 'INVALID_KEY'],
  ['400 key too long', new FakeKvsApiError(400, 'KEY_TOO_LONG'), 'INVALID_KEY'],
  ['409 conflict', new FakeKvsApiError(409, 'CONFLICT'), 'KEY_EXISTS'],
  ['412 precondition', new FakeKvsApiError(412, 'PRECONDITION_FAILED'), 'KEY_EXISTS'],
  ['400 KEY_ALREADY_EXISTS', new FakeKvsApiError(400, 'KEY_ALREADY_EXISTS'), 'KEY_EXISTS'],
  ['code FAIL_IF_EXISTS', new FakeKvsApiError(422, 'FAIL_IF_EXISTS'), 'KEY_EXISTS'],
  [
    '400 opaque code, message names an existing key',
    new FakeKvsApiError(400, 'VALIDATION_ERROR', 'Key already exists'),
    'KEY_EXISTS',
  ],
  // Documented codes (storage-reference/handling-errors-kvs, limits-kvs-ce).
  ['documented MAX_SIZE', new FakeKvsApiError(400, 'MAX_SIZE'), 'TOO_LARGE'],
  ['documented MAX_DEPTH', new FakeKvsApiError(400, 'MAX_DEPTH'), 'TOO_LARGE'],
  ['documented KEY_TOO_SHORT', new FakeKvsApiError(400, 'KEY_TOO_SHORT'), 'INVALID_KEY'],
  ['documented RATE_LIMIT_EXCEEDED', new FakeKvsApiError(429, 'RATE_LIMIT_EXCEEDED'), 'THROTTLED'],
  ['transaction over quota', new FakeKvsApiError(429, 'TOO_MANY_REQUESTS'), 'THROTTLED'],
  ['SDK-observed PERMISSION_DENIED', new FakeKvsApiError(403, 'PERMISSION_DENIED'), 'UNAUTHORIZED'],
  ['401', new FakeKvsApiError(401, 'UNAUTHORIZED'), 'UNAUTHORIZED'],
  ['403 permission', new FakeKvsApiError(403, 'FORBIDDEN'), 'UNAUTHORIZED'],
  ['500', new FakeKvsApiError(500, 'INTERNAL_ERROR'), 'TRANSIENT'],
  ['502 unknown code', new FakeKvsApiError(502, 'X'), 'TRANSIENT'],
  ['504', new FakeKvsApiError(504, 'GATEWAY_TIMEOUT'), 'TRANSIENT'],
  ['408', new FakeKvsApiError(408, 'REQUEST_TIMEOUT'), 'TRANSIENT'],
  ['511 (other 5xx)', new FakeKvsApiError(511, 'X'), 'TRANSIENT'],
  ['unknown 4xx', new FakeKvsApiError(418, 'TEAPOT'), 'UNKNOWN'],
  ['400 unrelated', new FakeKvsApiError(400, 'BAD_REQUEST', 'malformed json'), 'UNKNOWN'],
  ['plain network TypeError', new TypeError('fetch failed'), 'TRANSIENT'],
  ['non-error throw (string)', 'boom', 'TRANSIENT'],
  ['null', null, 'TRANSIENT'],
  [
    'message heuristics ignored for 404',
    new FakeKvsApiError(404, 'NOT_FOUND', 'value too large'),
    'UNKNOWN',
  ],
];

describe('KVS error classification (SPIKE S4 table)', () => {
  it.each(TABLE)('%s -> %s', (_name, err, kind) => {
    expect(classifyKvsError(err)).toBe(kind);
  });

  it('reads facts from SDK-shaped errors only via duck typing', () => {
    const facts = readKvsErrorFacts(new FakeKvsApiError(409, 'key_exists', 'Key Exists'));
    expect(facts).toEqual({
      status: 409,
      code: 'KEY_EXISTS',
      message: 'key exists',
      isApiError: true,
    });
    expect(readKvsErrorFacts(new Error('x')).isApiError).toBe(false);
    expect(readKvsErrorFacts(undefined)).toEqual({ isApiError: false });
  });
});

describe('KVS error -> AppError mapping', () => {
  const cases: readonly [string, unknown, string, boolean][] = [
    ['throttled', new FakeKvsApiError(429, 'X'), 'RATE_LIMITED', true],
    ['too large', new FakeKvsApiError(413, 'X'), 'STORAGE_LIMIT', false],
    ['invalid key', new FakeKvsApiError(400, 'INVALID_KEY'), 'STORAGE_LIMIT', false],
    ['unauthorised', new FakeKvsApiError(403, 'FORBIDDEN'), 'UPSTREAM', false],
    ['transient', new FakeKvsApiError(503, 'X'), 'UPSTREAM', true],
    ['network', new TypeError('fetch failed'), 'UPSTREAM', true],
    ['unknown 4xx', new FakeKvsApiError(418, 'X'), 'UPSTREAM', false],
  ];
  it.each(cases)('%s', (_n, err, code, retryable) => {
    const e = kvsErrorToAppError(err, 'set');
    expect(e.code).toBe(code);
    expect(e.retryable).toBe(retryable);
  });

  it('key conflict is retryable only inside a transaction (re-read then retry)', () => {
    const err = new FakeKvsApiError(409, 'CONFLICT');
    expect(kvsErrorToAppError(err, 'transact')).toMatchObject({
      code: 'CONFLICT',
      retryable: true,
    });
    expect(kvsErrorToAppError(err, 'set')).toMatchObject({ code: 'CONFLICT', retryable: false });
  });

  it('never leaks the SDK message (it may embed keys or values)', () => {
    const e = kvsErrorToAppError(
      new FakeKvsApiError(500, 'X', 'failed to write key agg:PROJ:7 value {"secret":1}'),
      'set',
    );
    expect(JSON.stringify(e)).not.toContain('agg:PROJ');
    expect(JSON.stringify(e)).not.toContain('secret');
    expect(e.details).toMatchObject({ op: 'set', status: 500, code: 'X' });
  });
});
