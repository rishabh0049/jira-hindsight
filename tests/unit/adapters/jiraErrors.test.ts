import { describe, expect, it } from 'vitest';
import {
  classifyHttpFailure,
  classifyThrown,
  parseNearLimit,
  parseResetAtMs,
  parseRetryAfterSec,
} from '@/adapters/forge/jiraErrors';
import type { CallScope } from '@/adapters/forge/jiraErrors';
import type { JiraErrorKind } from '@/app/ports';
import { loadFixture } from './support/fakeJiraSdk';

const NOW = Date.parse('2026-12-17T12:00:00Z');

function classify(
  scope: CallScope,
  status: number,
  extra: { reason?: string; retryAfter?: string; reset?: string } = {},
) {
  return classifyHttpFailure({
    op: 'op',
    scope,
    status,
    rateLimitReason: extra.reason ?? null,
    retryAfter: extra.retryAfter ?? null,
    rateLimitReset: extra.reset ?? null,
    nowMs: NOW,
  });
}

describe('Jira HTTP failure classification (plan/05 §4)', () => {
  const table: readonly (readonly [CallScope, number, JiraErrorKind])[] = [
    // 429 is scope independent: see the RateLimit-Reason tests below
    ['item', 400, 'PERMANENT_ITEM'],
    ['item', 403, 'PERMANENT_ITEM'],
    ['item', 404, 'PERMANENT_ITEM'],
    ['item', 410, 'PERMANENT_ITEM'],
    ['item', 422, 'PERMANENT_ITEM'],
    ['item', 401, 'PROJECT_INACCESSIBLE'],
    ['bulk', 400, 'PERMANENT_ITEM'],
    ['bulk', 404, 'PERMANENT_ITEM'],
    ['bulk', 403, 'PROJECT_INACCESSIBLE'],
    ['bulk', 401, 'PROJECT_INACCESSIBLE'],
    ['discovery', 400, 'PROJECT_INACCESSIBLE'],
    ['discovery', 401, 'PROJECT_INACCESSIBLE'],
    ['discovery', 403, 'PROJECT_INACCESSIBLE'],
    ['discovery', 404, 'PROJECT_INACCESSIBLE'],
    ['discovery', 405, 'CONTRACT'],
    ['project', 400, 'PROJECT_INACCESSIBLE'],
    ['project', 403, 'PROJECT_INACCESSIBLE'],
    ['project', 404, 'PROJECT_INACCESSIBLE'],
    ['project', 418, 'CONTRACT'],
    ['item', 408, 'TRANSIENT'],
    ['discovery', 500, 'TRANSIENT'],
    ['bulk', 502, 'TRANSIENT'],
    ['project', 503, 'TRANSIENT'],
    ['item', 504, 'TRANSIENT'],
    ['item', 599, 'TRANSIENT'],
    ['item', 302, 'CONTRACT'],
  ];
  it.each(table)('%s %d -> %s', (scope, status, kind) => {
    expect(classify(scope, status)).toMatchObject({ kind, status });
  });

  it.each([
    ['jira-quota-global-based', 'RATE_LIMIT_QUOTA'],
    ['jira-quota-tenant-based', 'RATE_LIMIT_QUOTA'],
    ['JIRA-QUOTA-TENANT-BASED', 'RATE_LIMIT_QUOTA'],
    ['jira-burst-based', 'RATE_LIMIT_BURST'],
    ['jira-per-issue-on-write', 'RATE_LIMIT_BURST'],
    ['something-new', 'RATE_LIMIT_BURST'],
    ['', 'RATE_LIMIT_BURST'],
  ] as const)('429 with RateLimit-Reason %j -> %s', (reason, kind) => {
    for (const scope of ['item', 'bulk', 'discovery', 'project'] as const) {
      expect(classify(scope, 429, { reason })).toMatchObject({ kind, status: 429 });
    }
  });

  it('429 without a reason header is treated as a (short) burst limit', () => {
    expect(classify('bulk', 429).kind).toBe('RATE_LIMIT_BURST');
  });

  it('extracts Retry-After and X-RateLimit-Reset from every recorded 429 variant', () => {
    const fx = loadFixture<
      Record<
        string,
        {
          status: number;
          headers: Record<string, string>;
          expected: { kind?: string; retryAfterSec?: number; resetAtMs?: number };
        }
      >
    >('rate-limit-headers.json');
    for (const [name, c] of Object.entries(fx)) {
      if (c.status !== 429) continue;
      const f = classifyHttpFailure({
        op: name,
        scope: 'bulk',
        status: c.status,
        rateLimitReason: c.headers['RateLimit-Reason'] ?? null,
        retryAfter: c.headers['Retry-After'] ?? null,
        rateLimitReset: c.headers['X-RateLimit-Reset'] ?? null,
        nowMs: NOW,
      });
      expect(f.kind, name).toBe(c.expected.kind);
      expect(f.retryAfterSec, name).toBe(c.expected.retryAfterSec);
      if (c.expected.resetAtMs !== undefined) expect(f.resetAtMs, name).toBe(c.expected.resetAtMs);
    }
  });

  it('503 keeps Retry-After for the caller to honour', () => {
    expect(classify('bulk', 503, { retryAfter: '30' })).toMatchObject({
      kind: 'TRANSIENT',
      retryAfterSec: 30,
    });
  });

  it('failure messages are fixed strings (response bodies are never read)', () => {
    const f = classify('item', 404);
    expect(f.message).toBe('Jira responded 404 during op');
  });
});

