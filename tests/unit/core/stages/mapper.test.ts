import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkProperty } from '@tests/support/prop';
import {
  buildExcludedResolutionSet,
  buildStageMapper,
  DEFAULT_STAGE_RULES,
  isExcludedResolution,
  mapStatusByName,
  normalizeStatusName,
} from '@/core/stages';
import { DEFAULT_EXCLUDED_RESOLUTIONS, REAL_STAGE_IDS } from '@/core/constants';
import type { RealStageId, StatusInfo } from '@/core/types';

const st = (
  id: string,
  name: string,
  category: StatusInfo['category'] = 'indeterminate',
): StatusInfo => ({
  id,
  name,
  category,
});

describe('G-ST-01 normalizeStatusName', () => {
  it('trims, lower-cases and applies NFKC', () => {
    expect(normalizeStatusName('  In Progress  ')).toBe('in progress');
    expect(normalizeStatusName('Ｄone')).toBe('done'); // full-width D
    expect(normalizeStatusName('Ｒｅａｄｙ\u3000ｆｏｒ\u00a0QA')).toBe('ready for qa'); // ideographic + nbsp spaces
    expect(normalizeStatusName('İ')).toBe('i\u0307'); // NFKC keeps the combining dot; no crash on special casing
  });

  it('is total: non-strings become the empty string', () => {
    expect(normalizeStatusName(undefined as unknown as string)).toBe('');
    expect(normalizeStatusName(42 as unknown as string)).toBe('');
  });
});

describe('G-ST-02 default rule table (plan/04 §2), in order', () => {
  const table: [string, RealStageId][] = [
    // done (anchored, exact words)
    ['Done', 'done'],
    ['Closed', 'done'],
    ['Resolved', 'done'],
    ['Complete', 'done'],
    ['Completed', 'done'],
    ['Cancelled', 'done'],
    ['Canceled', 'done'],
    ["Won't Do", 'done'],
    ['Wont do', 'done'],
    ['Rejected', 'done'],
    ['Duplicate', 'done'],
    // release
    ['Released', 'release'],
    ['Ready for Deployment', 'release'],
    ['Staging', 'release'],
    ['Ready for Prod', 'release'],
    ['Ready for Launch', 'release'],
    ['Shipping', 'release'],
    // verify
    ['Testing', 'verify'],
    ['QA', 'verify'],
    ['Ready for QA', 'verify'],
    ['In QA', 'verify'],
    ['Verification', 'verify'],
    ['Validated', 'verify'],
    ['UAT', 'verify'],
    ['Awaiting Acceptance', 'verify'],
    // review
    ['Code Review', 'review'],
    ['In Review', 'review'],
    ['PR', 'review'],
    ['Waiting on PR', 'review'],
    ['Open PR', 'review'], // rule 4 (review) wins over rule 6 (open)
    ['Peer check', 'review'],
    ['Awaiting Approval', 'review'],
    // build
    ['In Progress', 'build'],
    ['Doing', 'build'],
    ['Development', 'build'],
    ['Implementing', 'build'],
    ['Building', 'build'],
    ['Coding', 'build'],
    ['WIP', 'build'],
    ['Active', 'build'],
    // define
    ['Backlog', 'define'],
    ['To Do', 'define'],
    ['Todo', 'define'],
    ['Open', 'define'],
    ['New', 'define'],
    ['Triage', 'define'],
    ['Analysis', 'define'],
    ['Refinement', 'define'],
    ['Design', 'define'],
    ['Proposed', 'define'],
    ['Selected for Development', 'define'],
    ['Ready for Dev', 'define'],
    ['Icebox', 'define'],
    ['Reopened', 'define'],
  ];

  it.each(table)('"%s" → %s', (name, stage) => {
    expect(mapStatusByName(name)).toBe(stage);
  });

  it('Jira stock "Selected/Ready for Development" are define, not build (anchored rule ahead of the build rule)', () => {
    expect(mapStatusByName('Selected for Development')).toBe('define');
    expect(mapStatusByName('Ready for Development')).toBe('define');
    expect(mapStatusByName('Ready for Development (Sprint 5)')).toBe('define');
    expect(mapStatusByName('In Development')).toBe('build'); // other "develop" names still build
  });

  it('unmatched names return null (category fallback happens in the mapper)', () => {
    expect(mapStatusByName('Blocked')).toBeNull();
    expect(mapStatusByName('Waiting for customer')).toBeNull();
    expect(mapStatusByName('')).toBeNull();
    expect(mapStatusByName('   ')).toBeNull();
    expect(mapStatusByName(undefined as unknown as string)).toBeNull();
  });

  it('the done rule is anchored: "Done - Won\'t fix" and "Not done" are not exact done words', () => {
    expect(mapStatusByName("Done - Won't fix")).toBeNull();
    expect(mapStatusByName('Not done')).toBeNull();
  });

  it('"pr" matches only as a whole word: improvement / approach / progress / sprint do not hit the review rule', () => {
    for (const name of ['Improvement', 'Approach', 'Progress', 'Sprint', 'Proposal']) {
      expect(mapStatusByName(name)).not.toBe('review');
    }
    expect(mapStatusByName('Improvement')).toBeNull();
    expect(mapStatusByName('Approach')).toBeNull();
  });

  it('is unicode/case insensitive (full-width, mixed case, odd spacing, typographic apostrophes)', () => {
    expect(mapStatusByName('Ｄone')).toBe('done');
    expect(mapStatusByName('ＩＮ ＰＲＯＧＲＥＳＳ')).toBe('build');
    expect(mapStatusByName('  rEaDy   FoR   qa ')).toBe('verify');
    expect(mapStatusByName('Won\u2019t Do')).toBe('done'); // curly apostrophe
    expect(mapStatusByName('WON\u2018T DO')).toBe('done');
  });

  it('every default rule targets a real stage and compiles without stateful flags', () => {
    for (const r of DEFAULT_STAGE_RULES) {
      expect(REAL_STAGE_IDS).toContain(r.stage);
      expect(r.pattern.global).toBe(false);
      expect(r.pattern.sticky).toBe(false);
    }
  });

  it('property: never throws and always returns a stage or null', async () => {
    await checkProperty(
      fc.property(fc.string({ maxLength: 60 }), (name) => {
        const r = mapStatusByName(name);
        expect(r === null || (REAL_STAGE_IDS as readonly string[]).includes(r)).toBe(true);
      }),
    );
  });
});

