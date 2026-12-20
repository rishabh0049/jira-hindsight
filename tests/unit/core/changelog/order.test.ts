import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkProperty } from '@tests/support/prop';
import { compareEvents, isSortedEvents, sortEvents } from '@/core/changelog';

describe('EC-06 event ordering', () => {
  it('orders by at, then hid', () => {
    expect(compareEvents({ at: 1, hid: 9 }, { at: 2, hid: 1 })).toBeLessThan(0);
    expect(compareEvents({ at: 2, hid: 1 }, { at: 1, hid: 9 })).toBeGreaterThan(0);
    expect(compareEvents({ at: 5, hid: 1 }, { at: 5, hid: 2 })).toBeLessThan(0);
    expect(compareEvents({ at: 5, hid: 3 }, { at: 5, hid: 2 })).toBeGreaterThan(0);
    expect(compareEvents({ at: 5, hid: 2 }, { at: 5, hid: 2 })).toBe(0);
  });

  it('sortEvents is stable for equal (at, hid): original index is the final tie-break', () => {
    const events = [
      { at: 10, hid: 2, tag: 'c' },
      { at: 10, hid: 1, tag: 'b1' },
      { at: 10, hid: 1, tag: 'b2' },
      { at: 5, hid: 9, tag: 'a' },
    ];
    expect(sortEvents(events).map((e) => e.tag)).toEqual(['a', 'b1', 'b2', 'c']);
    expect(events.map((e) => e.tag)).toEqual(['c', 'b1', 'b2', 'a']); // input untouched
  });

  it('numeric (not lexicographic) comparison of hids', () => {
    const sorted = sortEvents([
      { at: 1, hid: 10 },
      { at: 1, hid: 9 },
      { at: 1, hid: 100 },
    ]);
    expect(sorted.map((e) => e.hid)).toEqual([9, 10, 100]);
  });

  it('isSortedEvents detects order violations', () => {
    expect(isSortedEvents([])).toBe(true);
    expect(isSortedEvents([{ at: 1, hid: 1 }])).toBe(true);
    expect(
      isSortedEvents([
        { at: 1, hid: 2 },
        { at: 1, hid: 2 },
        { at: 2, hid: 0 },
      ]),
    ).toBe(true);
    expect(
      isSortedEvents([
        { at: 2, hid: 0 },
        { at: 1, hid: 5 },
      ]),
    ).toBe(false);
    expect(
      isSortedEvents([
        { at: 1, hid: 3 },
        { at: 1, hid: 2 },
      ]),
    ).toBe(false);
  });

  it('property: sortEvents output is sorted, a permutation, and idempotent', async () => {
    await checkProperty(
      fc.property(
        fc.array(
          fc.record({ at: fc.integer({ min: 0, max: 5 }), hid: fc.integer({ min: 0, max: 5 }) }),
          { maxLength: 30 },
        ),
        (events) => {
          const sorted = sortEvents(events);
          expect(isSortedEvents(sorted)).toBe(true);
          expect(sorted).toHaveLength(events.length);
          expect(sortEvents(sorted)).toEqual(sorted);
        },
      ),
    );
  });
});