describe('header parsing', () => {
  it.each([
    ['5', 5],
    ['0', 0],
    [' 120 ', 120],
    ['99999999', 86_400],
    ['Thu, 17 Dec 2026 12:01:30 GMT', 90],
    ['Thu, 17 Dec 2026 11:00:00 GMT', 0],
    ['soon', undefined],
    ['', undefined],
    ['-5', undefined],
    ['1.5', 2],
    ['2026-12-17T12:00:45Z', 45],
    ['12/17/2026', undefined],
    [null, undefined],
    [undefined, undefined],
  ] as const)('Retry-After %j -> %s', (raw, expected) => {
    expect(parseRetryAfterSec(raw, NOW)).toBe(expected);
  });

  it('X-RateLimit-Reset parses ISO-8601 and rejects garbage', () => {
    expect(parseResetAtMs('2026-12-17T13:00:00Z')).toBe(Date.parse('2026-12-17T13:00:00Z'));
    expect(parseResetAtMs('nope')).toBeUndefined();
    expect(parseResetAtMs('')).toBeUndefined();
    expect(parseResetAtMs(null)).toBeUndefined();
  });

  it.each([
    ['true', true],
    ['TRUE', true],
    [' true ', true],
    ['false', false],
    ['1', false],
    [null, false],
    [undefined, false],
  ] as const)('X-RateLimit-NearLimit %j -> %s', (raw, expected) => {
    expect(parseNearLimit(raw)).toBe(expected);
  });
});

describe('thrown-error classification', () => {
  class NeedsAuthenticationError extends Error {}
  class ProductEndpointNotAllowedError extends Error {}
  it('timeouts and aborts are TRANSIENT', () => {
    expect(classifyThrown('op', new Error('x'), true)).toMatchObject({ kind: 'TRANSIENT' });
    expect(classifyThrown('op', new DOMException('x', 'AbortError'), false).message).toContain(
      'timed out',
    );
    const te = new Error('x');
    te.name = 'TimeoutError';
    expect(classifyThrown('op', te, false).message).toContain('timed out');
  });
  it('network errors are TRANSIENT', () => {
    expect(classifyThrown('op', new TypeError('fetch failed'), false)).toMatchObject({
      kind: 'TRANSIENT',
    });
    expect(classifyThrown('op', 'string', false)).toMatchObject({ kind: 'TRANSIENT' });
  });
  it('SPIKE S6: missing user consent / scope errors are PROJECT_INACCESSIBLE (not retryable)', () => {
    expect(classifyThrown('op', new NeedsAuthenticationError('consent'), false).kind).toBe(
      'PROJECT_INACCESSIBLE',
    );
    expect(classifyThrown('op', new ProductEndpointNotAllowedError('scope'), false).kind).toBe(
      'PROJECT_INACCESSIBLE',
    );
  });
});
