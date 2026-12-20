import { describe, expect, it } from 'vitest';
import { edgeDetailFixture } from '../../../tests/mocks/fixtures';
import {
  edgeTitle,
  orderItems,
  PROJECT_PAGE_MODULE_KEY,
  projectPageLocation,
  sampleBriefFromEdge,
  splitEmphasis,
} from './guardModel';

describe('projectPageLocation', () => {
  it('is a Forge router module location for the validated project key', () => {
    expect(projectPageLocation('PROJ')).toEqual({
      target: 'module',
      moduleKey: PROJECT_PAGE_MODULE_KEY,
      projectKey: 'PROJ',
    });
  });
  it.each(['proj', 'proj/../x', 'PROJ"; alert(1)', '', 'A', 'TOOLONGPROJECT1', 'PROJ-1', '<b>'])(
    'rejects the invalid project key %j',
    (key) => {
      expect(projectPageLocation(key)).toBeNull();
    },
  );
});

describe('helpers', () => {
  it('orderItems puts missing first, then present, then unknown, stably', () => {
    const mk = (
      feature: 'estimate' | 'labels' | 'component' | 'attachment',
      present: boolean | null,
    ) => ({
      feature,
      label: feature,
      present,
      evidence: '',
    });
    const out = orderItems([
      mk('estimate', true),
      mk('labels', null),
      mk('component', false),
      mk('attachment', false),
    ]);
    expect(out.map((i) => i.feature)).toEqual(['component', 'attachment', 'estimate', 'labels']);
  });
  it('splitEmphasis marks every token occurrence and survives missing tokens', () => {
    expect(splitEmphasis('a 52% b 14% c', ['52%', '14%'])).toEqual([
      { text: 'a ', strong: false },
      { text: '52%', strong: true },
      { text: ' b ', strong: false },
      { text: '14%', strong: true },
      { text: ' c', strong: false },
    ]);
    expect(splitEmphasis('plain', ['x', ''])).toEqual([{ text: 'plain', strong: false }]);
    expect(splitEmphasis('plain', [])).toEqual([{ text: 'plain', strong: false }]);
  });
  it('sample brief uses only edge-detail numbers and carries no tier', () => {
    const d = edgeDetailFixture('build>review', 'sample');
    if (!d) throw new Error('fixture');
    const b = sampleBriefFromEdge(d);
    expect(b.tier).toBeNull();
    expect(b.edgeN).toBe(d.n);
    expect(b.estimate.missingRate).toBe(d.learned[0]?.rateMissing);
    expect(b.estimate.nMissing).toBe(d.learned[0]?.nM);
    expect(b.items[0]?.present).toBe(false);
    expect(b.commonSignals.length).toBeLessThanOrEqual(3);
    expect(edgeTitle(b)).toBe('Build → Review');
    expect(b.note).toContain('Handoff: Build → Review');
  });
  it('sample brief for a baseline edge falls back to baseline features', () => {
    const d = edgeDetailFixture('define>review', 'sample');
    if (!d) throw new Error('fixture');
    const b = sampleBriefFromEdge(d);
    expect(b.baseline).toBe(true);
    expect(b.estimate.missingRate).toBeNull();
    expect(b.items.length).toBeGreaterThan(0);
    expect(edgeTitle({ stage: null, next: null })).toBeNull();
  });
});
