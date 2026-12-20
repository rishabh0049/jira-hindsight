import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { getForgeContext } from './forgeContext';
import { ensureHindsightMock } from '../../tests/mocks/bridge';
import {
  createFormatters,
  formatBytes,
  formatCi,
  formatCiRange,
  formatDate,
  formatDateTime,
  formatNumber,
  formatPercent,
  formatRate,
  formatRateWithCi,
  formatRelative,
  useFormatters,
  useLocaleContext,
} from './format';
import { normaliseLocale, normaliseTimeZone, parseContext } from './forgeContext';

const ctx = { locale: 'en-US', timeZone: 'UTC' };
const H = 3_600_000;

describe('format', () => {
  it('percent has 0 decimals', () => {
    expect(formatPercent(0.523, ctx)).toBe('52%');
    expect(formatPercent(0.005, ctx)).toBe('1%');
    expect(formatPercent(Number.NaN, ctx)).toBe('—');
  });
  it('never shows a rate without n', () => {
    expect(formatRate(0.52, 38, ctx)).toBe('52% (n=38)');
    expect(formatRate(0.5, 1204, ctx)).toBe('50% (n=1,204)');
    expect(formatRate(0.5, 0, ctx)).toBe('— (n=0)');
    expect(formatRate(Number.NaN, 12, ctx)).toBe('— (n=12)');
    expect(formatRate(0.5, -3, ctx)).toBe('— (n=0)');
  });
  it('formats CI as ± points and ranges', () => {
    expect(formatCi([0.43, 0.61], ctx)).toBe('±9 pts');
    expect(formatCi(null, ctx)).toBe('');
    expect(formatCiRange([0.43, 0.61], ctx)).toBe('43%–61%');
    expect(formatCiRange(null, ctx)).toBe('');
    expect(formatRateWithCi(0.52, [0.43, 0.61], 38, ctx)).toBe('52% ±9 pts (n=38)');
    expect(formatRateWithCi(0.52, null, 38, ctx)).toBe('52% (n=38)');
    expect(formatRateWithCi(0.52, [0.4, 0.6], 0, ctx)).toBe('— (n=0)');
  });
  it('formats dates in the given time zone (EC-86)', () => {
    const t = Date.UTC(2026, 11, 17, 23, 30);
    expect(formatDate(t, { locale: 'en-US', timeZone: 'UTC' })).toBe('Dec 17, 2026');
    expect(formatDate(t, { locale: 'en-US', timeZone: 'Asia/Kolkata' })).toBe('Dec 18, 2026');
    expect(formatDateTime(t, ctx)).toContain('11:30');
    expect(formatDate(t, { locale: 'de-DE', timeZone: 'UTC' })).toContain('2026');
    expect(formatDate(Number.NaN, ctx)).toBe('—');
    expect(formatDateTime(Number.NaN, ctx)).toBe('—');
  });
  it('falls back safely on invalid locale / time zone', () => {
    expect(formatDate(0, { locale: 'zz-invalid-@@', timeZone: 'Nope/Zone' })).toMatch(/1970/);
    expect(formatNumber(1234.5, { locale: '@@', timeZone: 'UTC' })).toBe('1,234.5');
    expect(formatNumber(Number.NaN)).toBe('—');
  });
  it('relative time', () => {
    const now = Date.UTC(2026, 11, 17, 12);
    expect(formatRelative(now - 3 * H, now, ctx)).toMatch(/3\s?h/);
    expect(formatRelative(now - 30_000, now, ctx)).toBe('now');
    expect(formatRelative(now + 2 * 86_400_000, now, ctx)).toMatch(/2/);
    expect(formatRelative(now - 400 * 86_400_000, now, ctx)).toMatch(/yr|year|1/);
    expect(formatRelative(Number.NaN, now, ctx)).toBe('—');
    expect(formatRelative(now - H, now, { locale: '@@', timeZone: 'UTC' })).toMatch(/1/);
  });
  it('bytes', () => {
    expect(formatBytes(0, ctx)).toBe('0 B');
    expect(formatBytes(1536, ctx)).toBe('1.5 KB');
    expect(formatBytes(1_572_864, ctx)).toBe('1.5 MB');
    expect(formatBytes(50 * 1024 * 1024, ctx)).toBe('50 MB');
    expect(formatBytes(-1, ctx)).toBe('—');
  });
  it('createFormatters binds the context', () => {
    const f = createFormatters(ctx);
    expect(f.percent(0.1)).toBe('10%');
    expect(f.rate(0.1, 5)).toBe('10% (n=5)');
    expect(f.ci([0.1, 0.3])).toBe('±10 pts');
    expect(f.ciRange([0.1, 0.3])).toBe('10%–30%');
    expect(f.rateWithCi(0.2, [0.1, 0.3], 5)).toBe('20% ±10 pts (n=5)');
    expect(f.number(1000)).toBe('1,000');
    expect(f.date(0)).toBe('Jan 1, 1970');
    expect(f.dateTime(0)).toContain('1970');
    expect(f.bytes(2048)).toBe('2 KB');
    expect(f.relative(0, H)).toMatch(/1/);
    expect(f.relative(Date.now())).toBe('now');
  });
});

