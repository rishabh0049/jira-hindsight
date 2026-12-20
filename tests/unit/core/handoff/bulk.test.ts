import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyBulkTokens, countBulkTokens, mergeBulkCounts } from '@/core/handoff/bulk';
import { InvariantError } from '@/shared/result';
import { checkProperty } from '@tests/support/prop';
import { T0, instance } from '@tests/support/normBuilders';

const withTok = (bk: string, n: number, over = {}) =>
  Array.from({ length: n }, (_, k) => instance({ at: T0 + k, bk, ...over }));

describe('countBulkTokens', () => {
  it('U-bulk-01 counts instances per token and ignores instances without one', () => {
    const counts = countBulkTokens([...withTok('a', 3), ...withTok('b', 1), instance()]);
    expect(counts).toEqual(
      new Map([
        ['a', 3],
        ['b', 1],
      ]),
    );
  });

  it('U-bulk-02 empty input → empty map', () => {
    expect(countBulkTokens([]).size).toBe(0);
  });
});

describe('mergeBulkCounts', () => {
  it('U-bulk-03 sums counts across chunks', () => {
    const merged = mergeBulkCounts([
      new Map([
        ['a', 5],
        ['b', 1],
      ]),
      new Map([['a', 7]]),
      new Map(),
    ]);
    expect(merged).toEqual(
      new Map([
        ['a', 12],
        ['b', 1],
      ]),
    );
  });

  it('U-bulk-04 merging is commutative and associative; merge of per-chunk counts == count of the union (property)', async () => {
    const tokens = fc.constantFrom('t1', 't2', 't3', 't4');
    const chunk = fc.array(tokens, { maxLength: 15 });
    await checkProperty(
      fc.property(
        fc.array(chunk, { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 0, max: 5 }),
        (chunks, rot) => {
          const maps = chunks.map((c) =>
            countBulkTokens(c.map((bk, k) => instance({ at: T0 + k, bk }))),
          );
          const rotated = [...maps.slice(rot % maps.length), ...maps.slice(0, rot % maps.length)];
          expect(mergeBulkCounts(maps)).toEqual(mergeBulkCounts(rotated));
          const all = countBulkTokens(chunks.flat().map((bk, k) => instance({ at: T0 + k, bk })));
          expect(mergeBulkCounts(maps)).toEqual(all);
          const [first = new Map<string, number>(), ...rest] = maps;
          expect(mergeBulkCounts([first, mergeBulkCounts(rest)])).toEqual(mergeBulkCounts(maps));
        },
      ),
    );
  });
});

describe('applyBulkTokens (EC-10)', () => {
  it('U-bulk-05 EC-10 threshold is inclusive: 19 moves are not bulk, 20 are', () => {
    const nineteen = withTok('x', 19);
    const twenty = withTok('y', 20);
    const totals = countBulkTokens([...nineteen, ...twenty]);
    const out = applyBulkTokens([...nineteen, ...twenty], totals, 20);
    expect(out.slice(0, 19).every((i) => !i.bulk)).toBe(true);
    expect(out.slice(19).every((i) => i.bulk)).toBe(true);
  });

  it('U-bulk-06 totals from OTHER chunks push a token over the threshold (cross-chunk counting)', () => {
    const chunkA = withTok('z', 12);
    const chunkB = withTok('z', 9);
    const totals = mergeBulkCounts([countBulkTokens(chunkA), countBulkTokens(chunkB)]);
    expect(applyBulkTokens(chunkA, countBulkTokens(chunkA), 20).some((i) => i.bulk)).toBe(false);
    expect(applyBulkTokens(chunkA, totals, 20).every((i) => i.bulk)).toBe(true);
    expect(applyBulkTokens(chunkB, totals, 20).every((i) => i.bulk)).toBe(true);
  });

  it('U-bulk-07 EC-10 bulk is STICKY: an existing true survives a low count, even without a token', () => {
    const prior = instance({ bulk: true, bk: 'solo' });
    const noToken = instance({ bulk: true });
    const [a, b] = applyBulkTokens([prior, noToken], new Map([['solo', 1]]), 20);
    expect(a?.bulk).toBe(true);
    expect(b?.bulk).toBe(true);
  });

  it('U-bulk-08 `bk` is always stripped (never persisted) and the inputs are not mutated', () => {
    const input = withTok('s', 2);
    const snapshot = structuredClone(input);
    const out = applyBulkTokens(input, new Map([['s', 2]]), 2);
    expect(out.every((i) => !('bk' in i))).toBe(true);
    expect(input).toEqual(snapshot);
  });

  it('U-bulk-09 instances without a token are returned by reference; unknown tokens count as 0', () => {
    const plain = instance();
    const [p, q] = applyBulkTokens([plain, instance({ bk: 'unknown' })], new Map(), 1);
    expect(p).toBe(plain);
    expect(q?.bulk).toBe(false);
  });

  it('U-bulk-10 the resulting flags are independent of the order of the instances (property)', async () => {
    await checkProperty(
      fc.property(
        fc.array(fc.constantFrom('a', 'b', 'c'), { maxLength: 40 }),
        fc.integer({ min: 1, max: 12 }),
        (bks, thr) => {
          const insts = bks.map((bk, k) => instance({ at: T0 + k, bk }));
          const totals = countBulkTokens(insts);
          const fwd = applyBulkTokens(insts, totals, thr).map((i) => i.bulk);
          const rev = applyBulkTokens([...insts].reverse(), totals, thr)
            .map((i) => i.bulk)
            .reverse();
          expect(rev).toEqual(fwd);
        },
      ),
    );
  });

  it.each([0, -1, 1.5, Number.NaN, Infinity])(
    'U-bulk-11 an invalid threshold (%s) is a programmer error',
    (thr) => {
      expect(() => applyBulkTokens([], new Map(), thr)).toThrow(InvariantError);
    },
  );
});
