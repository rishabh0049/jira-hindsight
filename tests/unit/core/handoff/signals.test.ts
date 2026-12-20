import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeInstances } from '@/core/handoff';
import { isScopeChange } from '@/core/handoff/signals';
import type { Instance } from '@/core/types';
import { checkProperty } from '@tests/support/prop';
import { H, S, S2, T0, detectCtx, issue } from '@tests/support/normBuilders';

const W = 72 * H;
const ctx = detectCtx();

/** First instance of the built issue. */
function first(b: ReturnType<typeof issue>, c = ctx): Instance {
  const out = computeInstances(b.build(), c);
  const i = out[0];
  if (i === undefined) throw new Error('expected an instance');
  return i;
}

/** Issue with a single define>build handoff at T0+H by alice. */
const handoff = () => issue().moveTo(T0 + H, S.build, { actor: 'alice' });
const AT = T0 + H;

describe('bounce (F-SIG-b)', () => {
  it('F-SIG-b01 a backward move inside the window is a bounce', () => {
    const i = first(
      issue()
        .moveTo(AT, S.build)
        .moveTo(AT + H, S.review)
        .moveTo(AT + 2 * H, S.build),
    );
    // first instance is define>build; check build>review separately
    const all = computeInstances(
      issue()
        .moveTo(AT, S.build)
        .moveTo(AT + H, S.review)
        .moveTo(AT + 2 * H, S.build)
        .build(),
      ctx,
    );
    expect(i.signals).toEqual([]);
    expect(all[1]).toMatchObject({ from: 'build', to: 'review', signals: ['bounce'], score: 35 });
  });

  it('F-SIG-b02 sending the issue back to the stage it came from is a bounce', () => {
    const i = first(handoff().moveTo(AT + H, S.define));
    expect(i.signals).toEqual(['bounce']);
  });

  it('F-SIG-b03 window boundary: t == windowEnd counts, t == windowEnd + 1 does not', () => {
    expect(first(handoff().moveTo(AT + W, S.define)).signals).toEqual(['bounce']);
    expect(first(handoff().moveTo(AT + W + 1, S.define)).signals).toEqual([]);
  });

  it('F-SIG-b04 events at the handoff instant (t == i.at) belong to the handoff, not its window', () => {
    // build→define in the SAME millisecond but a later history: excluded from define>build's window.
    const i = first(handoff().moveTo(AT, S.define, { hid: 99 }));
    expect(i.signals).toEqual([]);
  });

  it('F-SIG-b05 a move into an equal or later stage is not a bounce; unclassifiable targets are ignored', () => {
    expect(first(handoff().moveTo(AT + H, S2.build)).signals).toEqual([]);
    expect(first(handoff().moveTo(AT + H, S.unknown)).signals).toEqual([]);
  });

  it('F-SIG-b06 EC-07 ping-pong: each bounce is attributed to the window that contains it', () => {
    const all = computeInstances(
      issue()
        .moveTo(T0 + 1 * H, S.build) //            I1 define>build
        .moveTo(T0 + 2 * H, S.review) //          I2 build>review (cuts I1's window)
        .moveTo(T0 + 3 * H, S.build) //           bounce → belongs to I2
        .moveTo(T0 + 4 * H, S.review) //          I3 build>review
        .moveTo(T0 + 5 * H, S.build) //           bounce → belongs to I3
        .build(),
      ctx,
    );
    expect(all.map((i) => [i.from, i.to, i.signals.join('+')])).toEqual([
      ['define', 'build', ''],
      ['build', 'review', 'bounce'],
      ['build', 'review', 'bounce'],
    ]);
  });

  it('F-SIG-b07 a forward event at t == windowEnd (the next handoff itself) is not a bounce', () => {
    const all = computeInstances(
      issue()
        .moveTo(AT, S.build)
        .moveTo(AT + H, S.review)
        .build(),
      ctx,
    );
    expect(all[0]?.signals).toEqual([]);
  });

  it('F-SIG-b08 `→agent`: a move back below the stage handed off from is a bounce; a forward move is not', () => {
    const back = first(
      issue()
        .initial(S.build)
        .assignAgent(AT)
        .moveTo(AT + H, S.define, { from: S.build }),
    );
    expect(back).toMatchObject({ from: 'build', to: 'agent', signals: ['bounce'] });
    const fwd = first(
      issue()
        .initial(S.build)
        .assignAgent(AT)
        .moveTo(AT + H, S.review, { from: S.build }),
    );
    expect(fwd).toMatchObject({ to: 'agent', signals: [] });
    const same = first(
      issue()
        .initial(S.build)
        .assignAgent(AT)
        .moveTo(AT + H, S2.build, { from: S.build }),
    );
    expect(same.signals).toEqual([]);
  });
});

