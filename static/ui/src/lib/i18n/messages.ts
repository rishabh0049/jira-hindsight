/**
 * Typed message catalog (plan/06 §4.3). ICU-free: `{name}` interpolation, plus `.one`/`.other` key pairs for
 * plurals (`tc`). Every user-visible string lives here so the UI is i18n-ready and copy is snapshot-tested.
 *
 * Composition: feature agents ONLY append to their own `features/<name>/messages.ts` and prefix every key
 * with `<name>.` (enforced by messages.test.ts, which also forbids duplicate keys across catalogs).
 */
import { ERROR_CODES } from '@shared/vocab';
import type { ErrorCode } from '@shared/vocab';
import type { AppError } from '@shared/result';
import { edgeMessages } from '../../features/edge/messages';
import { exportMessages } from '../../features/export/messages';
import { flowmapMessages } from '../../features/flowmap/messages';
import { guardMessages } from '../../features/guard/messages';
import { overviewMessages } from '../../features/overview/messages';
import { replayMessages } from '../../features/replay/messages';
import { settingsMessages } from '../../features/settings/messages';
import { trendsMessages } from '../../features/trends/messages';

export const coreMessages = {
  // ── app shell / navigation ──
  'app.name': 'Hindsight',
  'app.tagline': 'Hindsight, at the moment you need it.',
  'app.projectTitle': 'Hindsight for {project}',
  'nav.label': 'Hindsight sections',
  'nav.overview': 'Overview',
  'nav.handoffs': 'Handoffs',
  'nav.replay': 'Replay',
  'nav.trends': 'Trends',
  'nav.settings': 'Settings',
  'header.snapshot.live': 'Live · synced {ago}',
  'header.snapshot.stale': 'Stale · synced {ago}',
  'header.snapshot.sample': 'Sample data',
  'header.snapshot.none': 'Not synced yet',
  'header.sampleToggle': 'Show sample data',
  'header.syncStarted': 'Sync started. This can take a few minutes.',
  'header.syncAlreadyRunning': 'A sync is already running.',
  'header.syncFailed': 'Could not start the sync.',
  'header.syncing': 'Syncing…',
  'header.readOnly': 'View only. Project admins can sync and change settings.',

  // ── common actions ──
  'common.loading': 'Loading…',
  'common.retry': 'Try again',
  'common.reload': 'Reload page',
  'common.close': 'Close',
  'common.cancel': 'Cancel',
  'common.confirm': 'Confirm',
  'common.save': 'Save',
  'common.dismiss': 'Dismiss',
  'common.copy': 'Copy',
  'common.copied': 'Copied to clipboard.',
  'common.copyFallback':
    'Automatic copy is blocked here. Select the text below and copy it manually.',
  'common.copyFallbackLabel': 'Text to copy',
  'common.download': 'Download',
  'common.syncNow': 'Sync now',
  'common.none': 'None',
  'common.yes': 'Yes',
  'common.no': 'No',
  'common.dash': '—',

  // ── generic state copy ──
  'state.loading.label': 'Loading {what}…',
  'state.empty.title': 'Nothing to show yet',
  'state.empty.description': 'There is no data for this view yet.',
  'state.error.title': 'Something went wrong',
  'state.partial.title': 'Some data is unavailable',
  'state.partial.body': 'Some numbers may be incomplete. Try again in a few minutes.',
  'state.stale.title': 'This snapshot is out of date',
  'state.stale.body': 'The data was last synced {ago}. Sync again to refresh it.',
  'state.rateLimited.title': 'Sync paused by Jira rate limits',
  'state.rateLimited.body':
    'Hindsight resumes automatically {when}. The data you already have stays available.',
  'state.rateLimited.bodyNoTime':
    'Hindsight resumes automatically within the hour. The data you already have stays available.',
  'state.sample.title': 'Sample data',
  'state.sample.body':
    'You are looking at generated sample data. It is not your project’s history, and it is never mixed with live data.',
  'state.conflict.title': 'Settings changed elsewhere',
  'state.conflict.body':
    'Someone else saved different settings first. Reload to see the latest version, then re-apply your change.',
  'state.conflict.action': 'Reload settings',
  'state.notEnabled.title': 'Hindsight isn’t enabled for {project}',
  'state.notEnabled.bodyAdmin':
    'Enable it in Settings to start analysing handoffs, or explore sample data first.',
  'state.notEnabled.bodyMember':
    'Ask a project admin to enable it. You can explore sample data in the meantime.',
  'state.notEnabled.openSettings': 'Open Settings',
  'state.notEnabled.trySample': 'Try sample data',
  'state.notSynced.title': 'No synced data yet',
  'state.notSynced.bodyAdmin': 'Run the first sync to analyse this project’s recent handoffs.',
  'state.notSynced.bodyMember': 'A project admin needs to run the first sync.',
  'state.noRovo.title': 'Rovo isn’t available here',
  'state.noRovo.body':
    'The Hindsight agent needs Rovo, which isn’t enabled on this site. Everything else works without it.',
  'state.noAccess.title': 'You don’t have access to this project’s data',
  'state.noAccess.body': 'Hindsight only shows data for projects you can browse.',
  'state.surface.title': 'Open Hindsight from Jira',
  'state.surface.body':
    'This page is meant to be opened from a Jira project page or a work item panel.',
  'state.context.title': 'Couldn’t read the Jira context',
  'state.context.body': 'Reload the page. If it keeps happening, contact your Jira admin.',
  'state.crash.title': 'This section crashed',
  'state.crash.body': 'The rest of the app still works. Reload to try again.',
  'state.placeholder.body': 'This section is being built.',

  // ── risk tiers ──
  'tier.High': 'High risk',
  'tier.Medium': 'Medium risk',
  'tier.Low': 'Low risk',
  'tier.Baseline': 'Baseline checklist',
  'tier.None': 'No handoff ahead',

  // ── tones (screen-reader prefix for icon-only meaning) ──
  'tone.info': 'Information',
  'tone.success': 'Success',
  'tone.warning': 'Warning',
  'tone.error': 'Error',
  'tone.neutral': 'Note',

  // ── forms, tables, accessibility ──
  'form.required': 'required',
  'form.optional': 'optional',
  'form.on': 'On',
  'form.off': 'Off',
  'form.integer': 'Enter a whole number.',
  'form.number': 'Enter a number.',
  'form.range': 'Enter a number between {min} and {max}.',
  'form.min': 'Enter a number of at least {min}.',
  'form.max': 'Enter a number of at most {max}.',
  'table.empty': 'No rows to show.',
  'table.sortBy': 'Sort by {column}',
  'table.sortedAsc': 'Sorted by {column}, ascending.',
  'table.sortedDesc': 'Sorted by {column}, descending.',
  'a11y.closeDialog': 'Close dialog',
  'a11y.tooltip': 'More information',

  // ── error codes: message + the one action we offer ──
  'error.UNAUTHORIZED':
    'Your Jira session isn’t available. Sign in to Jira, then reload this page.',
  'error.FORBIDDEN': 'You don’t have permission to do that in this project.',
  'error.VALIDATION':
    'Some of the values aren’t valid. Check the highlighted fields and try again.',
  'error.NOT_FOUND': 'We couldn’t find what you asked for. It may have been moved or deleted.',
  'error.NOT_SYNCED': 'This project hasn’t been synced yet, so there is nothing to show.',
  'error.CONFLICT': 'This was changed by someone else. Reload to see the latest version.',
  'error.ALREADY_RUNNING': 'A sync is already running for this project.',
  'error.RATE_LIMITED': 'Jira is rate limiting requests. Wait a moment and try again.',
  'error.UPSTREAM': 'We couldn’t reach Jira or Hindsight. Check your connection and try again.',
  'error.STORAGE_LIMIT': 'Hindsight has reached its storage limit for this site.',
  'error.STALE_SNAPSHOT_RETRY': 'The data was just updated. Try again to load the latest.',
  'error.CORRUPT_BLOCK': 'Part of the stored data couldn’t be read. Run a sync to rebuild it.',
  'error.PROJECT_INACCESSIBLE': 'Hindsight can’t read this project. Check its permissions in Jira.',
  'error.CONCURRENT_PUBLISH': 'Another update is in progress. Try again in a moment.',
  'error.PARTIAL': 'Only part of the data could be loaded. Try again to load the rest.',
  'error.INTERNAL': 'Something went wrong on our side. Try again.',
  'error.RATE_LIMITED.wait': 'Jira is rate limiting requests. Try again in {seconds} s.',
  'errorAction.retry': 'Try again',
  'errorAction.sync': 'Sync now',
  'errorAction.signin': 'Reload page',
} as const;

