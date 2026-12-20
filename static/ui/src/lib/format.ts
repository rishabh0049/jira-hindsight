/**
 * Locale-aware formatting (plan/06 §4.3, EC-86). Pure functions take an explicit `LocaleContext`
 * (defaults are safe); `useFormatters()` binds them to the Forge context locale / time zone.
 *
 * House rules: percentages have 0 decimals; a rate is NEVER shown without its sample size `n`.
 */
import { useMemo, useState, useEffect } from 'react';
import {
  DEFAULT_LOCALE,
  getForgeContext,
  normaliseLocale,
  normaliseTimeZone,
  peekForgeContext,
} from './forgeContext';

export interface LocaleContext {
  locale: string;
  timeZone: string;
}

export const FALLBACK_CONTEXT: LocaleContext = { locale: DEFAULT_LOCALE, timeZone: 'UTC' };
const DASH = '—';

function safeFormatter<T>(make: () => T, fallback: () => T): T {
  try {
    return make();
  } catch {
    return fallback();
  }
}

function numberFormat(locale: string, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  return safeFormatter(
    () => new Intl.NumberFormat(locale, options),
    () => new Intl.NumberFormat(DEFAULT_LOCALE, options),
  );
}

function dateFormat(ctx: LocaleContext, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return safeFormatter(
    () => new Intl.DateTimeFormat(ctx.locale, { ...options, timeZone: ctx.timeZone }),
    () => new Intl.DateTimeFormat(DEFAULT_LOCALE, { ...options, timeZone: 'UTC' }),
  );
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function formatNumber(value: number, ctx: LocaleContext = FALLBACK_CONTEXT): string {
  return isNum(value) ? numberFormat(ctx.locale).format(value) : DASH;
}

/** `0.523` -> `52%`. Whole percent, no decimals. Non-finite input -> an em dash. */
export function formatPercent(rate: number, ctx: LocaleContext = FALLBACK_CONTEXT): string {
  if (!isNum(rate)) return DASH;
  return numberFormat(ctx.locale, { style: 'percent', maximumFractionDigits: 0 }).format(rate);
}

/** `formatRate(0.52, 38)` -> `52% (n=38)`. There is deliberately no overload without `n`. */
export function formatRate(rate: number, n: number, ctx: LocaleContext = FALLBACK_CONTEXT): string {
  const count = isNum(n) && n >= 0 ? Math.trunc(n) : 0;
  const nText = `n=${numberFormat(ctx.locale).format(count)}`;
  return count === 0 || !isNum(rate)
    ? `${DASH} (${nText})`
    : `${formatPercent(rate, ctx)} (${nText})`;
}

/** Half-width of a confidence interval in percentage points: `[0.43, 0.61]` -> `±9 pts`. `null` -> ``. */
export function formatCi(
  ci: readonly [number, number] | null | undefined,
  ctx: LocaleContext = FALLBACK_CONTEXT,
): string {
  if (!ci || !isNum(ci[0]) || !isNum(ci[1])) return '';
  const halfPts = Math.abs(ci[1] - ci[0]) * 50;
  return `±${numberFormat(ctx.locale, { maximumFractionDigits: 0 }).format(halfPts)} pts`;
}

/** Explicit range for tooltips / screen readers: `43%–61%`. */
export function formatCiRange(
  ci: readonly [number, number] | null | undefined,
  ctx: LocaleContext = FALLBACK_CONTEXT,
): string {
  if (!ci || !isNum(ci[0]) || !isNum(ci[1])) return '';
  return `${formatPercent(ci[0], ctx)}–${formatPercent(ci[1], ctx)}`;
}

/** `52% ±9 pts (n=38)`. */
export function formatRateWithCi(
  rate: number,
  ci: readonly [number, number] | null | undefined,
  n: number,
  ctx: LocaleContext = FALLBACK_CONTEXT,
): string {
  const base = formatRate(rate, n, ctx);
  const ciText = formatCi(ci, ctx);
  if (ciText === '' || base.startsWith(DASH)) return base;
  const [pct = '', ...rest] = base.split(' (');
  return `${pct} ${ciText} (${rest.join(' (')}`;
}

export function formatDate(ms: number, ctx: LocaleContext = FALLBACK_CONTEXT): string {
  return isNum(ms) ? dateFormat(ctx, { dateStyle: 'medium' }).format(ms) : DASH;
}

export function formatDateTime(ms: number, ctx: LocaleContext = FALLBACK_CONTEXT): string {
  return isNum(ms) ? dateFormat(ctx, { dateStyle: 'medium', timeStyle: 'short' }).format(ms) : DASH;
}

const RELATIVE_UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86_400_000],
  ['month', 30 * 86_400_000],
  ['week', 7 * 86_400_000],
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
];

