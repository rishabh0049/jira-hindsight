/**
 * Normalised view of `view.getContext()` (the Forge iframe context), cached for the page lifetime.
 * Never rejects: failures resolve to `null` (and are NOT cached, so a retry can succeed).
 */
import { view } from '@forge/bridge';
import { ISSUE_KEY_RE, PROJECT_KEY_RE } from '@shared/vocab';
import { log } from './log';

export type SurfaceType = 'project' | 'guard';

export interface ForgeContextInfo {
  /** Surface implied by `extension.type` (`null` for unknown module types). */
  surface: SurfaceType | null;
  moduleType: string | null;
  projectKey: string | null;
  issueKey: string | null;
  locale: string;
  timeZone: string;
}

export const DEFAULT_LOCALE = 'en-US';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** `en_US` -> `en-US`; anything `Intl` cannot canonicalise falls back to the default. */
export function normaliseLocale(value: unknown): string {
  const raw = str(value);
  if (raw === null) return browserLocale();
  try {
    return Intl.getCanonicalLocales(raw.replace(/_/g, '-'))[0] ?? DEFAULT_LOCALE;
  } catch {
    return browserLocale();
  }
}

function browserLocale(): string {
  const nav = typeof navigator === 'undefined' ? undefined : navigator.language;
  try {
    return nav ? (Intl.getCanonicalLocales(nav)[0] ?? DEFAULT_LOCALE) : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

/** Returns a valid IANA time zone, or the browser's own when the context value is missing/invalid. */
export function normaliseTimeZone(value: unknown): string {
  const raw = str(value);
  if (raw !== null) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: raw });
      return raw;
    } catch {
      /* fall through to the browser time zone */
    }
  }
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
}

export function parseContext(raw: unknown): ForgeContextInfo {
  const ctx = isRecord(raw) ? raw : {};
  const extension = isRecord(ctx.extension) ? ctx.extension : {};
  const moduleType = str(extension.type);
  const project = isRecord(extension.project) ? extension.project : {};
  const issue = isRecord(extension.issue) ? extension.issue : {};

  const issueKeyRaw = str(issue.key);
  const issueKey = issueKeyRaw !== null && ISSUE_KEY_RE.test(issueKeyRaw) ? issueKeyRaw : null;
  let projectKey = str(project.key);
  if (projectKey !== null && !PROJECT_KEY_RE.test(projectKey)) projectKey = null;
  if (projectKey === null && issueKey !== null)
    projectKey = issueKey.slice(0, issueKey.lastIndexOf('-'));

  let surface: SurfaceType | null = null;
  if (moduleType === 'jira:projectPage') surface = 'project';
  else if (moduleType === 'jira:issuePanel') surface = 'guard';

  return {
    surface,
    moduleType,
    projectKey,
    issueKey,
    locale: normaliseLocale(ctx.locale),
    timeZone: normaliseTimeZone(ctx.timezone),
  };
}

let cached: Promise<ForgeContextInfo | null> | null = null;
let resolved: ForgeContextInfo | null = null;

/** The context once it has been read, synchronously (null before that). Lets first paint use the right locale. */
export function peekForgeContext(): ForgeContextInfo | null {
  return resolved;
}

export function getForgeContext(): Promise<ForgeContextInfo | null> {
  cached ??= (async (): Promise<ForgeContextInfo | null> => {
    try {
      resolved = parseContext(await view.getContext());
      return resolved;
    } catch {
      log.warn('[forgeContext.getForgeContext] view.getContext() failed');
      cached = null;
      return null;
    }
  })();
  return cached;
}

/** Forgets the cached context (tests, and the issue panel when Jira reports that the issue view changed). */
export function resetForgeContextCache(): void {
  cached = null;
  resolved = null;
}
