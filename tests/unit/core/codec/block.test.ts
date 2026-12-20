import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeBlock, encodeBlock, MAX_BLOCK_INSTANCES } from '@/core/codec';
import { instanceKey } from '@/core/types';
import type { Instance } from '@/core/types';
import { asIssueId } from '@/core/types';
import { checkProperty } from '@tests/support/prop';
import { T0, instance } from '@tests/support/normBuilders';
import { arbInstance, deps, generateInstances, unlimited } from './helpers';

function roundTrip(list: readonly Instance[]): Instance[] {
  const enc = encodeBlock(list, unlimited);
  if (!enc.success) throw new Error(`encode failed: ${enc.error.code}`);
  const dec = decodeBlock(enc.data, unlimited);
  if (!dec.success) throw new Error(`decode failed: ${dec.error.code}`);
  return dec.data;
}

describe('instance block — P-CODEC round trip', () => {
  it('P-CODEC-01 encode → decode is the identity for random instances (property)', async () => {
    await checkProperty(
      fc.property(fc.array(arbInstance, { maxLength: 60 }), (list) => {
        expect(roundTrip(list)).toEqual(list);
      }),
      { numRuns: 300 },
    );
  });

  it('P-CODEC-02 empty block', () => {
    expect(roundTrip([])).toEqual([]);
    const enc = encodeBlock([], deps);
    expect(enc.success && enc.data.startsWith('h1.')).toBe(true);
  });

  it('P-CODEC-03 a single instance', () => {
    const one = [
      instance({ issueId: asIssueId('10042'), signals: ['bounce', 'blocked'], score: 45 }),
    ];
    expect(roundTrip(one)).toEqual(one);
  });

  it('P-CODEC-04 50,000 instances round-trip exactly (order preserved, instanceKey identity intact)', () => {
    const list = generateInstances(50_000, 4242);
    const out = roundTrip(list);
    expect(out).toHaveLength(50_000);
    expect(out).toEqual(list);
    expect(out.map(instanceKey)).toEqual(list.map(instanceKey));
  });

  it("P-CODEC-05 the caller's order is preserved (the codec never sorts) and `at` survives to the millisecond", () => {
    const list = [
      instance({ at: T0 + 12_345, issueId: asIssueId('9') }),
      instance({ at: T0 + 1, issueId: asIssueId('5') }),
      instance({ at: T0 + 999_999_999, issueId: asIssueId('7') }),
    ];
    expect(roundTrip(list)).toEqual(list);
  });

  it('P-CODEC-06 issue ids round-trip as exact decimal strings (0, small, max safe integer)', () => {
    for (const id of ['0', '1', '10001', '9007199254740991']) {
      expect(roundTrip([instance({ issueId: asIssueId(id) })])[0]?.issueId).toBe(id);
    }
  });

  it('P-CODEC-07 every flag bit and signal combination survives (closed/bulk/exposed × 6 signals)', () => {
    const SIGS = ['bounce', 'reopen', 'clarify', 'scope', 'reassign', 'blocked'] as const;
    const all: Instance[] = [];
    for (let mask = 0; mask < 1 << 9; mask++) {
      all.push(
        instance({
          at: T0 + mask,
          closed: (mask & 1) !== 0,
          bulk: (mask & 2) !== 0,
          exposed: (mask & 4) !== 0,
          signals: SIGS.filter((_, b) => (mask & (8 << b)) !== 0),
        }),
      );
    }
    expect(roundTrip(all)).toEqual(all);
  });

  it('P-CODEC-08 the bulk token `bk` is NEVER serialised (privacy: it is derived from an actor)', () => {
    const withToken = instance({ bk: 'ACTOR-DERIVED-SECRET' });
    const enc = encodeBlock([withToken], deps);
    expect(enc.success).toBe(true);
    const out = roundTrip([withToken]);
    expect(out[0]).toEqual(instance());
    expect(out[0] && 'bk' in out[0]).toBe(false);
  });

  it('P-CODEC-09 encoding is deterministic (same input ⇒ identical bytes)', () => {
    const list = generateInstances(500, 7);
    const a = encodeBlock(list, deps);
    const b = encodeBlock(list, deps);
    expect(a).toEqual(b);
    expect(a.success).toBe(true);
  });

  it('P-CODEC-10 `at` is stored as an offset from the minimum, so a far-future base does not inflate the payload', () => {
    const near = encodeBlock(generateInstances(300, 3, { end: Date.UTC(2026, 11, 1) }), deps);
    const far = encodeBlock(generateInstances(300, 3, { end: Date.UTC(2999, 0, 1) }), deps);
    expect(near.success && far.success).toBe(true);
    if (near.success && far.success) {
      expect(Math.abs(far.data.length - near.data.length)).toBeLessThan(40);
    }
  });
});

