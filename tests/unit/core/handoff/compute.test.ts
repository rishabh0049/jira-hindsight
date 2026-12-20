import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { computeInstances } from '@/core/handoff';
import { SIGNALS, STAGE_ORDER } from '@/core/constants';
import { InvariantError } from '@/shared/result';
import { instanceKey } from '@/core/types';
import type {
  CommentSig,
  DetectContext,
  Instance,
  NormIssue,
  RealStageId,
  Signal,
} from '@/core/types';
import { checkProperty } from '@tests/support/prop';
import { H, S, S2, T0, detectCtx, issue, testStageOf, tok } from '@tests/support/normBuilders';

describe('computeInstances — output contract', () => {
  const ctx = detectCtx({
    masksAt: (_i, at) => ({ present: (at - T0) / H, detect: 0b1111111111 }),
    bulkToken: (actor, at) => `bk:${actor}:${at}`,
  });
  const b = issue('4711')
    .moveTo(T0 + 1 * H, S.build, { actor: 'bob' })
    .moveTo(T0 + 2 * H, S.review, { actor: 'carol' });

  it('F-HO-30 shape: ids, flags, masks at the handoff time, bulk token from the actor, finalizer-owned flags false', () => {
    const out = computeInstances(b.build(), ctx);
    expect(out).toEqual([
      {
        issueId: '4711',
        at: T0 + 1 * H,
        from: 'define',
        to: 'build',
        closed: true,
        bulk: false,
        exposed: false,
        signals: [],
        questions: 0,
        reassignCount: 0,
        score: 0,
        present: 1,
        detect: 1023,
        bk: `bk:${tok('bob')}:${T0 + 1 * H}`,
      },
      {
        issueId: '4711',
        at: T0 + 2 * H,
        from: 'build',
        to: 'review',
        closed: true,
        bulk: false,
        exposed: false,
        signals: [],
        questions: 0,
        reassignCount: 0,
        score: 0,
        present: 2,
        detect: 1023,
        bk: `bk:${tok('carol')}:${T0 + 2 * H}`,
      },
    ]);
  });

  it('F-HO-31 masksAt is called once per instance with (issue, instance.at)', () => {
    const masksAt = vi.fn((_i: NormIssue, _at: number) => ({ present: 0, detect: 0 }));
    const issueValue = b.build();
    computeInstances(issueValue, detectCtx({ masksAt }));
    expect(masksAt.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [issueValue, T0 + 1 * H],
      [issueValue, T0 + 2 * H],
    ]);
  });

  it('F-HO-32 deterministic and pure: same input ⇒ deep-equal output; the input is not mutated', () => {
    const input = b.moveTo(T0 + 1, S.define, { from: S.review }).build();
    const snapshot = structuredClone(input);
    const a = computeInstances(input, ctx);
    const c = computeInstances(input, ctx);
    expect(c).toEqual(a);
    expect(input).toEqual(snapshot);
  });

  it('F-HO-33 output is sorted by (at, from, to) with unique instance keys', () => {
    const out = computeInstances(
      issue()
        .moveTo(T0 + 1 * H, S.build)
        .assignAgent(T0 + 1 * H)
        .moveTo(T0 + 2 * H, S.review)
        .build(),
      detectCtx(),
    );
    expect(out.map((i) => `${i.at - T0}:${i.from}>${i.to}`)).toEqual([
      `${H}:define>build`,
      `${H}:build>agent`,
      `${2 * H}:build>review`,
    ]);
    expect(new Set(out.map(instanceKey)).size).toBe(out.length);
  });

  it('F-HO-34 no handoffs ⇒ empty array (and masksAt is never called)', () => {
    const masksAt = vi.fn((_i: NormIssue, _at: number) => ({ present: 0, detect: 0 }));
    expect(computeInstances(issue().build(), detectCtx({ masksAt }))).toEqual([]);
    expect(masksAt).not.toHaveBeenCalled();
  });

  it('F-HO-35 instances older than lookbackStart are still returned (the caller drops them)', () => {
    const out = computeInstances(b.build(), detectCtx({ lookbackStart: T0 + 100 * H }));
    expect(out).toHaveLength(2);
  });

  it.each([0, -1, Number.NaN, Infinity])(
    'F-HO-36 an invalid windowMs (%s) is a programmer error, not a silent all-pending run',
    (windowMs) => {
      expect(() => computeInstances(b.build(), detectCtx({ windowMs }))).toThrow(InvariantError);
    },
  );

  it('F-HO-37 a non-finite `now` is a programmer error', () => {
    expect(() => computeInstances(b.build(), detectCtx({ now: Number.NaN }))).toThrow(
      InvariantError,
    );
  });
});