describe('G-ST-03 buildStageMapper precedence & fallback', () => {
  const catalogue: StatusInfo[] = [
    st('1', 'Backlog', 'new'),
    st('2', 'In Progress'),
    st('3', 'Code Review'),
    st('4', 'Blocked'), // no name rule → category fallback
    st('5', 'Parked', 'new'), // no name rule → category fallback (new → define)
    st('6', 'Shipped to Customers', 'done'), // "ship" does not match "shipping" → done by category
    st('7', 'Done', 'done'),
  ];

  it('maps by name rules and marks category-fallback statuses unmapped (EC-03)', () => {
    const m = buildStageMapper(catalogue, { statusOverrides: {} });
    expect(m.resolve('1')).toBe('define');
    expect(m.resolve('2')).toBe('build');
    expect(m.resolve('3')).toBe('review');
    expect(m.resolve('4')).toBe('build'); // indeterminate → build
    expect(m.resolve('5')).toBe('define');
    expect(m.resolve('6')).toBe('done');
    expect(m.resolve('7')).toBe('done');
    expect(m.unmapped.map((s) => s.id)).toEqual(['4', '5', '6']);
    expect(m.mappings.map((x) => [x.status.id, x.stage, x.unmapped, x.overridden])).toEqual([
      ['1', 'define', false, false],
      ['2', 'build', false, false],
      ['3', 'review', false, false],
      ['4', 'build', true, false],
      ['5', 'define', true, false],
      ['6', 'done', true, false],
      ['7', 'done', false, false],
    ]);
  });

  it('statusOverrides win over name rules and category (precedence 1)', () => {
    const m = buildStageMapper(catalogue, {
      statusOverrides: { '3': 'verify', '4': 'release', '1': 'done' },
    });
    expect(m.resolve('3')).toBe('verify'); // would be review by name
    expect(m.resolve('4')).toBe('release'); // would be build by category
    expect(m.resolve('1')).toBe('done');
    expect(m.mappings.find((x) => x.status.id === '3')).toMatchObject({
      overridden: true,
      unmapped: false,
    });
    expect(m.mappings.find((x) => x.status.id === '4')).toMatchObject({
      overridden: true,
      unmapped: false,
    });
    expect(m.unmapped.map((s) => s.id)).toEqual(['5', '6']); // overridden ones are no longer unmapped
  });

  it('resolve(unknownId) → null: status absent from the catalogue and not overridden (EC-03)', () => {
    const m = buildStageMapper(catalogue, { statusOverrides: {} });
    expect(m.resolve('999')).toBeNull();
    expect(m.resolve('')).toBeNull();
    expect(m.resolve('__proto__')).toBeNull();
    expect(m.resolve('toString')).toBeNull();
  });

  it('an override for an id that is not in the catalogue still applies (deleted status in old changelogs)', () => {
    const m = buildStageMapper(catalogue, { statusOverrides: { '999': 'review' } });
    expect(m.resolve('999')).toBe('review');
    expect(m.mappings.some((x) => x.status.id === '999')).toBe(false);
  });

  it('ignores invalid override values and prototype keys instead of trusting them', () => {
    const bad = { '2': 'nonsense', toString: 'done', constructor: 'review' } as unknown as Record<
      string,
      RealStageId
    >;
    const m = buildStageMapper(catalogue, { statusOverrides: bad });
    expect(m.resolve('2')).toBe('build'); // invalid override ignored → name rule
    expect(m.mappings.find((x) => x.status.id === '2')?.overridden).toBe(false);
    expect(m.resolve('toString')).toBe('done'); // own key, valid value: honoured
    expect(m.resolve('valueOf')).toBeNull(); // inherited key, not own
    const none = buildStageMapper(
      catalogue,
      {} as { statusOverrides: Record<string, RealStageId> },
    );
    expect(none.resolve('2')).toBe('build');
  });

  it('Done-category statuses with odd names fall back to done and are reported unmapped', () => {
    const odd = [
      st('10', 'Shipped!', 'done'),
      st('11', 'Abandoned', 'done'),
      st('12', '✅', 'done'),
    ];
    const m = buildStageMapper(odd, { statusOverrides: {} });
    expect(odd.map((s) => m.resolve(s.id))).toEqual(['done', 'done', 'done']);
    expect(m.unmapped).toHaveLength(3);
  });

  it('survives junk categories at runtime (defaults to build) and duplicate catalogue ids (first wins)', () => {
    const m = buildStageMapper(
      [
        st('1', 'Mystery', 'weird' as unknown as StatusInfo['category']),
        st('1', 'Done', 'done'),
        st('2', 'toString', 'new'),
      ],
      { statusOverrides: {} },
    );
    expect(m.resolve('1')).toBe('build');
    expect(m.mappings).toHaveLength(2);
    expect(m.resolve('2')).toBe('define');
  });

  it('empty catalogue is valid', () => {
    const m = buildStageMapper([], { statusOverrides: {} });
    expect(m.mappings).toEqual([]);
    expect(m.unmapped).toEqual([]);
    expect(m.resolve('1')).toBeNull();
  });

  it('is deterministic and order-independent for distinct ids', async () => {
    await checkProperty(
      fc.property(
        fc.uniqueArray(
          fc.record({
            id: fc.string({ minLength: 1, maxLength: 4 }),
            name: fc.string({ maxLength: 20 }),
            category: fc.constantFrom('new', 'indeterminate', 'done'),
          }),
          { selector: (s) => s.id, maxLength: 12 },
        ),
        (list) => {
          const a = buildStageMapper(list, { statusOverrides: {} });
          const b = buildStageMapper([...list].reverse(), { statusOverrides: {} });
          for (const s of list) expect(a.resolve(s.id)).toBe(b.resolve(s.id));
        },
      ),
    );
  });
});