describe('reopen (F-SIG-r)', () => {
  const doneAt = () => issue().initial(S.verify).moveTo(AT, S.done);

  it('F-SIG-r01 a done→open move after a handoff to done is a reopen (and not also a bounce)', () => {
    const i = first(doneAt().moveTo(AT + H, S.build));
    expect(i).toMatchObject({ from: 'verify', to: 'done', signals: ['reopen'], score: 35 });
  });

  it('F-SIG-r02 reopen needs to land in an open stage: done→done and done→unknown do not count', () => {
    expect(first(doneAt().moveTo(AT + H, S2.done)).signals).toEqual([]);
    expect(first(doneAt().moveTo(AT + H, S.unknown)).signals).toEqual([]);
  });

  it('F-SIG-r03 a reopen after the window has closed is ignored', () => {
    expect(first(doneAt().moveTo(AT + W + 1, S.build)).signals).toEqual([]);
    expect(first(doneAt().moveTo(AT + W, S.build)).signals).toEqual(['reopen']);
  });

  it('F-SIG-r04 reopen only applies to handoffs INTO done; elsewhere a done→x event is neither reopen nor bounce', () => {
    // inconsistent-but-possible data: build>review, then an event leaving `done` appears in the window
    const i = first(
      issue()
        .initial(S.build)
        .moveTo(AT, S.review)
        .moveTo(AT + H, S.build, { from: S.done }),
    );
    expect(i).toMatchObject({ from: 'build', to: 'review', signals: [] });
  });

  it('F-SIG-r05 EC-09 repeated reopens: each done handoff is judged on its own window', () => {
    const all = computeInstances(
      issue()
        .initial(S.verify)
        .moveTo(T0 + 1 * H, S.done) //  D1 verify>done
        .moveTo(T0 + 2 * H, S.build) //  reopen (belongs to D1)
        .moveTo(T0 + 3 * H, S.done) //  D2 build>done (cuts D1's window)
        .moveTo(T0 + 4 * H, S.build) //  reopen (belongs to D2)
        .moveTo(T0 + 5 * H, S.done) //  D3 build>done
        .build(),
      ctx,
    );
    expect(all.map((i) => [i.from, i.to, i.signals.join('+')])).toEqual([
      ['verify', 'done', 'reopen'],
      ['build', 'done', 'reopen'],
      ['build', 'done', ''],
    ]);
  });

  it('F-SIG-r06 a reopen plus a genuine bounce reports only reopen (mutually exclusive, reopen wins)', () => {
    const i = first(
      doneAt()
        .moveTo(AT + H, S.build)
        .moveTo(AT + 2 * H, S.define),
    );
    expect(i.signals).toEqual(['reopen']);
  });
});