describe('computeInstances — scenarios from plan/09', () => {
  it('EC-07/09 realistic life-cycle: clean handoff, ping-pong bounce, reopen, agent hand-off with clarification', () => {
    const issueValue = issue('77')
      .moveTo(T0 + 1 * H, S.build, { actor: 'pm' })
      .moveTo(T0 + 10 * H, S.review, { actor: 'dev' })
      .moveTo(T0 + 12 * H, S.build, { actor: 'rev' }) // bounce on build>review
      .moveTo(T0 + 20 * H, S.review, { actor: 'dev' })
      .moveTo(T0 + 22 * H, S.verify, { actor: 'rev' })
      .moveTo(T0 + 30 * H, S.done, { actor: 'qa' })
      .moveTo(T0 + 31 * H, S.build, { actor: 'qa' }) // reopen on verify>done
      .assignAgent(T0 + 32 * H, 'copilot', { actor: 'dev' })
      .comment(T0 + 33 * H, 'copilot', { type: 'app', agent: true, questions: 2 })
      .scope(T0 + 34 * H, 'description', 200, 400)
      .build();
    const out = computeInstances(issueValue, detectCtx());
    expect(out.map((i) => `${i.from}>${i.to}:${i.signals.join('+') || '-'}:${i.score}`)).toEqual([
      'define>build:-:0',
      'build>review:bounce:35',
      'build>review:-:0',
      'review>verify:-:0',
      'verify>done:reopen:35',
      'build>agent:clarify+scope:35',
    ]);
  });

  it('EC-08 only the most recent handoff of a live issue is pending', () => {
    const issueValue = issue()
      .moveTo(T0 + 1 * H, S.build)
      .moveTo(T0 + 100 * H, S.review)
      .build();
    const out = computeInstances(issueValue, detectCtx({ now: T0 + 110 * H }));
    expect(out.map((i) => i.closed)).toEqual([true, false]);
  });

  it('EC-14 masks pass through untouched whatever the feature detectability', () => {
    const out = computeInstances(
      issue()
        .moveTo(T0 + H, S.build)
        .build(),
      detectCtx({ masksAt: () => ({ present: 0b101, detect: 0b111 }) }),
    );
    expect(out[0]).toMatchObject({ present: 5, detect: 7 });
  });
});

// ───────────────────────── Differential test against a brute-force reference ─────────────────────────

