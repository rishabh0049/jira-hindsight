/**
 * P-REC (plan/04 §4, plan/08 §3): model-based round trip.
 *
 * A random FORWARD sequence of edits is applied to an in-memory model (the oracle). The same edits are rendered as
 * Jira-shaped changelog histories plus the final "current" issue fields, normalised, and `presentAt(issue, f, T)` at
 * random T must equal what the model says the state was at T — for every feature, with timestamp ties, several edits
 * per history, shuffled history order, and arbitrary T (before the first edit, exactly on edits, between, after).
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkProperty } from '@tests/support/prop';
import {
  AC_FIELD,
  EST_FIELD,
  HOUR,
  T0,
  acChange,
  assigneeChange,
  attachmentChange,
  componentChange,
  descriptionChange,
  estimateChange,
  fixVersionChange,
  issue as issueBuilder,
  labelsChange,
  linkChange,
  makeContext,
  parentChange,
  history,
} from '@tests/support/builders';
import { featureMasksAt, featureMasksNow, normalizeIssue, presentAt } from '@/core/changelog';
import { DESCRIPTION_OK_MIN_LEN, FEATURE_BIT, FEATURE_IDS } from '@/core/constants';
import type { FeatureId } from '@/core/types';
import type { RawChangeItem, RawHistory } from '@/core/raw';

// ───────────────────────────── model ─────────────────────────────

type CountFeature = 'component' | 'fix_version' | 'issue_links' | 'attachment';
const COUNT_FEATURES: readonly CountFeature[] = [
  'component',
  'fix_version',
  'issue_links',
  'attachment',
];

interface State {
  desc: string;
  ac: string;
  counts: Record<CountFeature, number>;
  labels: number;
  assignee: string | null;
  estimate: number | null;
  parent: string | null;
}

type Edit =
  | { kind: 'desc'; len: number; hasAc: boolean }
  | { kind: 'ac'; len: number }
  | { kind: 'count'; feature: CountFeature; add: boolean }
  | { kind: 'labels'; n: number }
  | { kind: 'assignee'; set: boolean }
  | { kind: 'estimate'; value: number | null }
  | { kind: 'parent'; set: boolean };

interface Group {
  gap: number;
  edits: Edit[];
}

const text = (len: number, hasAc: boolean): string => {
  const base = hasAc ? 'acceptance criteria ' : '';
  return len === 0
    ? ''
    : (base + 'x'.repeat(len)).slice(0, Math.max(len, base.length)).trim() || 'x';
};

const initialArb = fc.record({
  descLen: fc.integer({ min: 0, max: 160 }),
  descAc: fc.boolean(),
  acLen: fc.integer({ min: 0, max: 3 }),
  counts: fc.tuple(...COUNT_FEATURES.map(() => fc.integer({ min: 0, max: 2 }))),
  labels: fc.integer({ min: 0, max: 3 }),
  assignee: fc.boolean(),
  estimate: fc.option(fc.integer({ min: 0, max: 13 }), { nil: null }),
  parent: fc.boolean(),
});

const editArb: fc.Arbitrary<Edit> = fc.oneof(
  fc.record({
    kind: fc.constant('desc' as const),
    len: fc.integer({ min: 0, max: 160 }),
    hasAc: fc.boolean(),
  }),
  fc.record({ kind: fc.constant('ac' as const), len: fc.integer({ min: 0, max: 3 }) }),
  fc.record({
    kind: fc.constant('count' as const),
    feature: fc.constantFrom(...COUNT_FEATURES),
    add: fc.boolean(),
  }),
  fc.record({ kind: fc.constant('labels' as const), n: fc.integer({ min: 0, max: 4 }) }),
  fc.record({ kind: fc.constant('assignee' as const), set: fc.boolean() }),
  fc.record({
    kind: fc.constant('estimate' as const),
    value: fc.option(fc.integer({ min: 0, max: 13 }), { nil: null }),
  }),
  fc.record({ kind: fc.constant('parent' as const), set: fc.boolean() }),
);

const groupArb: fc.Arbitrary<Group> = fc.record({
  gap: fc.integer({ min: 0, max: 2 }), // 0 ⇒ same instant as the previous group (timestamp tie, distinct history ids)
  edits: fc.array(editArb, { minLength: 1, maxLength: 3 }),
});

const names = (prefix: string, n: number): string[] =>
  Array.from({ length: n }, (_, i) => `${prefix}${i}`);

/** Applies one edit to the model and returns the Jira changelog item that records it (or null if it is a no-op). */
function applyEdit(state: State, edit: Edit): RawChangeItem | null {
  switch (edit.kind) {
    case 'desc': {
      const prev = state.desc;
      state.desc = text(edit.len, edit.hasAc);
      return descriptionChange(prev === '' ? null : prev, state.desc === '' ? null : state.desc);
    }
    case 'ac': {
      const prev = state.ac;
      state.ac = 'y'.repeat(edit.len);
      return acChange(AC_FIELD, prev === '' ? null : prev, state.ac === '' ? null : state.ac);
    }
    case 'count': {
      const add = edit.add || state.counts[edit.feature] === 0; // cannot remove from zero
      const name = `${edit.feature}-${state.counts[edit.feature]}`;
      state.counts[edit.feature] += add ? 1 : -1;
      const op = add ? 'add' : 'remove';
      switch (edit.feature) {
        case 'component':
          return componentChange(op, name);
        case 'fix_version':
          return fixVersionChange(op, name);
        case 'issue_links':
          return linkChange(op, name);
        case 'attachment':
          return attachmentChange(op, name);
      }
      return null;
    }
    case 'labels': {
      const from = names('l', state.labels);
      state.labels = edit.n;
      return labelsChange(from, names('l', edit.n));
    }
    case 'assignee': {
      const prev = state.assignee;
      state.assignee = edit.set ? 'acc-x' : null;
      return assigneeChange(prev, state.assignee);
    }
    case 'estimate': {
      const prev = state.estimate;
      state.estimate = edit.value;
      return estimateChange(EST_FIELD, prev, edit.value);
    }
    case 'parent': {
      const prev = state.parent;
      state.parent = edit.set ? 'PROJ-7' : null;
      return parentChange(prev, state.parent, 'Parent', 'parent');
    }
  }
}

