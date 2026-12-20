import { describe, expect, it } from 'vitest';
import { buildGuardDigest, buildReplayDigest } from '@/core/aggregate/digest';
import { compareInstances } from '@/core/aggregate/util';
import { buildFieldMap } from '@/core/changelog';
import { corrupt } from '@/core/codec/errors';
import { DAY_MS } from '@/core/constants';
import { asIssueId } from '@/core/types';
import type { RawFieldMeta } from '@/core/raw';
import { computeAggregates } from '@/core/aggregate';
import {
  edgeBatch,
  instanceFactory,
  LOOKBACK_DAYS,
  LOSS_THRESHOLD,
  NOW,
  WINDOW_MS,
} from '@tests/support/instanceBuilders';

describe('compareInstances — total order (issue id, at, from, to)', () => {
  const base = { issueId: '7', at: 5, from: 'build', to: 'review' } as const;
  type Key = Parameters<typeof compareInstances>[0];
  const k = (over: Partial<Key>): Key => ({ ...base, ...over }) as Key;

  it('orders by issue id numerically (shorter id first), then at, then from, then to', () => {
    expect(
      compareInstances(k({ issueId: asIssueId('9') }), k({ issueId: asIssueId('10') })),
    ).toBeLessThan(0);
    expect(
      compareInstances(k({ issueId: asIssueId('10') }), k({ issueId: asIssueId('9') })),
    ).toBeGreaterThan(0);
    expect(compareInstances(k({ at: 4 }), k({ at: 5 }))).toBeLessThan(0);
    expect(compareInstances(k({ from: 'build' }), k({ from: 'define' }))).toBeLessThan(0);
    expect(compareInstances(k({ from: 'define' }), k({ from: 'build' }))).toBeGreaterThan(0);
    expect(compareInstances(k({ to: 'review' }), k({ to: 'verify' }))).toBeLessThan(0);
    expect(compareInstances(k({ to: 'verify' }), k({ to: 'review' }))).toBeGreaterThan(0);
    expect(compareInstances(k({}), k({}))).toBe(0);
  });
});

describe('corrupt()', () => {
  it('is a CORRUPT_BLOCK failure whose only detail is the fixed reason token', () => {
    const r = corrupt('checksum mismatch');
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error.code).toBe('CORRUPT_BLOCK');
    expect(r.error.message).toBe('Stored block is corrupt or unreadable');
    expect(r.error.details).toEqual({ reason: 'checksum mismatch' });
  });
});

describe('digests', () => {
  const p = {
    now: NOW,
    windowMs: WINDOW_MS,
    lossThreshold: LOSS_THRESHOLD,
    lookbackDays: LOOKBACK_DAYS,
    installAt: null,
  };

  it('the guard digest lists edges in id order whatever order the aggregate had them in', () => {
    const f = instanceFactory();
    const { agg } = computeAggregates(
      [
        ...edgeBatch(f, 'verify>release', 16, 2),
        ...edgeBatch(f, 'define>build', 16, 2),
        ...edgeBatch(f, 'build>review', 16, 2),
      ],
      p,
    );
    const want = ['build>review', 'define>build', 'verify>release'];
    expect(Object.keys(buildGuardDigest([...agg.edges].reverse(), NOW).edges)).toEqual(want);
    expect(Object.keys(buildGuardDigest(agg.edges, NOW).edges)).toEqual(want);
  });

  it('the replay digest keeps a handoff exactly at the lookback start and drops one a millisecond older', () => {
    const f = instanceFactory();
    const start = NOW - LOOKBACK_DAYS * DAY_MS;
    const rows = [
      f.inst({ at: start - 1 }),
      f.inst({ at: start }),
      f.inst({ at: start + 1 }),
      f.inst({ at: start + 1, bulk: true }),
    ];
    const replay = buildReplayDigest(rows, start, NOW);
    expect(replay.events.map((e) => e.at)).toEqual([start, start + 1]);
    expect(replay.total).toBe(2);
  });
});

