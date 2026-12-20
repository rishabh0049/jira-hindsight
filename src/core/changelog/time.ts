/**
 * Jira timestamp parsing → epoch milliseconds (UTC). Pure; never throws.
 *
 * Jira REST returns `2026-01-05T10:15:30.123+0000` (an offset WITHOUT a colon — not valid ISO-8601 extended and
 * rejected by some `Date.parse` implementations), but ISO forms (`Z`, `+05:30`, `+05`), no milliseconds and a space
 * separator all occur in exports/fixtures, so all are accepted. A timestamp with no offset at all is interpreted as
 * UTC (Jira never emits one; dropping the event would lose a handoff, which is worse than a bounded time-zone error).
 *
 * Calendar validity is enforced (Feb 30, hour 24, minute 60 … ⇒ null) because `Date.UTC` would silently roll over.
 */
import type { Ms } from '../types';

// Anchored, bounded quantifiers and no nested repetition: linear time on any input.
const TIMESTAMP =
  // eslint-disable-next-line security/detect-unsafe-regex
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?\s*(?:(Z)|([+-])(\d{2})(?::?(\d{2}))?)?$/i;

const MIN_YEAR = 1970;
/** Offsets beyond ±18:00 do not exist; allow a little slack for sloppy exporters. */
const MAX_OFFSET_MINUTES = 23 * 60 + 59;

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

export function parseJiraTimestamp(s: string): Ms | null {
  if (typeof s !== 'string') return null;
  const m = TIMESTAMP.exec(s.trim());
  if (m === null) return null;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] === undefined ? 0 : Number(m[6]);
  const millis = m[7] === undefined ? 0 : Number(m[7].slice(0, 3).padEnd(3, '0'));

  if (year < MIN_YEAR || month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  let offsetMinutes = 0;
  if (m[9] !== undefined) {
    const hh = Number(m[10]);
    const mm = m[11] === undefined ? 0 : Number(m[11]);
    if (mm > 59) return null;
    offsetMinutes = hh * 60 + mm;
    if (offsetMinutes > MAX_OFFSET_MINUTES) return null;
    if (m[9] === '-') offsetMinutes = -offsetMinutes;
  }

  // All fields are range-checked above, so Date.UTC is exact (no roll-over) and always finite.
  return Date.UTC(year, month - 1, day, hour, minute, second, millis) - offsetMinutes * 60_000;
}