describe('clarify (F-SIG-c)', () => {
  it('F-SIG-c01 sums questions from other Atlassian users inside the window', () => {
    const i = first(
      handoff()
        .comment(AT + 1 * H, 'bob', { questions: 1 })
        .comment(AT + 2 * H, 'carol', { questions: 2 }),
    );
    expect(i).toMatchObject({ signals: ['clarify'], questions: 3, score: 25 });
  });

  it('F-SIG-c02 EC-21 the handoff actor commenting on their own handoff is excluded', () => {
    expect(first(handoff().comment(AT + H, 'alice', { questions: 3 })).signals).toEqual([]);
  });

  it('F-SIG-c03 EC-19 customer comments never count', () => {
    expect(
      first(handoff().comment(AT + H, 'cust', { type: 'customer', questions: 2 })).signals,
    ).toEqual([]);
  });

  it('F-SIG-c04 EC-20 other app bots and unknown authors never count', () => {
    expect(first(handoff().comment(AT + H, 'ci', { type: 'app', questions: 2 })).signals).toEqual(
      [],
    );
    expect(
      first(handoff().comment(AT + H, 'x', { type: 'unknown', questions: 2 })).signals,
    ).toEqual([]);
  });

  it('F-SIG-c05 EC-20 a configured agent is not a clarifier on non-agent edges, even if typed `atlassian`', () => {
    const i = first(
      handoff()
        .comment(AT + 1 * H, 'agent-app', { type: 'app', agent: true, questions: 2 })
        .comment(AT + 2 * H, 'agent-user', { type: 'atlassian', agent: true, questions: 2 }),
    );
    expect(i.signals).toEqual([]);
  });

  it('F-SIG-c06 EC-20 on `→agent` edges agent authors DO count (both app-typed and user-typed), other bots still do not', () => {
    const base = () => issue().initial(S.build).assignAgent(AT, 'agent-1', { actor: 'alice' });
    expect(
      first(base().comment(AT + H, 'agent-app', { type: 'app', agent: true, questions: 2 })),
    ).toMatchObject({ to: 'agent', signals: ['clarify'], questions: 2 });
    expect(
      first(base().comment(AT + H, 'agent-user', { type: 'atlassian', agent: true, questions: 1 }))
        .questions,
    ).toBe(1);
    expect(first(base().comment(AT + H, 'ci', { type: 'app', questions: 2 })).signals).toEqual([]);
    expect(
      first(base().comment(AT + H, 'cust', { type: 'customer', questions: 2 })).signals,
    ).toEqual([]);
    // humans still count on agent edges, the actor still does not
    expect(first(base().comment(AT + H, 'bob', { questions: 2 })).questions).toBe(2);
    expect(first(base().comment(AT + H, 'alice', { questions: 2 })).questions).toBe(0);
  });

  it('F-SIG-c07 the total is capped at MAX_QUESTIONS (5)', () => {
    const i = first(
      handoff()
        .comment(AT + 1 * H, 'bob', { questions: 5 })
        .comment(AT + 2 * H, 'bob', { questions: 5 }),
    );
    expect(i.questions).toBe(5);
    expect(i.score).toBe(25);
  });

  it('F-SIG-c08 window boundaries: t == i.at excluded, t == windowEnd included, windowEnd + 1 excluded', () => {
    expect(first(handoff().comment(AT, 'bob', { questions: 1 })).signals).toEqual([]);
    expect(first(handoff().comment(AT + 1, 'bob', { questions: 1 })).signals).toEqual(['clarify']);
    expect(first(handoff().comment(AT + W, 'bob', { questions: 1 })).signals).toEqual(['clarify']);
    expect(first(handoff().comment(AT + W + 1, 'bob', { questions: 1 })).signals).toEqual([]);
  });

  it('F-SIG-c09 comments without questions do not raise the signal; garbage counts are sanitised', () => {
    expect(first(handoff().comment(AT + H, 'bob', { questions: 0 })).signals).toEqual([]);
    const weird = first(
      handoff()
        .comment(AT + 1 * H, 'bob', { questions: -3 })
        .comment(AT + 2 * H, 'bob', { questions: Number.NaN })
        .comment(AT + 3 * H, 'bob', { questions: 2.9 }),
    );
    expect(weird.questions).toBe(2);
  });

  it('F-SIG-c10 comments after the next handoff are attributed to the next instance only', () => {
    const all = computeInstances(
      issue()
        .moveTo(T0 + 1 * H, S.build)
        .moveTo(T0 + 5 * H, S.review)
        .comment(T0 + 6 * H, 'bob', { questions: 2 })
        .build(),
      ctx,
    );
    expect(all.map((i) => i.questions)).toEqual([0, 2]);
  });

  it('F-SIG-c11 an unsorted comment list gives the same result as a sorted one', () => {
    const b = handoff()
      .comment(AT + 3 * H, 'bob', { questions: 1 })
      .comment(AT + 1 * H, 'carol', { questions: 1 });
    expect(first(b).questions).toBe(2);
  });
});