describe('buildFieldMap — id ordering and look-alikes', () => {
  const f = (id: string, name: string, extra: Partial<RawFieldMeta> = {}): RawFieldMeta => ({
    id,
    name,
    custom: id.startsWith('customfield_'),
    ...extra,
  });

  it('several candidates: customfield ids compare NUMERICALLY (9 < 10), custom ids before odd ids, then lexically', () => {
    const map = buildFieldMap([
      f('customfield_10', 'Acceptance Criteria'),
      f('customfield_9', 'Acceptance criteria'),
      f('customfield_100', 'Acceptance Criterion'),
    ]);
    expect(map.acFieldId).toBe('customfield_9');

    const odd = buildFieldMap([
      f('zzz', 'Acceptance Criteria', { custom: true }),
      f('aaa', 'Acceptance Criteria', { custom: true }),
      f('customfield_5', 'Acceptance Criteria'),
    ]);
    expect(odd.acFieldId).toBe('customfield_5'); // a customfield_N id beats a non-conforming id…
    const oddOnly = buildFieldMap([
      f('zzz', 'Acceptance Criteria', { custom: true }),
      f('aaa', 'Acceptance Criteria', { custom: true }),
    ]);
    expect(oddOnly.acFieldId).toBe('aaa'); // …and non-conforming ids are ordered lexically
  });

  it('customfield ids only count when the WHOLE id matches the pattern', () => {
    const map = buildFieldMap([
      f('xcustomfield_1', 'Acceptance Criteria', { custom: true }),
      f('customfield_2x', 'Acceptance Criteria', { custom: true }),
      f('customfield_30', 'Acceptance Criteria'),
    ]);
    expect(map.acFieldId).toBe('customfield_30');
  });

  it('names are NFKC-normalised, trimmed and whitespace-collapsed before matching', () => {
    const map = buildFieldMap([
      f('customfield_1', '  Ａｃｃｅｐｔａｎｃｅ\u00A0 Ｃｒｉｔｅｒｉａ '),
      f('customfield_2', 'ＳＴＯＲＹ   ＰＯＩＮＴＳ', { schema: { type: 'number' } }),
      f('customfield_3', ' ｆｌａｇｇｅｄ '),
    ]);
    expect(map).toMatchObject({
      acFieldId: 'customfield_1',
      estimateFieldIds: ['customfield_2'],
      flaggedFieldId: 'customfield_3',
    });
  });

  it('epic link: by name OR by schema, never for a non-custom field, lowest id wins', () => {
    const SCHEMA = 'com.pyxis.greenhopper.jira:gh-epic-link';
    expect(
      buildFieldMap([f('customfield_11', 'Whatever', { schema: { custom: SCHEMA } })])
        .epicLinkFieldId,
    ).toBe('customfield_11');
    expect(buildFieldMap([f('customfield_12', 'Epic Link')]).epicLinkFieldId).toBe(
      'customfield_12',
    );
    expect(
      buildFieldMap([f('epic', 'Epic Link', { custom: false })]).epicLinkFieldId,
    ).toBeUndefined();
    expect(
      buildFieldMap([f('customfield_13', 'Epic Link'), f('customfield_9', 'Epic Link')])
        .epicLinkFieldId,
    ).toBe('customfield_9');
    expect(buildFieldMap([f('customfield_20', 'Epic Name')]).epicLinkFieldId).toBeUndefined();
  });

  it('junk entries are skipped without disturbing the good ones', () => {
    const junk = [
      null,
      7,
      'x',
      { id: 5, name: 'Acceptance Criteria' },
      { id: '   ', name: 'Acceptance Criteria' },
      { id: 'customfield_1', name: 3 },
      { id: ' customfield_77 ', name: 'Acceptance Criteria', custom: true },
    ] as unknown as RawFieldMeta[];
    expect(buildFieldMap(junk).acFieldId).toBe('customfield_77'); // ids are trimmed
    expect(buildFieldMap('nope' as unknown as RawFieldMeta[])).toEqual({ estimateFieldIds: [] });
  });
});
