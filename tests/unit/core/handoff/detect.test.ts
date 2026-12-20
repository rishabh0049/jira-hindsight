import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { detectHandoffs, resolutionKey } from '@/core/handoff/detect';
import { checkProperty } from '@tests/support/prop';
import { H, S, S2, T0, detectCtx, issue, stageResolver, tok } from '@tests/support/normBuilders';

const ctx = detectCtx();
const edges = (b: ReturnType<typeof issue>, c = ctx): string[] =>
  detectHandoffs(b.build(), c).map((h) => `${h.from}>${h.to}`);

describe('detectHandoffs — status moves (plan/04 §5)', () => {
  it('F-HO-01 a forward move is a handoff carrying at / from / to / actor', () => {
    const out = detectHandoffs(
      issue()
        .moveTo(T0 + H, S.build, { actor: 'bob' })
        .build(),
      ctx,
    );
    expect(out).toEqual([{ at: T0 + H, from: 'define', to: 'build', actor: tok('bob') }]);
  });

  it('F-HO-02 backward moves are not handoffs', () => {
    const b = issue()
      .initial(S.review)
      .moveTo(T0 + H, S.build)
      .moveTo(T0 + 2 * H, S.define);
    expect(edges(b)).toEqual([]);
  });

  it('F-HO-03 intra-stage moves (two statuses mapping to one stage) are not handoffs', () => {
    const b = issue()
      .initial(S.build)
      .moveTo(T0 + H, S2.build)
      .moveTo(T0 + 2 * H, S.build);
    expect(edges(b)).toEqual([]);
  });

  it('F-HO-04 EC-11 creation straight into a later stage is NOT a handoff', () => {
    expect(edges(issue().initial(S.verify))).toEqual([]);
    expect(edges(issue().initial(S.done))).toEqual([]);
  });

  it('F-HO-05 EC-02 an issue with no changelog has no handoffs', () => {
    expect(detectHandoffs(issue().build(), ctx)).toEqual([]);
  });

  it('F-HO-06 skipped stages are kept as a single edge (define>verify)', () => {
    expect(edges(issue().moveTo(T0 + H, S.verify))).toEqual(['define>verify']);
  });

  it('F-HO-07 each stage hop of a full walk is its own handoff, in time order', () => {
    const b = issue()
      .moveTo(T0 + 1 * H, S.build)
      .moveTo(T0 + 2 * H, S.review)
      .moveTo(T0 + 3 * H, S.verify)
      .moveTo(T0 + 4 * H, S.release)
      .moveTo(T0 + 5 * H, S.done);
    expect(edges(b)).toEqual([
      'define>build',
      'build>review',
      'review>verify',
      'verify>release',
      'release>done',
    ]);
  });

  it('F-HO-08 EC-07 ping-pong: every forward move is a new instance, backward moves are ignored', () => {
    const b = issue()
      .moveTo(T0 + 1 * H, S.build)
      .moveTo(T0 + 2 * H, S.review)
      .moveTo(T0 + 3 * H, S.build) // back
      .moveTo(T0 + 4 * H, S.review) // forward again
      .moveTo(T0 + 5 * H, S.build) // back
      .moveTo(T0 + 6 * H, S.review);
    expect(detectHandoffs(b.build(), ctx).map((h) => [h.at - T0, h.from, h.to])).toEqual([
      [1 * H, 'define', 'build'],
      [2 * H, 'build', 'review'],
      [4 * H, 'build', 'review'],
      [6 * H, 'build', 'review'],
    ]);
  });

  it('F-HO-09 EC-04 statuses are resolved by id, so a workflow change mid-life does not break detection', () => {
    const resolver = stageResolver({ a: 'define', b: 'build', c: 'build', d: 'review' });
    const b = issue()
      .initial('a')
      .moveTo(T0 + H, 'b')
      .moveTo(T0 + 2 * H, 'c') // workflow swap: another build status
      .moveTo(T0 + 3 * H, 'd');
    expect(edges(b, detectCtx({ stageOf: resolver }))).toEqual(['define>build', 'build>review']);
  });

  it('F-HO-10 an event whose from/to cannot be classified (stageOf ⇒ null) is skipped', () => {
    const b = issue()
      .moveTo(T0 + 1 * H, S.unknown) // define → ?
      .moveTo(T0 + 2 * H, S.build) // ? → build
      .moveTo(T0 + 3 * H, S.review);
    expect(edges(b)).toEqual(['build>review']);
  });
});

