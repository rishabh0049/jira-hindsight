import { describe, expect, it } from 'vitest';
import { FEATURE_BIT, FEATURE_IDS } from '@/core/constants';
import { featureMasksAt, featureMasksNow, presentAt } from '@/core/changelog';
import type {
  AcTimeline,
  CountTimeline,
  FeatureId,
  FeatureTimeline,
  LenEvent,
  LenTimeline,
  NormIssue,
  PresenceTimeline,
} from '@/core/types';
import { asIssueId } from '@/core/types';

const issueWith = (features: Partial<Record<FeatureId, FeatureTimeline>>): NormIssue => ({
  id: asIssueId('1'),
  key: 'P-1',
  typeName: 'Story',
  createdAt: 0,
  moved: false,
  truncated: false,
  statusEvents: [],
  assigneeEvents: [],
  scopeEvents: [],
  flagEvents: [],
  comments: [],
  features,
  currentStatusId: '1',
  initialStatusId: '1',
});

const lenEv = (
  at: number,
  fromLen: number,
  toLen: number,
  fromHasAC = false,
  toHasAC = false,
  hid = at,
): LenEvent => ({
  at,
  hid,
  fromLen,
  toLen,
  fromHasAC,
  toHasAC,
});
const len = (current: number, events: LenEvent[], hasAC = false): LenTimeline => ({
  kind: 'len',
  current: { len: current, hasAC },
  events,
});
const count = (current: number, events: [number, number][]): CountTimeline => ({
  kind: 'count',
  current,
  events: events.map(([at, delta]) => ({ at, hid: at, delta })),
});
const presence = (current: boolean, events: [number, boolean, boolean][]): PresenceTimeline => ({
  kind: 'presence',
  current,
  events: events.map(([at, fromSet, toSet]) => ({ at, hid: at, fromSet, toSet })),
});

describe('P-REC len timelines (description_ok)', () => {
  const tl = len(200, [lenEv(10, 0, 50), lenEv(20, 50, 90), lenEv(30, 90, 200)]);
  const issue = issueWith({ description_ok: tl });
  const at = (t: number) => presentAt(issue, 'description_ok', t);

  it('uses toLen of the last event ≤ T', () => {
    expect(at(10)).toBe(false); // exactly at the first event: already 50 < 80
    expect(at(19)).toBe(false);
    expect(at(20)).toBe(true); // 90
    expect(at(29)).toBe(true);
    expect(at(30)).toBe(true);
    expect(at(10_000)).toBe(true);
  });

  it('uses fromLen of the FIRST event when every event is after T', () => {
    const later = issueWith({ description_ok: len(0, [lenEv(10, 120, 0)]) });
    expect(presentAt(later, 'description_ok', 5)).toBe(true); // before the deletion: 120 chars
    expect(presentAt(later, 'description_ok', 10)).toBe(false);
    expect(presentAt(issue, 'description_ok', 0)).toBe(false); // initial = fromLen 0
  });

  it('uses the current length when there are no events', () => {
    expect(presentAt(issueWith({ description_ok: len(80, []) }), 'description_ok', 5)).toBe(true);
    expect(presentAt(issueWith({ description_ok: len(79, []) }), 'description_ok', 5)).toBe(false);
  });

  it('threshold is exactly DESCRIPTION_OK_MIN_LEN = 80', () => {
    const t = (n: number) =>
      presentAt(issueWith({ description_ok: len(n, []) }), 'description_ok', 0);
    expect([t(0), t(79), t(80), t(81)]).toEqual([false, false, true, true]);
  });

  it('handles several events at the same instant (ordered by hid): the last one wins', () => {
    const tie = issueWith({
      description_ok: len(10, [
        lenEv(10, 0, 100, false, false, 1),
        lenEv(10, 100, 10, false, false, 2),
      ]),
    });
    expect(presentAt(tie, 'description_ok', 10)).toBe(false);
    expect(presentAt(tie, 'description_ok', 9)).toBe(false); // fromLen of the first = 0
  });

  it('is undefined for a mismatched timeline kind or when the feature is absent', () => {
    expect(presentAt(issueWith({}), 'description_ok', 0)).toBeUndefined();
    expect(presentAt(issueWith({ description_ok: count(1, []) }), 'description_ok', 0)).toBe(true); // count is generic
    expect(presentAt(issueWith({ labels: len(100, []) }), 'labels', 0)).toBeUndefined(); // len only fits description_ok
  });
});

