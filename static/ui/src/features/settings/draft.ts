import type { SettingsDTO } from '@shared/defs';
import { SettingsInputSchema } from '@shared/schemas';
import type { SettingsInput } from '@shared/schemas';
import { CONSTANTS } from '@shared/vocab';
import { t } from '@ui/lib/i18n/messages';

/** The editable form state. Numbers are `null` while the field is empty / not a number. */
export interface Draft {
  windowHours: number | null;
  lossThreshold: number | null;
  lookbackDays: number | null;
  statusOverrides: SettingsInput['statusOverrides'];
  issueTypes: string[];
  agentAccountIds: string[];
  extraLexicon: string[];
  sampleMode: boolean;
}

export type FieldKey = keyof Draft;
export type FieldErrors = Partial<Record<FieldKey, string>>;

export const FIELD_KEYS: readonly FieldKey[] = [
  'windowHours',
  'lossThreshold',
  'lookbackDays',
  'statusOverrides',
  'issueTypes',
  'agentAccountIds',
  'extraLexicon',
  'sampleMode',
];

type FieldLabelKey =
  | 'settings.window.label'
  | 'settings.threshold.label'
  | 'settings.lookback.label'
  | 'settings.mapping.title'
  | 'settings.issueTypes.label'
  | 'settings.agents.label'
  | 'settings.lexicon.label'
  | 'settings.sampleMode.label';

export const FIELD_LABEL: Readonly<Record<FieldKey, FieldLabelKey>> = {
  windowHours: 'settings.window.label',
  lossThreshold: 'settings.threshold.label',
  lookbackDays: 'settings.lookback.label',
  statusOverrides: 'settings.mapping.title',
  issueTypes: 'settings.issueTypes.label',
  agentAccountIds: 'settings.agents.label',
  extraLexicon: 'settings.lexicon.label',
  sampleMode: 'settings.sampleMode.label',
};

export function draftFromSettings(s: SettingsDTO): Draft {
  return {
    windowHours: s.windowHours,
    lossThreshold: s.lossThreshold,
    lookbackDays: s.lookbackDays,
    statusOverrides: { ...s.statusOverrides },
    issueTypes: [...s.issueTypes],
    agentAccountIds: [...s.agentAccountIds],
    extraLexicon: [...s.extraLexicon],
    sampleMode: s.sampleMode,
  };
}

function canonical(d: Draft): string {
  return JSON.stringify([
    d.windowHours,
    d.lossThreshold,
    d.lookbackDays,
    Object.entries(d.statusOverrides).sort(([a], [b]) => a.localeCompare(b)),
    d.issueTypes,
    d.agentAccountIds,
    d.extraLexicon,
    d.sampleMode,
  ]);
}

export function isDirty(draft: Draft, baseline: Draft): boolean {
  return canonical(draft) !== canonical(baseline);
}

const RANGES = {
  windowHours: CONSTANTS.WINDOW_HOURS_RANGE,
  lossThreshold: CONSTANTS.LOSS_THRESHOLD_RANGE,
  lookbackDays: CONSTANTS.LOOKBACK_DAYS_RANGE,
} as const;

/** Catalog message for an invalid field (the schema decides validity; the catalog supplies the words). */
export function fieldMessage(field: FieldKey): string {
  switch (field) {
    case 'windowHours':
    case 'lossThreshold':
    case 'lookbackDays': {
      const [min, max] = RANGES[field];
      return t('settings.err.range', { min, max });
    }
    case 'issueTypes':
      return t('settings.err.issueTypes');
    case 'agentAccountIds':
      return t('settings.err.agentAccountIds');
    case 'extraLexicon':
      return t('settings.err.extraLexicon');
    case 'statusOverrides':
      return t('settings.err.statusOverrides');
    case 'sampleMode':
      return t('settings.err.sampleMode');
  }
}

/** Validates with the SAME zod schema the server uses (`SettingsInputSchema`). Pure. */
export function validateDraft(
  draft: Draft,
): { ok: true; input: SettingsInput } | { ok: false; errors: FieldErrors } {
  const parsed = SettingsInputSchema.safeParse(draft);
  if (parsed.success) return { ok: true, input: parsed.data };
  const errors: FieldErrors = {};
  for (const issue of parsed.error.issues) {
    const head = issue.path[0];
    const field = FIELD_KEYS.find((k) => k === head);
    if (field !== undefined && errors[field] === undefined) errors[field] = fieldMessage(field);
  }
  // Unknown path (e.g. a strict-object error): attribute it to the first field so the form never saves silently.
  if (Object.keys(errors).length === 0) errors.windowHours = fieldMessage('windowHours');
  return { ok: false, errors };
}

/** Per-entry validators built from the schema's own element schemas. */
export function entryValidator(
  field: 'issueTypes' | 'agentAccountIds' | 'extraLexicon',
): (value: string) => string | null {
  const element = SettingsInputSchema.shape[field].element;
  const message = {
    issueTypes: 'settings.err.issueType',
    agentAccountIds: 'settings.err.agent',
    extraLexicon: 'settings.err.lexicon',
  } as const;
  return (value) => (element.safeParse(value).success ? null : t(message[field]));
}

/** The server's `VALIDATION` details → the set of fields it rejected. */
export function serverFieldErrors(
  details: Readonly<Record<string, unknown>> | undefined,
): FieldKey[] {
  const raw = details?.fieldErrors;
  if (typeof raw !== 'object' || raw === null) return [];
  return FIELD_KEYS.filter((k) => Object.hasOwn(raw, k));
}

export const MAX_FOR = { issueTypes: 30, agentAccountIds: 20, extraLexicon: 30 } as const;