/** `formatRelative(then, now)` -> `3h ago` / `in 2d` (Intl, narrow style). Under a minute -> `now`. */
export function formatRelative(
  ms: number,
  now: number,
  ctx: LocaleContext = FALLBACK_CONTEXT,
): string {
  if (!isNum(ms) || !isNum(now)) return DASH;
  const rtf = safeFormatter(
    () => new Intl.RelativeTimeFormat(ctx.locale, { numeric: 'auto', style: 'narrow' }),
    () => new Intl.RelativeTimeFormat(DEFAULT_LOCALE, { numeric: 'auto', style: 'narrow' }),
  );
  const diff = ms - now;
  const abs = Math.abs(diff);
  if (abs < 60_000) return rtf.format(0, 'second');
  for (const [unit, size] of RELATIVE_UNITS) {
    if (abs >= size) return rtf.format(Math.round(diff / size), unit);
  }
  return rtf.format(0, 'second');
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** 1024-based (`1536` -> `1.5 KB`). One decimal below 10 of a unit, none above. */
export function formatBytes(bytes: number, ctx: LocaleContext = FALLBACK_CONTEXT): string {
  if (!isNum(bytes) || bytes < 0) return DASH;
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < BYTE_UNITS.length - 1) {
    value /= 1024;
    i++;
  }
  const digits = i === 0 || value >= 10 ? 0 : 1;
  const text = numberFormat(ctx.locale, { maximumFractionDigits: digits }).format(value);
  return `${text} ${BYTE_UNITS[i] ?? 'B'}`;
}

// ───────────── hooks ─────────────

/**
 * Locale + time zone from `view.getContext()` (EC-86). Starts with browser-derived defaults so first paint
 * is never blocked; updates once when the Forge context resolves. Unknown/invalid values fall back safely.
 */
export function useLocaleContext(): LocaleContext {
  const [ctx, setCtx] = useState<LocaleContext>(() => {
    // Root only renders after the context resolved, so normally this is already the Jira locale / time zone
    // (no flash of browser-formatted dates and numbers).
    const known = peekForgeContext();
    return known
      ? { locale: known.locale, timeZone: known.timeZone }
      : { locale: normaliseLocale(null), timeZone: normaliseTimeZone(null) };
  });
  useEffect(() => {
    let alive = true;
    void getForgeContext().then((info) => {
      if (alive && info) {
        setCtx((prev) =>
          prev.locale === info.locale && prev.timeZone === info.timeZone
            ? prev
            : { locale: info.locale, timeZone: info.timeZone },
        );
      }
    });
    return () => {
      alive = false;
    };
  }, []);
  return ctx;
}

export interface Formatters {
  number: (value: number) => string;
  percent: (rate: number) => string;
  rate: (rate: number, n: number) => string;
  ci: (ci: readonly [number, number] | null | undefined) => string;
  ciRange: (ci: readonly [number, number] | null | undefined) => string;
  rateWithCi: (rate: number, ci: readonly [number, number] | null | undefined, n: number) => string;
  date: (ms: number) => string;
  dateTime: (ms: number) => string;
  relative: (ms: number, now?: number) => string;
  bytes: (bytes: number) => string;
  context: LocaleContext;
}

export function createFormatters(ctx: LocaleContext): Formatters {
  return {
    number: (v) => formatNumber(v, ctx),
    percent: (r) => formatPercent(r, ctx),
    rate: (r, n) => formatRate(r, n, ctx),
    ci: (ci) => formatCi(ci, ctx),
    ciRange: (ci) => formatCiRange(ci, ctx),
    rateWithCi: (r, ci, n) => formatRateWithCi(r, ci, n, ctx),
    date: (ms) => formatDate(ms, ctx),
    dateTime: (ms) => formatDateTime(ms, ctx),
    relative: (ms, now = Date.now()) => formatRelative(ms, now, ctx),
    bytes: (b) => formatBytes(b, ctx),
    context: ctx,
  };
}

/** Formatters bound to the Forge context locale / time zone. Referentially stable per locale+tz. */
export function useFormatters(): Formatters {
  const { locale, timeZone } = useLocaleContext();
  return useMemo(() => createFormatters({ locale, timeZone }), [locale, timeZone]);
}