export const messages = {
  ...coreMessages,
  ...overviewMessages,
  ...flowmapMessages,
  ...edgeMessages,
  ...exportMessages,
  ...settingsMessages,
  ...guardMessages,
  ...trendsMessages,
  ...replayMessages,
} as const;

export type Messages = typeof messages;
export type MessageKey = keyof Messages;

// ───────────── typed interpolation ─────────────

type ParamNames<S extends string> = S extends `${string}{${infer P}}${infer Rest}`
  ? P | ParamNames<Rest>
  : never;
export type MessageParams<K extends MessageKey> = [ParamNames<Messages[K]>] extends [never]
  ? undefined
  : Record<ParamNames<Messages[K]>, string | number>;

type TArgs<K extends MessageKey> =
  MessageParams<K> extends undefined ? [params?: undefined] : [params: MessageParams<K>];

function interpolate(
  template: string,
  params: Readonly<Record<string, string | number>> | undefined,
): string {
  if (params === undefined) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/** `t('state.notEnabled.title', { project: 'PROJ' })`. Missing params are left as `{name}` (never throws). */
export function t<K extends MessageKey>(key: K, ...args: TArgs<K>): string {
  const template: string = messages[key];
  return interpolate(template, args[0]);
}

/** Keys that have both `<base>.one` and `<base>.other` variants. */
export type PluralBase = {
  [K in MessageKey]: K extends `${infer B}.one`
    ? `${B}.other` extends MessageKey
      ? B
      : never
    : never;
}[MessageKey];

/** Plural-aware lookup (`count` is injected as `{count}`): `tc('guard.items', 3)`. */
export function tc(
  base: PluralBase,
  count: number,
  params?: Readonly<Record<string, string | number>>,
  locale = 'en',
): string {
  let category: Intl.LDMLPluralRule = 'other';
  try {
    category = new Intl.PluralRules(locale).select(count);
  } catch {
    /* default to "other" */
  }
  const stem: string = base;
  const key = (category === 'one' ? `${stem}.one` : `${stem}.other`) as MessageKey;
  return interpolate(messages[key], { ...params, count });
}

// ───────────── error code -> copy + action ─────────────

export type ErrorAction = 'retry' | 'sync' | 'signin' | 'none';

export const ERROR_ACTIONS: Readonly<Record<ErrorCode, ErrorAction>> = {
  UNAUTHORIZED: 'signin',
  FORBIDDEN: 'none',
  VALIDATION: 'none',
  NOT_FOUND: 'none',
  NOT_SYNCED: 'sync',
  CONFLICT: 'retry',
  ALREADY_RUNNING: 'none',
  RATE_LIMITED: 'retry',
  UPSTREAM: 'retry',
  STORAGE_LIMIT: 'none',
  STALE_SNAPSHOT_RETRY: 'retry',
  CORRUPT_BLOCK: 'sync',
  PROJECT_INACCESSIBLE: 'none',
  CONCURRENT_PUBLISH: 'retry',
  PARTIAL: 'retry',
  INTERNAL: 'retry',
};

export interface ErrorCopy {
  message: string;
  action: ErrorAction;
}

/** The i18n copy for an error code. Server-provided `error.message` is intentionally NOT shown. */
export function errorCopy(code: ErrorCode): ErrorCopy {
  return { message: messages[`error.${code}`], action: ERROR_ACTIONS[code] };
}

/** Like `errorCopy` but uses the retry-after hint for rate limits ("Try again in 12 s."). */
export function errorCopyFor(error: Pick<AppError, 'code' | 'details'>): ErrorCopy {
  const base = errorCopy(error.code);
  if (error.code === 'RATE_LIMITED') {
    const secs = error.details?.retryAfterSec;
    if (typeof secs === 'number' && Number.isFinite(secs) && secs > 0) {
      return { ...base, message: t('error.RATE_LIMITED.wait', { seconds: Math.ceil(secs) }) };
    }
  }
  return base;
}

export const ERROR_ACTION_LABEL = {
  retry: 'errorAction.retry',
  sync: 'errorAction.sync',
  signin: 'errorAction.signin',
} as const satisfies Record<Exclude<ErrorAction, 'none'>, MessageKey>;

/** Exhaustiveness guard: adding an ErrorCode without copy fails typecheck AND this runtime check in tests. */
export const ALL_ERROR_CODES: readonly ErrorCode[] = ERROR_CODES;
