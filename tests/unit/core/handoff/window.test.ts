import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  closePending,
  isClosed,
  nextAtLookup,
  nextHandoffAt,
  windowEnd,
} from '@/core/handoff/window';
import { checkProperty } from '@tests/support/prop';
import { H, T0, instance } from '@tests/support/normBuilders';

describe('nextHandoffAt (F-SIG-window)', () => {
  const hs = [{ at: 10 }, { at: 10 }, { at: 20 }, { at: 20 }, { at: 35 }];

  it('F-SIG-w01 returns the next STRICTLY greater `at`, skipping equal timestamps', () => {
    expect(nextHandoffAt(hs, 0)).toBe(20);
    expect(nextHandoffAt(hs, 1)).toBe(20);
    expect(nextHandoffAt(hs, 2)).toBe(35);
    expect(nextHandoffAt(hs, 3)).toBe(35);
  });

  it('F-SIG-w02 is +Infinity for the last instant, an empty list or an out-of-range index', () => {
    expect(nextHandoffAt(hs, 4)).toBe(Infinity);
    expect(nextHandoffAt([], 0)).toBe(Infinity);
    expect(nextHandoffAt(hs, 99)).toBe(Infinity);
    expect(nextHandoffAt(hs, -1)).toBe(Infinity);
  });

  it('F-SIG-w03 is order-independent', () => {
    const unsorted = [{ at: 35 }, { at: 10 }, { at: 20 }];
    expect(nextHandoffAt(unsorted, 1)).toBe(20);
    expect(nextHandoffAt(unsorted, 2)).toBe(35);
    expect(nextHandoffAt(unsorted, 0)).toBe(Infinity);
  });

  it('F-SIG-w04 the linear lookup agrees with nextHandoffAt on sorted input (property)', async () => {
    await checkProperty(
      fc.property(fc.array(fc.integer({ min: 0, max: 40 }), { maxLength: 30 }), (ats) => {
        const sorted = [...ats].sort((a, b) => a - b).map((at) => ({ at }));
        const next = nextAtLookup(sorted);
        sorted.forEach((h, i) => {
          expect(next(h.at)).toBe(nextHandoffAt(sorted, i));
        });
      }),
    );
  });

  it('F-SIG-w05 lookup of an unknown instant is +Infinity', () => {
    expect(nextAtLookup([])(5)).toBe(Infinity);
  });
});

describe('windowEnd / isClosed (EC-08)', () => {
  it('F-SIG-w06 windowEnd = min(at + W, next handoff)', () => {
    expect(windowEnd(100, Infinity, 72)).toBe(172);
    expect(windowEnd(100, 150, 72)).toBe(150);
    expect(windowEnd(100, 172, 72)).toBe(172);
    expect(windowEnd(100, 173, 72)).toBe(172);
  });

  it('F-SIG-w07 EC-08 closed ⇔ now ≥ windowEnd (inclusive boundary)', () => {
    expect(isClosed(171, 172)).toBe(false);
    expect(isClosed(172, 172)).toBe(true);
    expect(isClosed(173, 172)).toBe(true);
  });
});

describe('closePending', () => {
  const W = 72 * H;

  it('F-SIG-w08 closes pending instances whose at + W ≤ now and keeps signals/score', () => {
    const pending = instance({
      at: T0,
      closed: false,
      signals: ['clarify'],
      questions: 2,
      score: 20,
    });
    const [out] = closePending([pending], T0 + W, W);
    expect(out).toEqual({ ...pending, closed: true });
  });

  it('F-SIG-w09 leaves still-open and already-closed instances untouched (same reference)', () => {
    const open = instance({ at: T0, closed: false });
    const closed = instance({ at: T0, closed: true, score: 35 });
    const [a, b] = closePending([open, closed], T0 + W - 1, W);
    expect(a).toBe(open);
    expect(b).toBe(closed);
  });

  it('F-SIG-w10 is pure: inputs are not mutated and the output is a new array', () => {
    const input = [instance({ closed: false })];
    const snapshot = structuredClone(input);
    const out = closePending(input, T0 + 10 * W, W);
    expect(input).toEqual(snapshot);
    expect(out).not.toBe(input);
    expect(out[0]?.closed).toBe(true);
  });

  it('F-SIG-w11 never reopens a closed instance (property: closed is monotone in now)', async () => {
    await checkProperty(
      fc.property(
        fc.array(fc.record({ at: fc.integer({ min: 0, max: 1000 }), closed: fc.boolean() }), {
          maxLength: 20,
        }),
        fc.integer({ min: 0, max: 2000 }),
        fc.integer({ min: 0, max: 2000 }),
        (rows, n1, dn) => {
          const inst = rows.map((r) => instance(r));
          const a = closePending(inst, n1, 100);
          const b = closePending(a, n1 + dn, 100);
          a.forEach((x, k) => {
            if (inst[k]?.closed) expect(x.closed).toBe(true);
            if (x.closed) expect(b[k]?.closed).toBe(true);
          });
        },
      ),
    );
  });
});