describe('forgeContext normalisation', () => {
  it('normalises locale and time zone', () => {
    expect(normaliseLocale('en_GB')).toBe('en-GB');
    expect(normaliseLocale('')).toMatch(/^[a-z]{2,3}/i);
    expect(normaliseLocale('!!')).toMatch(/^[a-z]{2,3}/i);
    expect(normaliseTimeZone('Europe/Berlin')).toBe('Europe/Berlin');
    expect(normaliseTimeZone('Mars/Base')).toBeTypeOf('string');
    expect(normaliseTimeZone(undefined)).toBeTypeOf('string');
  });
  it('parses surfaces and keys defensively', () => {
    const p = parseContext({ extension: { type: 'jira:issuePanel', issue: { key: 'ABC-5' } } });
    expect(p).toMatchObject({ surface: 'guard', issueKey: 'ABC-5', projectKey: 'ABC' });
    expect(
      parseContext({ extension: { type: 'jira:projectPage', project: { key: 'PROJ' } } }).surface,
    ).toBe('project');
    expect(
      parseContext({
        extension: { type: 'x', project: { key: 'bad key' }, issue: { key: 'nope' } },
      }),
    ).toMatchObject({
      surface: null,
      projectKey: null,
      issueKey: null,
    });
    expect(parseContext(null).surface).toBeNull();
  });
});

describe('hooks', () => {
  it('useLocaleContext starts with defaults then adopts the Forge context', async () => {
    ensureHindsightMock().setContext({ locale: 'de_DE', timezone: 'Europe/Berlin' });
    const { result } = renderHook(() => useLocaleContext());
    expect(result.current.locale).toBeTypeOf('string');
    await waitFor(() => {
      expect(result.current).toEqual({ locale: 'de-DE', timeZone: 'Europe/Berlin' });
    });
  });
  it('once the Forge context is known, the very first render already uses its locale and time zone (no flash)', async () => {
    ensureHindsightMock().setContext({ locale: 'de_DE', timezone: 'Asia/Tokyo' });
    await getForgeContext();
    const seen: string[] = [];
    const { result } = renderHook(() => {
      const f = useFormatters();
      seen.push(`${f.number(1234.5)}|${f.context.timeZone}`);
      return f;
    });
    expect(result.current.number(1234.5)).toBe('1.234,5');
    expect(new Set(seen)).toEqual(new Set(['1.234,5|Asia/Tokyo']));
  });
  it('keeps defaults when getContext fails', async () => {
    ensureHindsightMock().setContext({ failContext: true });
    const { result } = renderHook(() => useFormatters());
    await new Promise((r) => setTimeout(r, 10));
    expect(result.current.percent(0.5)).toMatch(/50/);
  });
});