describe('scope (F-SIG-s)', () => {
  const scopeAt = (kind: 'description' | 'ac' | 'summary', from: number, to: number) =>
    first(handoff().scope(AT + H, kind, from, to)).signals;

  it('F-SIG-s01 description change ≥ max(20, 10 % of the old length) is scope; just below is not', () => {
    expect(scopeAt('description', 100, 120)).toEqual(['scope']); // Δ20, threshold 20
    expect(scopeAt('description', 100, 119)).toEqual([]);
    expect(scopeAt('description', 400, 440)).toEqual(['scope']); // Δ40, threshold 40
    expect(scopeAt('description', 400, 439)).toEqual([]);
    expect(scopeAt('description', 300, 330)).toEqual(['scope']); // 0.1*300 is 30.000000000000004 in floats
    expect(scopeAt('description', 0, 20)).toEqual(['scope']);
    expect(scopeAt('description', 0, 19)).toEqual([]);
  });

  it('F-SIG-s02 shrinking counts as much as growing', () => {
    expect(scopeAt('description', 500, 450)).toEqual(['scope']);
    expect(scopeAt('description', 500, 451)).toEqual([]);
  });

  it('F-SIG-s03 acceptance-criteria edits use the same rule', () => {
    expect(scopeAt('ac', 50, 80)).toEqual(['scope']);
    expect(scopeAt('ac', 50, 60)).toEqual([]);
  });

  it('F-SIG-s04 EC-23 tiny edits (typo fixes, bulk-import touch-ups) are ignored', () => {
    expect(scopeAt('description', 1000, 1005)).toEqual([]);
    expect(scopeAt('description', 10, 12)).toEqual([]);
  });

  it('F-SIG-s05 ANY summary change is a scope change, whatever the length delta', () => {
    expect(scopeAt('summary', 40, 41)).toEqual(['scope']);
    expect(scopeAt('summary', 40, 40)).toEqual(['scope']);
  });

  it('F-SIG-s06 scope events outside the window do not count', () => {
    expect(first(handoff().scope(AT, 'summary', 5, 50)).signals).toEqual([]);
    expect(first(handoff().scope(AT + W + 1, 'summary', 5, 50)).signals).toEqual([]);
    expect(first(handoff().scope(AT + W, 'summary', 5, 50)).signals).toEqual(['scope']);
  });

  it('F-SIG-s07 one tiny edit followed by a large one still raises scope', () => {
    const i = first(
      handoff()
        .scope(AT + H, 'description', 100, 101)
        .scope(AT + 2 * H, 'description', 101, 300),
    );
    expect(i.signals).toEqual(['scope']);
  });

  it('F-SIG-s08 isScopeChange equals the exact definition for integer lengths (property)', async () => {
    await checkProperty(
      fc.property(
        fc.integer({ min: 0, max: 5000 }),
        fc.integer({ min: 0, max: 5000 }),
        (from, to) => {
          const d = Math.abs(to - from);
          expect(isScopeChange(from, to)).toBe(d >= 20 && d * 10 >= from);
        },
      ),
    );
  });
});

describe('reassign (F-SIG-a)', () => {
  it('F-SIG-a01 counts assignee events inside the window; one ⇒ n=1, several ⇒ n', () => {
    const one = first(handoff().assign(AT + H, 'bob'));
    expect(one).toMatchObject({ signals: ['reassign'], reassignCount: 1, score: 10 });
    const many = first(
      handoff()
        .assign(AT + 1 * H, 'bob')
        .assign(AT + 2 * H, 'carol')
        .assign(AT + 3 * H, 'dave'),
    );
    expect(many).toMatchObject({ reassignCount: 3, score: 15 });
  });

  it('F-SIG-a02 EC-24 null→x, x→null and deactivated-user changes are all assignee events', () => {
    const i = first(
      handoff()
        .assign(AT + 1 * H, null)
        .assign(AT + 2 * H, 'bob')
        .assign(AT + 3 * H, null),
    );
    expect(i.reassignCount).toBe(3);
  });

  it("F-SIG-a03 an assignee event at the handoff instant (the handoff's own assignment) is excluded", () => {
    const i = first(handoff().assign(AT, 'bob'));
    expect(i).toMatchObject({ signals: [], reassignCount: 0 });
  });

  it('F-SIG-a04 for `→agent`, the assignment that created the handoff is not a reassignment', () => {
    const i = first(issue().initial(S.build).assignAgent(AT));
    expect(i).toMatchObject({ to: 'agent', signals: [], reassignCount: 0 });
  });

  it("F-SIG-a06 a reassignment bundled with the NEXT handoff (same instant) is that handoff's own, not a reassign of this one", () => {
    // define>build at AT, then "move to review + assign the reviewer" in one history 5 h later
    const b = issue()
      .moveTo(AT, S.build)
      .moveTo(AT + 5 * H, S.review, { hid: 10 })
      .assign(AT + 5 * H, 'reviewer', { hid: 10 });
    const out = computeInstances(b.build(), ctx);
    expect(out.map((i) => [i.from + '>' + i.to, i.reassignCount])).toEqual([
      ['define>build', 0],
      ['build>review', 0],
    ]);
  });

  it('F-SIG-a07 the `→agent` assignment itself is not a reassignment of the preceding handoff, but earlier ones are', () => {
    const b = issue()
      .moveTo(AT, S.build)
      .assign(AT + 1 * H, 'dev') //  genuine reassignment inside define>build's window
      .assignAgent(AT + 2 * H);
    const out = computeInstances(b.build(), ctx);
    expect(out.map((i) => [i.to, i.reassignCount])).toEqual([
      ['build', 1],
      ['agent', 0],
    ]);
  });

  it('F-SIG-a08 when the window is cut exactly at at + W by the next handoff, the boundary still belongs to the next handoff', () => {
    const b = issue()
      .moveTo(AT, S.build)
      .moveTo(AT + W, S.review, { hid: 10 })
      .assign(AT + W, 'rev', { hid: 10 });
    expect(computeInstances(b.build(), ctx)[0]?.reassignCount).toBe(0);
  });

  it('F-SIG-a09 window boundaries (t == windowEnd counts, +1 does not)', () => {
    expect(first(handoff().assign(AT + W, 'bob')).reassignCount).toBe(1);
    expect(first(handoff().assign(AT + W + 1, 'bob')).reassignCount).toBe(0);
  });
});