describe('P-REC acceptance_criteria (AC field OR description hasAC)', () => {
  const ac = (field: LenTimeline | undefined, description: LenTimeline): AcTimeline => ({
    kind: 'ac',
    ...(field ? { field } : {}),
    description,
  });

  it('description regex only (no AC field): event hasAC flags and current flag', () => {
    const description = len(
      50,
      [lenEv(10, 50, 50, false, true), lenEv(20, 50, 50, true, false)],
      false,
    );
    const issue = issueWith({ acceptance_criteria: ac(undefined, description) });
    const at = (t: number) => presentAt(issue, 'acceptance_criteria', t);
    expect([at(5), at(10), at(15), at(20), at(99)]).toEqual([false, true, true, false, false]);
    // no events: current flag
    expect(
      presentAt(
        issueWith({ acceptance_criteria: ac(undefined, len(5, [], true)) }),
        'acceptance_criteria',
        0,
      ),
    ).toBe(true);
    // all events after T: fromHasAC of the first
    const later = issueWith({
      acceptance_criteria: ac(undefined, len(5, [lenEv(10, 5, 5, true, false)], false)),
    });
    expect(presentAt(later, 'acceptance_criteria', 0)).toBe(true);
  });

  it('AC field non-empty at T OR description hasAC', () => {
    const field = len(12, [lenEv(10, 0, 12), lenEv(40, 12, 0), lenEv(50, 0, 12)]);
    const description = len(0, [lenEv(30, 0, 5, false, true), lenEv(35, 5, 5, true, false)]);
    const issue = issueWith({ acceptance_criteria: ac(field, description) });
    const at = (t: number) => presentAt(issue, 'acceptance_criteria', t);
    expect(at(5)).toBe(false); // field empty, no desc AC
    expect(at(10)).toBe(true); // field set
    expect(at(30)).toBe(true); // field set (+ desc AC)
    expect(at(36)).toBe(true); // desc AC gone but field still set
    expect(at(40)).toBe(false); // field cleared, desc AC gone
    expect(at(50)).toBe(true); // field set again
    // field present but current-only and empty, description AC true
    expect(
      presentAt(
        issueWith({ acceptance_criteria: ac(len(0, []), len(0, [], true)) }),
        'acceptance_criteria',
        1,
      ),
    ).toBe(true);
    expect(
      presentAt(
        issueWith({ acceptance_criteria: ac(len(0, []), len(0, [], false)) }),
        'acceptance_criteria',
        1,
      ),
    ).toBe(false);
  });

  it('an ac timeline under another feature id is undefined', () => {
    expect(
      presentAt(issueWith({ labels: ac(undefined, len(0, [])) }), 'labels', 0),
    ).toBeUndefined();
  });
});

describe('P-REC presence timelines (estimate, assignee_set, parent_link)', () => {
  const issue = issueWith({
    assignee_set: presence(true, [
      [10, false, true],
      [20, true, false],
      [30, false, true],
    ]),
    estimate: presence(false, []),
    parent_link: presence(true, [[100, false, true]]),
  });

  it('last event ≤ T → toSet; none ≤ T → fromSet of the first after; no events → current', () => {
    const a = (t: number) => presentAt(issue, 'assignee_set', t);
    expect([a(0), a(9), a(10), a(19), a(20), a(29), a(30), a(1000)]).toEqual([
      false,
      false,
      true,
      true,
      false,
      false,
      true,
      true,
    ]);
    expect(presentAt(issue, 'estimate', 5)).toBe(false);
    expect(presentAt(issue, 'parent_link', 99)).toBe(false);
    expect(presentAt(issue, 'parent_link', 100)).toBe(true);
  });
});

describe('P-REC count timelines (component, fix_version, labels, issue_links, attachment)', () => {
  it('count(T) = current − Σ delta(after T), present iff ≥ 1', () => {
    const issue = issueWith({
      component: count(2, [
        [10, 1],
        [20, 1],
        [30, -1],
        [40, 1],
      ]),
    });
    const c = (t: number) => presentAt(issue, 'component', t);
    // current 2; events: +1@10, +1@20, −1@30, +1@40 → counts: before10=0, @10=1, @20=2, @30=1, @40=2
    expect([c(0), c(10), c(20), c(30), c(40), c(99)]).toEqual([
      false,
      true,
      true,
      true,
      true,
      true,
    ]);
    const gone = issueWith({
      component: count(0, [
        [10, 1],
        [20, -1],
      ]),
    });
    expect([5, 10, 15, 20, 25].map((t) => presentAt(gone, 'component', t))).toEqual([
      false,
      true,
      true,
      false,
      false,
    ]);
  });

  it('clamps at zero when events are inconsistent with the current count (never negative / never throws)', () => {
    const issue = issueWith({ labels: count(0, [[10, 3]]) });
    expect(presentAt(issue, 'labels', 5)).toBe(false); // 0 − 3 → clamped to 0
    const issue2 = issueWith({ labels: count(1, [[10, 5]]) });
    expect(presentAt(issue2, 'labels', 5)).toBe(false); // 1 − 5 = −4 → 0
    expect(presentAt(issue2, 'labels', 10)).toBe(true);
  });

  it('label token counts: delta-based timeline', () => {
    const issue = issueWith({
      labels: count(3, [
        [10, 1],
        [20, 2],
      ]),
    });
    expect([
      presentAt(issue, 'labels', 5),
      presentAt(issue, 'labels', 10),
      presentAt(issue, 'labels', 20),
    ]).toEqual([false, true, true]);
  });

  it('events at exactly T count as already applied', () => {
    const issue = issueWith({ attachment: count(1, [[10, 1]]) });
    expect(presentAt(issue, 'attachment', 9)).toBe(false);
    expect(presentAt(issue, 'attachment', 10)).toBe(true);
  });
});

