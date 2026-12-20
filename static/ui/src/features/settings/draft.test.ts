import { describe, expect, it } from 'vitest';
import { settingsFixture } from '../../../tests/mocks/fixtures';
import { applyStageChoice } from './StageMapping';
import { formatDuration } from './OperationsPanel';
import {
  draftFromSettings,
  entryValidator,
  fieldMessage,
  isDirty,
  serverFieldErrors,
  validateDraft,
} from './draft';
import { clearStoredDraft, getStoredDraft, storeDraft } from './draftStore';

const base = draftFromSettings(settingsFixture());

describe('validateDraft (same schema as the server)', () => {
  it('accepts the fixture settings and returns the parsed input', () => {
    const r = validateDraft(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.input.windowHours).toBe(72);
  });

  it.each([
    ['windowHours', { windowHours: 0 }],
    ['windowHours', { windowHours: 337 }],
    ['windowHours', { windowHours: 1.5 }],
    ['windowHours', { windowHours: null }],
    ['lossThreshold', { lossThreshold: 4 }],
    ['lossThreshold', { lossThreshold: 61 }],
    ['lookbackDays', { lookbackDays: 13 }],
    ['lookbackDays', { lookbackDays: 366 }],
    ['issueTypes', { issueTypes: Array.from({ length: 31 }, (_, i) => `T${i}`) }],
    ['agentAccountIds', { agentAccountIds: ['bad id!'] }],
    [
      'agentAccountIds',
      { agentAccountIds: Array.from({ length: 21 }, (_, i) => `acct-${1000 + i}`) },
    ],
    ['extraLexicon', { extraLexicon: ['x'] }],
    ['extraLexicon', { extraLexicon: ['a.*b'] }],
    ['statusOverrides', { statusOverrides: { abc: 'build' as const } }],
  ] as const)('rejects an invalid %s', (field, patch) => {
    const r = validateDraft({ ...base, ...(patch as Partial<typeof base>) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[field]).toBe(fieldMessage(field));
  });

  it('too many status overrides is reported on the mapping', () => {
    const overrides = Object.fromEntries(
      Array.from({ length: 201 }, (_, i) => [String(1000 + i), 'build' as const]),
    );
    const r = validateDraft({ ...base, statusOverrides: overrides });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.statusOverrides).toMatch(/at most 200/);
  });

  it('field messages carry the ranges from the contract', () => {
    expect(fieldMessage('windowHours')).toBe('Enter a whole number from 1 to 336.');
    expect(fieldMessage('lossThreshold')).toBe('Enter a whole number from 5 to 60.');
    expect(fieldMessage('lookbackDays')).toBe('Enter a whole number from 14 to 365.');
    expect(fieldMessage('sampleMode')).toMatch(/on or off/);
  });
});

describe('entryValidator', () => {
  it('checks entries with the schema element for each list', () => {
    const agent = entryValidator('agentAccountIds');
    expect(agent('5b10ac8d82e05b22cc7d4ef5')).toBeNull();
    expect(agent('no')).toMatch(/valid account ID/);
    expect(agent('has space')).not.toBeNull();
    const lexicon = entryValidator('extraLexicon');
    expect(lexicon('handoff note')).toBeNull();
    expect(lexicon('a')).not.toBeNull();
    expect(lexicon('x+y')).not.toBeNull();
    const types = entryValidator('issueTypes');
    expect(types('Story')).toBeNull();
    expect(types('x'.repeat(61))).toMatch(/1–60/);
  });
});

describe('isDirty / drafts', () => {
  it('is order-insensitive for overrides and detects changes', () => {
    const a = { ...base, statusOverrides: { '1': 'build' as const, '2': 'review' as const } };
    const b = { ...base, statusOverrides: { '2': 'review' as const, '1': 'build' as const } };
    expect(isDirty(a, b)).toBe(false);
    expect(isDirty({ ...a, sampleMode: true }, b)).toBe(true);
    expect(isDirty({ ...a, issueTypes: [...a.issueTypes, 'Epic'] }, b)).toBe(true);
  });

  it('stores one draft per project and clears it', () => {
    clearStoredDraft();
    storeDraft('PROJ', { baseVersion: 7, draft: base });
    expect(getStoredDraft('PROJ')?.baseVersion).toBe(7);
    clearStoredDraft('PROJ');
    expect(getStoredDraft('PROJ')).toBeUndefined();
  });
});

describe('serverFieldErrors', () => {
  it('extracts the rejected fields from VALIDATION details', () => {
    expect(serverFieldErrors({ fieldErrors: { windowHours: ['x'], bogus: ['y'] } })).toEqual([
      'windowHours',
    ]);
    expect(serverFieldErrors(undefined)).toEqual([]);
    expect(serverFieldErrors({ fieldErrors: 'nope' })).toEqual([]);
  });
});

describe('applyStageChoice', () => {
  const row = { id: '10042', stage: 'build' as const };
  it('adds an override when the stage differs from the resolved one', () => {
    expect(applyStageChoice({}, {}, row, 'review')).toEqual({ '10042': 'review' });
  });
  it('drops the override when the user picks the resolved stage again', () => {
    expect(applyStageChoice({ '10042': 'review' }, {}, row, 'build')).toEqual({});
  });
  it('keeps an explicit override when one was already saved for that status', () => {
    expect(applyStageChoice({}, { '10042': 'build' }, row, 'build')).toEqual({ '10042': 'build' });
  });
});

describe('formatDuration', () => {
  const f = { number: (n: number) => String(n) };
  it('renders seconds, minutes and hours', () => {
    expect(formatDuration(45_000, f)).toBe('45 s');
    expect(formatDuration(214_000, f)).toBe('3 min 34 s');
    expect(formatDuration(3_900_000, f)).toBe('1 h 5 min');
    expect(formatDuration(-5, f)).toBe('0 s');
  });
});