const hasAc = (s: string): boolean => s.includes('acceptance criteria');

/** Oracle: expected presence of every feature in a model state (`undefined` = not detectable). */
function expectedPresence(
  s: State,
  parentDetectable: boolean,
): Record<FeatureId, boolean | undefined> {
  return {
    description_ok: s.desc.length >= DESCRIPTION_OK_MIN_LEN,
    acceptance_criteria: s.ac.length > 0 || hasAc(s.desc),
    estimate: s.estimate !== null,
    component: s.counts.component >= 1,
    fix_version: s.counts.fix_version >= 1,
    labels: s.labels >= 1,
    issue_links: s.counts.issue_links >= 1,
    attachment: s.counts.attachment >= 1,
    parent_link: parentDetectable ? s.parent !== null : undefined,
    assignee_set: s.assignee !== null,
  };
}

describe('P-REC: model-based round trip of reconstruction', () => {
  it('presentAt(issue, f, T) equals the model state at T for every feature and random T', async () => {
    await checkProperty(
      fc.property(
        initialArb,
        fc.array(groupArb, { maxLength: 10 }),
        fc.boolean(), // feed histories in reverse order
        fc.array(fc.integer({ min: -2, max: 9 }), { minLength: 1, maxLength: 6 }), // probe times in half-hour units
        fc.array(fc.integer({ min: -1, max: 1 }), { minLength: 6, maxLength: 6 }), // ±1 ms nudges
        (initial, groups, reverse, probes, nudges) => {
          const state: State = {
            desc: text(initial.descLen, initial.descAc),
            ac: 'y'.repeat(initial.acLen),
            counts: Object.fromEntries(
              COUNT_FEATURES.map((f, i) => [f, initial.counts[i] ?? 0]),
            ) as Record<CountFeature, number>,
            labels: initial.labels,
            assignee: initial.assignee ? 'acc-x' : null,
            estimate: initial.estimate,
            parent: initial.parent ? 'PROJ-7' : null,
          };
          const initialState: State = { ...state, counts: { ...state.counts } };

          // forward application; snapshot after each history
          const snapshots: { at: number; state: State }[] = [];
          const histories: RawHistory[] = [];
          let at = T0;
          let parentEdits = 0;
          groups.forEach((g, i) => {
            at += g.gap * HOUR;
            const items: RawChangeItem[] = [];
            for (const e of g.edits) {
              if (e.kind === 'parent') parentEdits += 1;
              const item = applyEdit(state, e);
              if (item !== null) items.push(item);
            }
            snapshots.push({ at, state: { ...state, counts: { ...state.counts } } });
            histories.push(
              history(1000 + i)
                .at(at)
                .by('acc-author')
                .add(...items)
                .build(),
            );
          });
          const final = state;

          const raw = issueBuilder('1', 'PROJ-1')
            .description(final.desc === '' ? null : final.desc)
            .field(AC_FIELD, final.ac === '' ? null : final.ac)
            .components(names('c', final.counts.component))
            .fixVersions(names('v', final.counts.fix_version))
            .links(final.counts.issue_links)
            .attachments(final.counts.attachment)
            .labels(names('l', final.labels))
            .assignee(final.assignee)
            .field(EST_FIELD, final.estimate)
            .parent(final.parent)
            .build();
          const ctx = makeContext({
            fields: { estimateFieldIds: [EST_FIELD], acFieldId: AC_FIELD },
          });
          const norm = normalizeIssue(
            raw,
            reverse ? [...histories].reverse() : histories,
            undefined,
            ctx,
          );

          const parentDetectable = final.parent !== null || parentEdits > 0;
          const stateAt = (t: number): State => {
            let s = initialState;
            for (const snap of snapshots) if (snap.at <= t) s = snap.state;
            return s;
          };

          const lastAt = snapshots.length > 0 ? (snapshots[snapshots.length - 1]?.at ?? T0) : T0;
          const grid = [
            ...probes.map((p, i) => T0 + p * (HOUR / 2) + (nudges[i] ?? 0)),
            T0 - 1,
            T0,
            lastAt,
            lastAt + 1,
            lastAt + 10 * HOUR,
          ];
          for (const s of snapshots) grid.push(s.at - 1, s.at, s.at + 1);

          for (const t of grid) {
            const expected = expectedPresence(stateAt(t), parentDetectable);
            let present = 0;
            let detect = 0;
            for (const f of FEATURE_IDS) {
              expect(presentAt(norm, f, t), `${f} @ ${t - T0}`).toBe(expected[f]);
              if (expected[f] !== undefined) detect |= FEATURE_BIT[f];
              if (expected[f] === true) present |= FEATURE_BIT[f];
            }
            expect(featureMasksAt(norm, t)).toEqual({ present, detect });
          }

          // "now" agrees with the state after ALL events
          const now = expectedPresence(final, parentDetectable);
          let presentNow = 0;
          for (const f of FEATURE_IDS) if (now[f] === true) presentNow |= FEATURE_BIT[f];
          expect(featureMasksNow(norm).present).toBe(presentNow);
          expect(featureMasksNow(norm)).toEqual(featureMasksAt(norm, Number.POSITIVE_INFINITY));
        },
      ),
      { numRuns: 400 },
    );
  });
});
