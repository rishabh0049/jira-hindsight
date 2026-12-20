/** Jira timestamp helpers (`2026-01-05T10:15:30.123+0000`, the non-ISO offset form Jira Cloud emits). */
import type { Ms } from '@/core/types';

const pad = (n: number, width = 2): string => String(Math.abs(Math.trunc(n))).padStart(width, '0');

/**
 * Formats an instant the way Jira renders it in `created`/`updated`: local wall time of the site timezone with a
 * `+HHMM` offset and millisecond precision.
 * @example formatJiraTime(Date.UTC(2026,0,5,10,15,30,123)) // "2026-01-05T10:15:30.123+0000"
 * @example formatJiraTime(Date.UTC(2026,0,5,10,15,30,123), 330) // "2026-01-05T15:45:30.123+0530"
 */
export function formatJiraTime(ms: Ms, offsetMinutes = 0): string {
  const d = new Date(ms + offsetMinutes * 60_000);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  return (
    `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}` +
    `${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`
  );
}

/** ISO-8601 `Z` rendering (the other form the normaliser must accept). */
export function formatIsoZ(ms: Ms): string {
  return new Date(ms).toISOString();
}

/** Parses `+0000`, `+00:00` and `Z` forms; returns undefined when unparseable. */
export function parseJiraTime(value: string): Ms | undefined {
  const m =
    // eslint-disable-next-line security/detect-unsafe-regex -- fixed-shape timestamp, bounded input
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:?\d{2})$/.exec(
      value,
    );
  if (m === null) return undefined;
  const [, y, mo, d, h, mi, s, frac, zone] = m;
  const millis = frac === undefined ? 0 : Number(frac.padEnd(3, '0'));
  let offset = 0;
  if (zone !== undefined && zone !== 'Z') {
    const sign = zone.startsWith('-') ? -1 : 1;
    const digits = zone.slice(1).replace(':', '');
    offset = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
  }
  const utc = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s),
    millis,
  );
  const check = new Date(utc);
  const valid =
    !Number.isNaN(utc) &&
    check.getUTCMonth() === Number(mo) - 1 &&
    check.getUTCDate() === Number(d) &&
    check.getUTCHours() === Number(h) &&
    check.getUTCMinutes() === Number(mi) &&
    check.getUTCSeconds() === Number(s);
  return valid ? utc - offset * 60_000 : undefined;
}