describe('blocked (F-SIG-f)', () => {
  it('F-SIG-f01 a flag set inside the window raises blocked', () => {
    expect(first(handoff().flag(AT + H, true))).toMatchObject({ signals: ['blocked'], score: 10 });
  });

  it('F-SIG-f02 clearing a flag alone does not; set-then-clear still does', () => {
    expect(first(handoff().flag(AT + H, false)).signals).toEqual([]);
    expect(
      first(
        handoff()
          .flag(AT + 1 * H, true)
          .flag(AT + 2 * H, false),
      ).signals,
    ).toEqual(['blocked']);
  });

  it('F-SIG-f03 flags outside the window are ignored', () => {
    expect(first(handoff().flag(AT, true)).signals).toEqual([]);
    expect(first(handoff().flag(AT + W + 1, true)).signals).toEqual([]);
  });
});

describe('combined signals, windows and censoring', () => {
  it('F-SIG-x01 signals come out in canonical SIGNALS order with the plan-04 score', () => {
    const i = first(
      issue()
        .initial(S.verify)
        .moveTo(AT, S.done)
        .flag(AT + 1 * H, true)
        .assign(AT + 2 * H, 'x')
        .assign(AT + 3 * H, 'y')
        .scope(AT + 4 * H, 'summary', 1, 2)
        .comment(AT + 5 * H, 'bob', { questions: 3 })
        .moveTo(AT + 6 * H, S.build),
    );
    expect(i.signals).toEqual(['reopen', 'clarify', 'scope', 'reassign', 'blocked']);
    expect(i).toMatchObject({ questions: 3, reassignCount: 2, score: 100 });
  });

  it('F-SIG-x02 EC-08 a window that has not elapsed is pending; it closes exactly at at + W', () => {
    const b = handoff();
    expect(first(b, detectCtx({ now: AT + W - 1 })).closed).toBe(false);
    expect(first(b, detectCtx({ now: AT + W })).closed).toBe(true);
  });

  it('F-SIG-x03 a handoff followed by another closes at the next handoff even if 72 h have not elapsed', () => {
    const b = issue()
      .moveTo(AT, S.build)
      .moveTo(AT + 5 * H, S.review);
    const out = computeInstances(b.build(), detectCtx({ now: AT + 5 * H }));
    expect(out.map((i) => i.closed)).toEqual([true, false]);
    const early = computeInstances(b.build(), detectCtx({ now: AT + 5 * H - 1 }));
    expect(early.map((i) => i.closed)).toEqual([false, false]);
  });

  it('F-SIG-x04 pending instances still carry the signals observed so far', () => {
    const i = first(
      handoff().comment(AT + H, 'bob', { questions: 1 }),
      detectCtx({ now: AT + 2 * H }),
    );
    expect(i).toMatchObject({ closed: false, signals: ['clarify'], score: 15 });
  });

  it('F-SIG-x05 same-instant handoffs do not truncate each other (strictly-greater rule)', () => {
    // status move + agent assignment at the same ms: both windows run the full 72 h
    const b = issue()
      .moveTo(AT, S.build)
      .assignAgent(AT)
      .comment(AT + 60 * H, 'bob', { questions: 1 });
    const out = computeInstances(b.build(), ctx);
    expect(out.map((i) => i.to)).toEqual(['build', 'agent']);
    expect(out.map((i) => i.questions)).toEqual([1, 1]);
  });

  it('F-SIG-x06 each handoff of a long chain only sees its own slice of the history (no leakage)', () => {
    const b = issue()
      .moveTo(T0 + 10 * H, S.build)
      .comment(T0 + 11 * H, 'bob', { questions: 1 })
      .moveTo(T0 + 20 * H, S.review)
      .scope(T0 + 21 * H, 'summary', 1, 2)
      .moveTo(T0 + 30 * H, S.verify)
      .flag(T0 + 31 * H, true);
    const out = computeInstances(b.build(), ctx);
    expect(out.map((i) => i.signals.join('+'))).toEqual(['clarify', 'scope', 'blocked']);
  });
});
