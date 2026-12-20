import { describe, expect, it } from 'vitest';
import { buildFieldMap } from '@/core/changelog';
import type { RawFieldMeta } from '@/core/raw';

const f = (id: string, name: string, extra: Partial<RawFieldMeta> = {}): RawFieldMeta => ({
  id,
  name,
  custom: id.startsWith('customfield_'),
  ...extra,
});

describe('buildFieldMap (EC-14, EC-15)', () => {
  it('finds AC, story points, flagged and epic link by name / schema', () => {
    const map = buildFieldMap([
      f('summary', 'Summary'),
      f('customfield_10050', 'Acceptance Criteria'),
      f('customfield_10016', 'Story Points', { schema: { type: 'number' } }),
      f('customfield_10021', 'Flagged', {
        schema: {
          type: 'array',
          custom: 'com.atlassian.jira.plugin.system.customfieldtypes:multicheckboxes',
        },
      }),
      f('customfield_10014', 'Epic Link', {
        schema: { type: 'any', custom: 'com.pyxis.greenhopper.jira:gh-epic-link' },
      }),
    ]);
    expect(map).toEqual({
      acFieldId: 'customfield_10050',
      estimateFieldIds: ['customfield_10016'],
      flaggedFieldId: 'customfield_10021',
      epicLinkFieldId: 'customfield_10014',
    });
  });

  it('returns a minimal map (no optional keys at all) when nothing is found', () => {
    const map = buildFieldMap([f('summary', 'Summary'), f('description', 'Description')]);
    expect(map).toEqual({ estimateFieldIds: [] });
    expect(Object.keys(map)).toEqual(['estimateFieldIds']);
    expect(buildFieldMap([])).toEqual({ estimateFieldIds: [] });
  });

  it('recognises the estimate name variants and requires numeric schemas', () => {
    const map = buildFieldMap([
      f('customfield_10016', 'Story point estimate', { schema: { type: 'number' } }),
      f('customfield_10020', 'Story Points'), // no schema → accepted
      f('customfield_10030', 'story points', { schema: { type: 'string' } }), // wrong type → rejected
      f('customfield_10040', 'Original story points', { schema: { type: 'number' } }),
      f('customfield_10041', 'Story Points Remaining', { schema: { type: 'number' } }), // look-alike, not an estimate
    ]);
    expect(map.estimateFieldIds).toEqual([
      'customfield_10016',
      'customfield_10020',
      'customfield_10040',
    ]);
  });

  it('ignores look-alike NON-custom fields (system field named like a custom one)', () => {
    const map = buildFieldMap([
      { id: 'flagged', name: 'Flagged', custom: false },
      { id: 'acceptance', name: 'Acceptance Criteria', custom: false },
    ]);
    expect(map).toEqual({ estimateFieldIds: [] });
  });

  it('matches AC name variants and normalises case/unicode/whitespace', () => {
    expect(
      buildFieldMap([f('customfield_1', '  ＡＣＣＥＰＴＡＮＣＥ   Criteria ')]).acFieldId,
    ).toBe('customfield_1');
    expect(buildFieldMap([f('customfield_2', 'Acceptance criterion')]).acFieldId).toBe(
      'customfield_2',
    );
    expect(buildFieldMap([f('customfield_3', 'Acceptance Criteria (BDD)')]).acFieldId).toBe(
      'customfield_3',
    );
    expect(buildFieldMap([f('customfield_4', 'Acceptable losses')]).acFieldId).toBeUndefined();
  });

  it('picks the lowest NUMERIC custom field id deterministically when several candidates exist', () => {
    const a = buildFieldMap([
      f('customfield_10050', 'Acceptance Criteria'),
      f('customfield_9', 'Acceptance Criteria'),
      f('customfield_100', 'Acceptance Criteria'),
    ]);
    expect(a.acFieldId).toBe('customfield_9');
    const reversed = buildFieldMap([
      f('customfield_100', 'Acceptance Criteria'),
      f('customfield_9', 'Acceptance Criteria'),
      f('customfield_10050', 'Acceptance Criteria'),
    ]);
    expect(reversed).toEqual(a);
    const e = buildFieldMap([
      f('customfield_10200', 'Story Points'),
      f('customfield_10016', 'Story Points'),
      f('customfield_2', 'Story Points'),
    ]);
    expect(e.estimateFieldIds).toEqual(['customfield_2', 'customfield_10016', 'customfield_10200']);
  });

  it('orders non-numeric candidate ids after numeric ones and lexically among themselves', () => {
    const map = buildFieldMap([
      { id: 'zeta', name: 'Flagged', custom: true },
      { id: 'customfield_7', name: 'Flagged', custom: true },
      { id: 'alpha', name: 'Flagged', custom: true },
    ]);
    expect(map.flaggedFieldId).toBe('customfield_7');
    const lexical = buildFieldMap([
      { id: 'zeta', name: 'Flagged', custom: true },
      { id: 'alpha', name: 'Flagged', custom: true },
      { id: 'alpha', name: 'Flagged', custom: true },
    ]);
    expect(lexical.flaggedFieldId).toBe('alpha');
  });

  it('equal numeric ids with different spellings fall back to a lexical, stable choice', () => {
    const a = buildFieldMap([f('customfield_07', 'Flagged'), f('customfield_7', 'Flagged')]);
    const b = buildFieldMap([f('customfield_7', 'Flagged'), f('customfield_07', 'Flagged')]);
    expect(a.flaggedFieldId).toBe('customfield_07');
    expect(b).toEqual(a);
  });

  it('detects the epic link by schema even when the field was renamed', () => {
    const map = buildFieldMap([
      f('customfield_10014', 'Epic', {
        schema: { custom: 'com.pyxis.greenhopper.jira:gh-epic-link' },
      }),
    ]);
    expect(map.epicLinkFieldId).toBe('customfield_10014');
  });

  it('is total on junk input (never throws)', () => {
    const junk = [
      null,
      undefined,
      42,
      'x',
      {},
      { id: 5, name: 'Flagged' },
      { id: '  ', name: 'Flagged' },
      { id: 'customfield_1' },
      { id: 'customfield_2', name: 7 },
      [],
    ] as unknown as RawFieldMeta[];
    expect(() => buildFieldMap(junk)).not.toThrow();
    expect(buildFieldMap(junk)).toEqual({ estimateFieldIds: [] });
    expect(buildFieldMap(null as unknown as RawFieldMeta[])).toEqual({ estimateFieldIds: [] });
    expect(buildFieldMap('nope' as unknown as RawFieldMeta[])).toEqual({ estimateFieldIds: [] });
  });

  it('treats ids that start with customfield_ as custom even when `custom` is absent', () => {
    const map = buildFieldMap([{ id: 'customfield_10021', name: 'Flagged' }]);
    expect(map.flaggedFieldId).toBe('customfield_10021');
  });
});