describe('G-ST-04 resolution exclusion (EC-12)', () => {
  const excluded = buildExcludedResolutionSet(DEFAULT_EXCLUDED_RESOLUTIONS);

  it('excludes the default resolutions case-insensitively', () => {
    for (const r of DEFAULT_EXCLUDED_RESOLUTIONS) {
      expect(isExcludedResolution(r, excluded)).toBe(true);
      expect(isExcludedResolution(r.toUpperCase(), excluded)).toBe(true);
      expect(isExcludedResolution(`  ${r.toLowerCase()} `, excluded)).toBe(true);
    }
    expect(isExcludedResolution('Won\u2019t Do', excluded)).toBe(true); // typographic apostrophe
    expect(isExcludedResolution('ＤＵＰＬＩＣＡＴＥ', excluded)).toBe(true); // full-width
  });

  it('does not exclude real completions or empty values', () => {
    expect(isExcludedResolution('Done', excluded)).toBe(false);
    expect(isExcludedResolution('Fixed', excluded)).toBe(false);
    expect(isExcludedResolution('', excluded)).toBe(false);
    expect(isExcludedResolution('   ', excluded)).toBe(false);
    expect(isExcludedResolution(null, excluded)).toBe(false);
    expect(isExcludedResolution(undefined, excluded)).toBe(false);
    expect(isExcludedResolution(7 as unknown as string, excluded)).toBe(false);
  });

  it('honours a configured lower-cased set verbatim (including entries that are not NFKC-normalised)', () => {
    const custom = new Set(['won\u2019t fix', 'obsolete']);
    expect(isExcludedResolution('Won\u2019t Fix', custom)).toBe(true);
    expect(isExcludedResolution('OBSOLETE', custom)).toBe(true);
    expect(isExcludedResolution('Done', custom)).toBe(false);
    expect(isExcludedResolution('Duplicate', new Set())).toBe(false);
  });

  it('buildExcludedResolutionSet drops blanks and normalises', () => {
    const set = buildExcludedResolutionSet(['  Cannot Reproduce ', '', '   ', 'REJECTED']);
    expect([...set].sort()).toEqual(['cannot reproduce', 'rejected']);
  });
});