describe('featureMasksAt / featureMasksNow', () => {
  const issue = issueWith({
    description_ok: len(100, []),
    assignee_set: presence(false, []),
    labels: count(2, []),
  });

  it('builds present/detect bitmasks using FEATURE_BIT; undetectable features set neither bit', () => {
    const m = featureMasksAt(issue, 0);
    expect(m.detect).toBe(
      FEATURE_BIT.description_ok | FEATURE_BIT.assignee_set | FEATURE_BIT.labels,
    );
    expect(m.present).toBe(FEATURE_BIT.description_ok | FEATURE_BIT.labels);
    expect(featureMasksAt(issueWith({}), 0)).toEqual({ present: 0, detect: 0 });
    for (const f of FEATURE_IDS) expect(FEATURE_BIT[f]).toBe(1 << FEATURE_IDS.indexOf(f));
  });

  it('featureMasksNow equals the state after all events for consistent data', () => {
    const consistent = issueWith({
      description_ok: len(100, [lenEv(10, 0, 100)]),
      labels: count(1, [[10, 1]]),
      assignee_set: presence(true, [[10, false, true]]),
      acceptance_criteria: {
        kind: 'ac',
        description: len(0, [lenEv(10, 0, 5, false, true)], true),
      },
      estimate: presence(false, []),
    });
    expect(featureMasksNow(consistent)).toEqual(
      featureMasksAt(consistent, Number.POSITIVE_INFINITY),
    );
    expect(featureMasksNow(consistent)).toEqual(featureMasksAt(consistent, 10));
  });

  it('featureMasksNow trusts the CURRENT value when the log disagrees (e.g. an unrecorded later edit)', () => {
    const inconsistent = issueWith({
      description_ok: len(100, [lenEv(10, 100, 5)]), // log says 5 after the last event, fields say 100
      labels: count(0, [[10, 1]]),
    });
    expect(featureMasksAt(inconsistent, 20).present & FEATURE_BIT.description_ok).toBe(0);
    expect(featureMasksNow(inconsistent).present & FEATURE_BIT.description_ok).toBe(
      FEATURE_BIT.description_ok,
    );
    expect(featureMasksNow(inconsistent).present & FEATURE_BIT.labels).toBe(0);
  });

  it('featureMasksNow covers every timeline kind and ignores mismatched kinds', () => {
    const ac: AcTimeline = { kind: 'ac', field: len(3, []), description: len(0, [], false) };
    const m = featureMasksNow(
      issueWith({
        acceptance_criteria: ac,
        description_ok: len(80, []),
        estimate: presence(true, []),
        component: count(0, []),
        labels: len(100, []), // mismatched: len under `labels` → undetectable
        attachment: { kind: 'ac', description: len(0, []) }, // mismatched: ac under `attachment`
      }),
    );
    expect(m.detect).toBe(
      FEATURE_BIT.acceptance_criteria |
        FEATURE_BIT.description_ok |
        FEATURE_BIT.estimate |
        FEATURE_BIT.component,
    );
    expect(m.present).toBe(
      FEATURE_BIT.acceptance_criteria | FEATURE_BIT.description_ok | FEATURE_BIT.estimate,
    );
    const hasAcOnly = featureMasksNow(
      issueWith({ acceptance_criteria: { kind: 'ac', description: len(0, [], true) } }),
    );
    expect(hasAcOnly.present).toBe(FEATURE_BIT.acceptance_criteria);
    const noAc = featureMasksNow(
      issueWith({ acceptance_criteria: { kind: 'ac', description: len(0, [], false) } }),
    );
    expect(noAc.present).toBe(0);
    expect(featureMasksNow(issueWith({ acceptance_criteria: len(1, []) })).detect).toBe(0); // len under acceptance_criteria
  });
});