/** Straight transcription of plan/04 §5–§7 using nested scans only — no binary search, no shared helpers. */
function reference(issueValue: NormIssue, ctx: DetectContext): Instance[] {
  const order = (s: string): number => (s === 'agent' ? 1000 : STAGE_ORDER[s as RealStageId]);
  const status = issueValue.statusEvents
    .map((e, idx) => ({ e, idx }))
    .sort((a, b) => a.e.at - b.e.at || a.e.hid - b.e.hid || a.idx - b.idx)
    .map((x) => x.e);
  const stageAt = (t: number): RealStageId | null => {
    let cur = testStageOf(issueValue.initialStatusId);
    for (const e of status) if (e.at <= t) cur = testStageOf(e.toId);
    return cur;
  };
  const raw: { at: number; from: RealStageId; to: string; actor: string }[] = [];
  for (const e of status) {
    const f = testStageOf(e.fromId);
    const t = testStageOf(e.toId);
    if (f === null || t === null || order(t) <= order(f)) continue;
    if (
      t === 'done' &&
      typeof e.resolutionAfter === 'string' &&
      ctx.excludedResolutions.has(e.resolutionAfter.toLowerCase())
    )
      continue;
    raw.push({ at: e.at, from: f, to: t, actor: e.actor });
  }
  const assignees = issueValue.assigneeEvents
    .map((e, idx) => ({ e, idx }))
    .sort((a, b) => a.e.at - b.e.at || a.e.hid - b.e.hid || a.idx - b.idx)
    .map((x) => x.e);
  for (const a of assignees) {
    if (!a.toIsAgent) continue;
    const f = stageAt(a.at);
    if (f === null || f === 'done') continue;
    raw.push({ at: a.at, from: f, to: 'agent', actor: a.actor });
  }
  raw.sort((a, b) => a.at - b.at || order(a.from) - order(b.from) || order(a.to) - order(b.to));
  const uniq = raw.filter((h, k) => {
    const p = raw[k - 1];
    return !(p?.at === h.at && p.from === h.from && p.to === h.to);
  });

  return uniq.map((h) => {
    const later = uniq.filter((x) => x.at > h.at).map((x) => x.at);
    const end = Math.min(h.at + ctx.windowMs, later.length ? Math.min(...later) : Infinity);
    const inWin = (t: number): boolean => t > h.at && t <= end;
    const base = h.to === 'agent' ? order(h.from) : order(h.to);
    const win = status.filter((e) => inWin(e.at));
    const isReopen = (e: (typeof status)[number]): boolean => {
      const f = testStageOf(e.fromId);
      const t = testStageOf(e.toId);
      return f === 'done' && t !== null && t !== 'done';
    };
    const reopen = h.to === 'done' && win.some(isReopen);
    const bounce =
      !reopen &&
      win.some((e) => {
        const t = testStageOf(e.toId);
        return !isReopen(e) && t !== null && order(t) < base;
      });
    let q = 0;
    for (const c of issueValue.comments.filter((c) => inWin(c.at))) {
      if (c.author === h.actor) continue;
      const ok =
        h.to === 'agent'
          ? c.authorType === 'atlassian' || c.isAgentAuthor
          : c.authorType === 'atlassian' && !c.isAgentAuthor;
      if (ok) q += c.questions;
    }
    q = Math.min(5, q);
    const scope = issueValue.scopeEvents
      .filter((s) => inWin(s.at))
      .some(
        (s) =>
          s.kind === 'summary' ||
          Math.abs(s.toLen - s.fromLen) >= Math.max(20, 0.1 * s.fromLen - 1e-9),
      );
    // an assignee event exactly at the next handoff (window cut by it) belongs to that handoff
    const cut = end === (later.length ? Math.min(...later) : Infinity);
    const n = issueValue.assigneeEvents.filter((a) => inWin(a.at) && !(cut && a.at === end)).length;
    const blocked = issueValue.flagEvents.some((f) => inWin(f.at) && f.set);
    const active: Record<Signal, boolean> = {
      bounce,
      reopen,
      clarify: q >= 1,
      scope,
      reassign: n >= 1,
      blocked,
    };
    const signals = SIGNALS.filter((s) => active[s]);
    let score = 0;
    if (bounce || reopen) score += 35;
    if (q >= 1) score += Math.min(25, 15 + 5 * (q - 1));
    if (scope) score += 15;
    score += n >= 2 ? 15 : n === 1 ? 10 : 0;
    if (blocked) score += 10;
    return {
      issueId: issueValue.id,
      at: h.at,
      from: h.from,
      to: h.to as Instance['to'],
      closed: ctx.now >= end,
      bulk: false,
      exposed: false,
      signals,
      questions: q,
      reassignCount: n,
      score: Math.min(100, score),
      present: 0,
      detect: 0,
      bk: ctx.bulkToken(h.actor as never, h.at),
    };
  });
}

const arbIssue = (): fc.Arbitrary<NormIssue> => {
  const statusId = fc.constantFrom(
    S.define,
    S.build,
    S.review,
    S.verify,
    S.release,
    S.done,
    S2.build,
    S2.done,
    S.unknown,
  );
  const hour = fc.integer({ min: 0, max: 60 });
  const actor = fc.constantFrom('a', 'b', 'c');
  const comment = fc.record({
    at: hour.map((h) => T0 + h * H),
    author: actor.map(tok),
    authorType: fc.constantFrom<CommentSig['authorType']>(
      'atlassian',
      'app',
      'customer',
      'unknown',
    ),
    questions: fc.integer({ min: 0, max: 5 }),
    isAgentAuthor: fc.boolean(),
  });
  return fc
    .record({
      initial: statusId,
      moves: fc.array(
        fc.record({
          at: hour.map((h) => T0 + h * H),
          hid: fc.integer({ min: 1, max: 40 }),
          actor: actor.map(tok),
          fromId: statusId,
          toId: statusId,
          resolutionAfter: fc.constantFrom(undefined, null, 'Done', 'Duplicate', "Won't Do"),
        }),
        { maxLength: 14 },
      ),
      assignees: fc.array(
        fc.record({
          at: hour.map((h) => T0 + h * H),
          hid: fc.integer({ min: 1, max: 40 }),
          actor: actor.map(tok),
          toId: fc.option(actor.map(tok), { nil: null }),
          toIsAgent: fc.boolean(),
        }),
        { maxLength: 8 },
      ),
      scopes: fc.array(
        fc.record({
          at: hour.map((h) => T0 + h * H),
          hid: fc.integer({ min: 1, max: 40 }),
          kind: fc.constantFrom<'description' | 'ac' | 'summary'>('description', 'ac', 'summary'),
          fromLen: fc.integer({ min: 0, max: 400 }),
          toLen: fc.integer({ min: 0, max: 400 }),
        }),
        { maxLength: 6 },
      ),
      flags: fc.array(
        fc.record({
          at: hour.map((h) => T0 + h * H),
          hid: fc.integer({ min: 1, max: 40 }),
          set: fc.boolean(),
        }),
        { maxLength: 5 },
      ),
      comments: fc.array(comment, { maxLength: 10 }),
    })
    .map((r) => ({
      ...issue('5150').build(),
      initialStatusId: r.initial,
      statusEvents: r.moves.map(({ resolutionAfter, ...m }) =>
        resolutionAfter === undefined ? m : { ...m, resolutionAfter },
      ),
      assigneeEvents: r.assignees,
      scopeEvents: r.scopes,
      flagEvents: r.flags,
      comments: r.comments,
    }));
};