describe('instance block — encode validation (never throws, never partially encodes)', () => {
  const bad = (over: Partial<Instance>): ReturnType<typeof encodeBlock> =>
    encodeBlock([instance(), instance(over)], deps);

  it.each([
    ['issueId ""', { issueId: asIssueId('') }],
    ['issueId non-numeric', { issueId: asIssueId('abc') }],
    ['issueId leading zeros', { issueId: asIssueId('007') }],
    ['issueId exponent form', { issueId: asIssueId('1e3') }],
    ['issueId negative', { issueId: asIssueId('-1') }],
    ['issueId fractional', { issueId: asIssueId('1.5') }],
    ['issueId with space', { issueId: asIssueId(' 1') }],
    ['issueId beyond 2^53', { issueId: asIssueId('9007199254740993') }],
    ['at negative', { at: -1 }],
    ['at fractional', { at: 1.5 }],
    ['at NaN', { at: Number.NaN }],
    ['at beyond safe integer', { at: Number.MAX_SAFE_INTEGER + 2 }],
    ['score 101', { score: 101 }],
    ['score -1', { score: -1 }],
    ['score fractional', { score: 12.5 }],
    ['questions 256', { questions: 256 }],
    ['reassignCount 65536', { reassignCount: 65_536 }],
    ['present 65536', { present: 65_536 }],
    ['detect -1', { detect: -1 }],
    ['edge from == to', { from: 'build', to: 'build' }],
    ['edge backward', { from: 'review', to: 'build' }],
    ['edge done>agent', { from: 'done', to: 'agent' }],
    ['unknown signal', { signals: ['bogus' as never] }],
  ] as [string, Partial<Instance>][])(
    'P-CODEC-11 rejects %s with INTERNAL and details {index, field}',
    (_name, over) => {
      const r = bad(over);
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.error.code).toBe('INTERNAL');
        expect(r.error.details).toMatchObject({ index: 1 });
        expect(JSON.stringify(r.error)).not.toContain('abc'); // no input data echoed back
      }
    },
  );

  it('P-CODEC-12 more instances than MAX_BLOCK_INSTANCES ⇒ STORAGE_LIMIT before any work', () => {
    const shared = instance();
    const huge = new Array<Instance>(MAX_BLOCK_INSTANCES + 1).fill(shared);
    const r = encodeBlock(huge, deps);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.code).toBe('STORAGE_LIMIT');
  });

  it('P-CODEC-13 encode never throws, even for hostile instance objects', () => {
    const hostile = {
      get issueId(): string {
        throw new Error('boom');
      },
    } as unknown as Instance;
    const r = encodeBlock([hostile], deps);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.code).toBe('INTERNAL');
  });
});

describe('instance block — size limit (EC-45)', () => {
  it('P-CODEC-14 EC-45 STORAGE_LIMIT exactly when the encoded string exceeds maxBytes', () => {
    const list = generateInstances(400, 11);
    const ok = encodeBlock(list, unlimited);
    expect(ok.success).toBe(true);
    if (!ok.success) return;
    const len = ok.data.length;
    expect(encodeBlock(list, { ...deps, maxBytes: len }).success).toBe(true);
    const over = encodeBlock(list, { ...deps, maxBytes: len - 1 });
    expect(over.success).toBe(false);
    if (!over.success) {
      expect(over.error.code).toBe('STORAGE_LIMIT');
      expect(over.error.retryable).toBe(false);
      expect(over.error.details).toEqual({ bytes: len, maxBytes: len - 1 });
    }
  });

  it('P-CODEC-15 the default limit is 200 KiB', () => {
    const list = generateInstances(120_000, 5);
    const r = encodeBlock(list, deps);
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.code).toBe('STORAGE_LIMIT');
      expect(r.error.details).toMatchObject({ maxBytes: 200 * 1024 });
    }
  });

  it.each([0, -5, Number.NaN])(
    'P-CODEC-16 an invalid maxBytes (%s) is reported, not silently unlimited',
    (maxBytes) => {
      const r = encodeBlock([instance()], { ...deps, maxBytes });
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.code).toBe('INTERNAL');
      const d = decodeBlock('h1.00000000.', { ...deps, maxBytes });
      expect(d.success).toBe(false);
      if (!d.success) expect(d.error.code).toBe('INTERNAL');
    },
  );
});