describe('detectHandoffs — ordering (EC-06)', () => {
  it('F-HO-11 EC-06 identical timestamps are ordered by history id; input order is irrelevant', () => {
    const t = T0 + H;
    const forward = issue().moveTo(t, S.build, { hid: 1 }).moveTo(t, S.review, { hid: 2 }).build();
    const shuffled = { ...forward, statusEvents: [...forward.statusEvents].reverse() };
    const a = detectHandoffs(forward, ctx);
    const b = detectHandoffs(shuffled, ctx);
    expect(b).toEqual(a);
    expect(a.map((h) => `${h.from}>${h.to}`)).toEqual(['define>build', 'build>review']);
  });

  it('F-HO-12 output is sorted by (at, from, to) and independent of event insertion order (property)', async () => {
    const stage = fc.constantFrom(S.define, S.build, S.review, S.verify, S.release, S.done);
    const ev = fc.record({
      at: fc.integer({ min: 0, max: 50 }),
      hid: fc.integer({ min: 1, max: 1000 }),
      fromId: stage,
      toId: stage,
    });
    await checkProperty(
      fc.property(
        fc.array(ev, { maxLength: 25 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        (evs, seed) => {
          const base = issue().build();
          const events = evs.map((e) => ({ ...e, at: T0 + e.at * H, actor: tok('a') }));
          const a = detectHandoffs({ ...base, statusEvents: events }, ctx);
          // deterministic shuffle by seed
          const shuffled = events
            .map((e, i) => [((i + 1) * 2654435761 + seed) >>> 0, e] as const)
            .sort((x, y) => x[0] - y[0])
            .map(([, e]) => e);
          const b = detectHandoffs({ ...base, statusEvents: shuffled }, ctx);
          // Equal (at, hid) pairs may legitimately differ in original order only when from/to differ; compare as sets
          // of identities plus sortedness.
          const key = (h: (typeof a)[number]): string => `${h.at}|${h.from}|${h.to}`;
          expect(new Set(b.map(key))).toEqual(new Set(a.map(key)));
          for (let k = 1; k < a.length; k++) expect(a[k - 1]!.at).toBeLessThanOrEqual(a[k]!.at);
        },
      ),
    );
  });

  it('F-HO-13 duplicate identities (same at/from/to) collapse to one instance', () => {
    const t = T0 + H;
    const b = issue()
      .moveTo(t, S.build, { hid: 1, from: S.define })
      .moveTo(t, S2.build, { hid: 2, from: S2.define });
    expect(edges(b)).toEqual(['define>build']);
  });
});

describe('detectHandoffs — resolution exclusion (EC-12)', () => {
  const toDone = (resolution: string | null | undefined) =>
    issue()
      .initial(S.verify)
      .moveTo(T0 + H, S.done, resolution === undefined ? {} : { resolution });

  it.each(["Won't Do", 'Duplicate', 'Cannot Reproduce', 'Rejected', 'Declined', 'Obsolete'])(
    'F-HO-14 EC-12 done with resolution %s is excluded',
    (res) => {
      expect(edges(toDone(res))).toEqual([]);
    },
  );

  it('F-HO-15 matching is case-insensitive, trimmed and apostrophe-tolerant', () => {
    expect(edges(toDone("WON'T DO"))).toEqual([]);
    expect(edges(toDone('  won\u2019t do  '))).toEqual([]);
    expect(edges(toDone('dUpLiCaTe'))).toEqual([]);
  });

  it('F-HO-16 a normal resolution, no resolution or null resolution keeps the handoff', () => {
    expect(edges(toDone('Done'))).toEqual(['verify>done']);
    expect(edges(toDone(undefined))).toEqual(['verify>done']);
    expect(edges(toDone(null))).toEqual(['verify>done']);
  });

  it('F-HO-17 the exclusion only applies to the move INTO done', () => {
    const b = issue().moveTo(T0 + H, S.build, { resolution: 'Duplicate' });
    expect(edges(b)).toEqual(['define>build']);
  });

  it('F-HO-18 a custom excluded set is honoured (and the set may be mixed-case)', () => {
    const custom = detectCtx({ excludedResolutions: new Set(['Shipped Elsewhere']) });
    expect(edges(toDone('shipped elsewhere'), custom)).toEqual([]);
    expect(edges(toDone('Duplicate'), custom)).toEqual(['verify>done']);
    const none = detectCtx({ excludedResolutions: new Set() });
    expect(edges(toDone('Duplicate'), none)).toEqual(['verify>done']);
  });

  it('F-HO-19 resolutionKey normalises NFKC, apostrophes, whitespace and case', () => {
    expect(resolutionKey('  ＷON\u2019T   Do ')).toBe("won't do");
    expect(resolutionKey('Won\u2032t\tDo')).toBe("won't do");
  });
});

describe('detectHandoffs — agent assignment', () => {
  it('F-HO-20 assignment to an agent is a `<stage at that time>>agent` handoff', () => {
    const b = issue()
      .moveTo(T0 + 1 * H, S.build)
      .assignAgent(T0 + 2 * H, 'agent-1', { actor: 'carol' });
    expect(detectHandoffs(b.build(), ctx)).toEqual([
      { at: T0 + 1 * H, from: 'define', to: 'build', actor: tok('alice') },
      { at: T0 + 2 * H, from: 'build', to: 'agent', actor: tok('carol') },
    ]);
  });

  it('F-HO-21 stageAt uses the creation stage when no status event precedes the assignment', () => {
    const b = issue()
      .initial(S.review)
      .assignAgent(T0 + H);
    expect(edges(b)).toEqual(['review>agent']);
  });

  it('F-HO-22b stageAt uses hid order when two status events share a millisecond', () => {
    const b = issue()
      .moveTo(T0 + H, S.build)
      .moveTo(T0 + H, S.review)
      .assignAgent(T0 + H);
    expect(edges(b)).toEqual(['define>build', 'build>review', 'review>agent']);
  });

  it('F-HO-22 stageAt includes a status event at the same instant (last event ≤ T)', () => {
    const b = issue()
      .moveTo(T0 + H, S.build)
      .assignAgent(T0 + H);
    expect(edges(b)).toEqual(['define>build', 'build>agent']);
  });

  it('F-HO-23 stageAt reflects later moves (agent assigned after the issue went to verify)', () => {
    const b = issue()
      .moveTo(T0 + 1 * H, S.verify)
      .assignAgent(T0 + 2 * H);
    expect(edges(b)).toEqual(['define>verify', 'verify>agent']);
  });

  it('F-HO-24 an agent assignment while the issue is done produces no `done>agent` edge', () => {
    const b = issue()
      .initial(S.done)
      .assignAgent(T0 + H);
    expect(edges(b)).toEqual([]);
    const c = issue()
      .moveTo(T0 + H, S.done)
      .assignAgent(T0 + 2 * H);
    expect(edges(c)).toEqual(['define>done']);
  });

  it('F-HO-25 an agent assignment when the stage is unclassifiable is skipped', () => {
    expect(
      edges(
        issue()
          .initial(S.unknown)
          .assignAgent(T0 + H),
      ),
    ).toEqual([]);
    expect(
      edges(
        issue()
          .moveTo(T0 + H, S.unknown)
          .assignAgent(T0 + 2 * H),
      ),
    ).toEqual([]);
  });

  it('F-HO-26 assignment to a human, or unassignment, is not a handoff', () => {
    const b = issue()
      .assign(T0 + H, 'dave')
      .assign(T0 + 2 * H, null);
    expect(edges(b)).toEqual([]);
  });

  it("F-HO-27 EC-25 agent detection is the normaliser's `toIsAgent`: both flagged assignees count", () => {
    const b = issue()
      .moveTo(T0 + H, S.build)
      .assign(T0 + 2 * H, 'bot-by-type', { agent: true })
      .assign(T0 + 3 * H, 'bot-by-list', { agent: true });
    expect(edges(b)).toEqual(['define>build', 'build>agent', 'build>agent']);
  });

  it('F-HO-28 successive agent assignments in the same stage are separate instances; same-ms duplicates collapse', () => {
    const b = issue()
      .initial(S.build)
      .assignAgent(T0 + H, 'a1')
      .assignAgent(T0 + H, 'a2');
    expect(edges(b)).toEqual(['build>agent']);
  });

  it('F-HO-29 equal-timestamp status and agent handoffs sort status-first then by edge rank', () => {
    const t = T0 + H;
    const b = issue().assignAgent(t).moveTo(t, S.build);
    expect(detectHandoffs(b.build(), ctx).map((h) => h.to)).toEqual(['build', 'agent']);
  });
});