describe('computeInstances — differential vs brute-force reference (property)', () => {
  it('F-HO-38 matches the reference implementation on random issues, windows and clocks (and is not vacuous)', async () => {
    const seen = { instances: 0, signalled: 0, pending: 0, signals: new Set<string>() };
    await checkProperty(
      fc.property(
        arbIssue(),
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 0, max: 120 }),
        (iss, windowH, nowH) => {
          const ctx = detectCtx({ windowMs: windowH * H, now: T0 + nowH * H });
          const got = computeInstances(iss, ctx);
          expect(got).toEqual(reference(iss, ctx));
          for (const i of got) {
            seen.instances++;
            if (i.signals.length > 0) seen.signalled++;
            if (!i.closed) seen.pending++;
            i.signals.forEach((s) => seen.signals.add(s));
          }
        },
      ),
      { numRuns: 1500 },
    );
    expect(seen.instances).toBeGreaterThan(1500);
    expect(seen.signalled).toBeGreaterThan(300);
    expect(seen.pending).toBeGreaterThan(50);
    expect([...seen.signals].sort()).toEqual([...SIGNALS].sort());
  });

  it('F-HO-39 structural invariants hold on random issues (sorted, unique, closed monotone in now, score matches signals)', async () => {
    await checkProperty(
      fc.property(
        arbIssue(),
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 40 }),
        (iss, nowH, extra) => {
          const early = computeInstances(iss, detectCtx({ now: T0 + nowH * H }));
          const late = computeInstances(iss, detectCtx({ now: T0 + (nowH + extra) * H }));
          expect(late.map(instanceKey)).toEqual(early.map(instanceKey));
          early.forEach((i, k) => {
            if (i.closed) expect(late[k]?.closed).toBe(true);
            // signals/score never depend on `now`
            expect({ ...late[k], closed: i.closed }).toEqual(i);
            expect(i.score).toBeGreaterThanOrEqual(0);
            expect(i.score).toBeLessThanOrEqual(100);
            expect(i.signals.includes('bounce') && i.signals.includes('reopen')).toBe(false);
          });
          for (let k = 1; k < early.length; k++)
            expect(early[k - 1]!.at).toBeLessThanOrEqual(early[k]!.at);
          expect(new Set(early.map(instanceKey)).size).toBe(early.length);
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe('computeInstances — scale sanity (linear in issue size)', () => {
  it('F-HO-40 an issue with 1,000 histories and 5,000 comments is processed well under a second', () => {
    const b = issue('9');
    for (let k = 1; k <= 1000; k++) {
      b.moveTo(T0 + k * H, k % 2 === 1 ? S.build : S.review, {
        from: k % 2 === 1 ? S.review : S.build,
      });
    }
    for (let k = 0; k < 5000; k++) b.comment(T0 + k * (H / 5), `u${k % 7}`, { questions: k % 3 });
    const issueValue = b.initial(S.define).build();
    const t = performance.now();
    const out = computeInstances(issueValue, detectCtx());
    const ms = performance.now() - t;
    expect(out.length).toBeGreaterThan(400);
    expect(ms).toBeLessThan(750);
  });
});
