import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkProperty } from '@tests/support/prop';
import { jiraTime, T0 } from '@tests/support/builders';
import { parseJiraTimestamp } from '@/core/changelog';

const BASE = Date.UTC(2026, 0, 5, 10, 15, 30, 123);

describe('parseJiraTimestamp', () => {
  it('parses the Jira offset-without-colon form with milliseconds', () => {
    expect(parseJiraTimestamp('2026-01-05T10:15:30.123+0000')).toBe(BASE);
  });

  it.each([
    ['2026-01-05T10:15:30.123Z'],
    ['2026-01-05T10:15:30.123z'],
    ['2026-01-05T10:15:30.123+00:00'],
    ['2026-01-05T10:15:30.123-0000'],
    ['2026-01-05T15:45:30.123+05:30'], // IST
    ['2026-01-05T15:45:30.123+0530'],
    ['2026-01-05T12:15:30.123+02'],
    ['2026-01-05T04:15:30.123-0600'],
    ['2026-01-04T22:00:30.123-12:15'], // crosses midnight
  ])('parses %s to the same instant', (input) => {
    expect(parseJiraTimestamp(input)).toBe(BASE);
  });

  it('allows missing milliseconds / seconds, a space separator, comma decimals and longer fractions', () => {
    expect(parseJiraTimestamp('2026-01-05T10:15:30+0000')).toBe(Date.UTC(2026, 0, 5, 10, 15, 30));
    expect(parseJiraTimestamp('2026-01-05T10:15Z')).toBe(Date.UTC(2026, 0, 5, 10, 15, 0));
    expect(parseJiraTimestamp('2026-01-05 10:15:30.5Z')).toBe(
      Date.UTC(2026, 0, 5, 10, 15, 30, 500),
    );
    expect(parseJiraTimestamp('2026-01-05T10:15:30,25Z')).toBe(
      Date.UTC(2026, 0, 5, 10, 15, 30, 250),
    );
    expect(parseJiraTimestamp('2026-01-05T10:15:30.123456789Z')).toBe(BASE); // sub-ms digits truncated
    expect(parseJiraTimestamp('  2026-01-05T10:15:30.123Z  ')).toBe(BASE);
  });

  it('treats a timestamp without any offset as UTC', () => {
    expect(parseJiraTimestamp('2026-01-05T10:15:30.123')).toBe(BASE);
  });

  it('handles day/month/leap-year boundaries', () => {
    expect(parseJiraTimestamp('2024-02-29T00:00:00Z')).toBe(Date.UTC(2024, 1, 29));
    expect(parseJiraTimestamp('2000-02-29T00:00:00Z')).toBe(Date.UTC(2000, 1, 29));
    expect(parseJiraTimestamp('2026-12-31T23:59:59.999Z')).toBe(
      Date.UTC(2026, 11, 31, 23, 59, 59, 999),
    );
    expect(parseJiraTimestamp('2026-04-30T00:00:00Z')).toBe(Date.UTC(2026, 3, 30));
    expect(parseJiraTimestamp('2026-03-08T02:30:00-0500')).toBe(Date.UTC(2026, 2, 8, 7, 30)); // US DST gap day: pure arithmetic
  });

  it.each([
    '',
    '   ',
    'not a date',
    '2026-01-05',
    '2026-01-05T10',
    '2026-13-05T10:15:30Z', // month 13
    '2026-00-05T10:15:30Z',
    '2026-02-30T10:15:30Z', // Feb 30
    '2025-02-29T10:15:30Z', // not a leap year
    '1900-02-29T10:15:30Z',
    '2026-04-31T10:15:30Z',
    '2026-01-00T10:15:30Z',
    '2026-01-05T24:00:00Z',
    '2026-01-05T10:60:00Z',
    '2026-01-05T10:15:60Z',
    '2026-01-05T10:15:30+25:00',
    '2026-01-05T10:15:30+05:60',
    '1969-12-31T23:59:59Z', // before the epoch
    '2026-01-05T10:15:30.123+00:00 junk',
    '2026-01-05T10:15:30.Z',
    '26-01-05T10:15:30Z',
    '2026-01-05T10:15:30.1234567890Z', // >9 fractional digits
  ])('rejects %j', (input) => {
    expect(parseJiraTimestamp(input)).toBeNull();
  });

  it('rejects non-strings', () => {
    for (const v of [null, undefined, 0, 1_700_000_000_000, {}, [], true]) {
      expect(parseJiraTimestamp(v as string)).toBeNull();
    }
  });

  it('round-trips with the test formatter for arbitrary instants and offsets', async () => {
    await checkProperty(
      fc.property(
        fc.integer({ min: Date.UTC(1990, 0, 1), max: Date.UTC(2100, 0, 1) }),
        fc.constantFrom('+0000', '+0530', '-0800', '+1400', '-1200', '+0545'),
        (ms, offset) => {
          expect(parseJiraTimestamp(jiraTime(ms, offset))).toBe(ms);
        },
      ),
    );
  });

  it('is total on arbitrary strings', async () => {
    await checkProperty(
      fc.property(fc.string({ maxLength: 40 }), (s) => {
        const r = parseJiraTimestamp(s);
        expect(r === null || Number.isInteger(r)).toBe(true);
      }),
    );
  });

  it('fixture base time is the documented Monday', () => {
    expect(new Date(T0).getUTCDay()).toBe(1);
  });
});
