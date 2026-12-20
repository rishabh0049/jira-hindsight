/**
 * Adversarial / fuzz suite for the pure domain: hostile ADF, unicode (RTL, emoji, combining marks, lone surrogates),
 * changelogs with tied timestamps, duplicates and arbitrary order, extreme sizes and huge numbers — plus an
 * end-to-end privacy sweep (nothing free-text or account-shaped may survive normalise → detect → aggregate → codec).
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkProperty } from '@tests/support/prop';
import {
  AC_FIELD,
  EPIC_FIELD,
  EST_FIELD,
  FLAG_FIELD,
  HOUR,
  MINUTE,
  T0,
  acChange,
  assigneeChange,
  attachmentChange,
  comment,
  componentChange,
  descriptionChange,
  estimateChange,
  fixVersionChange,
  flaggedChange,
  history,
  issue,
  labelsChange,
  linkChange,
  makeContext,
  moveChanges,
  parentChange,
  resolutionChange,
  statusChange,
  summaryChange,
} from '@tests/support/builders';
import { detectCtx } from '@tests/support/normBuilders';
import { instanceFactory, NOW } from '@tests/support/instanceBuilders';
import { deps as codecDeps, unlimited } from '@tests/unit/core/codec/helpers';
import { computeAggregates, mergeInstances, percentRounded } from '@/core/aggregate';
import { featureMasksAt, isSortedEvents, normalizeIssue } from '@/core/changelog';
import { decodeBlock, encodeBlock, fnv1a32, shardOf } from '@/core/codec';
import { packBlock } from '@/core/codec/block';
import { CONSTANTS, DAY_MS, FEATURE_BIT, SIGNALS } from '@/core/constants';
import { computeInstances, scoreInstance } from '@/core/handoff';
import { adfToText, countQuestions } from '@/core/text';
import { newcombeDiff, twoProportionZ, wilson } from '@/core/stats';
import { asActorTok, asIssueId } from '@/core/types';
import type { Instance, RealStageId } from '@/core/types';
import type { RawChangeItem, RawComment, RawHistory, RawIssue } from '@/core/raw';

// ───────────────────────────── arbitraries ─────────────────────────────

const NODE_TYPES = [
  'doc',
  'paragraph',
  'text',
  'hardBreak',
  'codeBlock',
  'blockquote',
  'inlineCard',
  'blockCard',
  'embedCard',
  'mention',
  'emoji',
  'status',
  'date',
  'media',
  'mediaSingle',
  'mediaGroup',
  'mediaInline',
  'table',
  'tableRow',
  'tableCell',
  'tableHeader',
  'bulletList',
  'orderedList',
  'listItem',
  'taskList',
  'taskItem',
  'decisionItem',
  'panel',
  'expand',
  'nestedExpand',
  'layoutSection',
  'layoutColumn',
  'heading',
  'rule',
  'extension',
  'inlineExtension',
  'bodiedExtension',
  'someFutureNode',
  '',
  'constructor',
  'toString',
  '__proto__',
] as const;

const UNICODE_ATOMS = [
  '?',
  '？',
  '؟',
  '¿',
  '!',
  '.',
  '\n',
  '\r\n',
  '\u2028',
  ' ',
  'a',
  'é',
  'e\u0301',
  'ب',
  'ع',
  'ю',
  '日本',
  '\u202E',
  '\u200F',
  '\u200D',
  '👩\u200D💻',
  '😀',
  '𝔘',
  '`',
  '```',
  '~~~',
  'http://x.y/z?',
  'www.a.b',
  'https://x.y?a=1',
  'unclear',
  'missing',
  'Not sure',
  'can you confirm',
  '\u0000',
  '\uFFFF',
] as const;

const arbText: fc.Arbitrary<string> = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 40 }),
  // every UTF-16 code unit, so LONE SURROGATES occur too
  fc.string({
    unit: fc.integer({ min: 0, max: 0xffff }).map((c) => String.fromCharCode(c)),
    maxLength: 40,
  }),
  fc.array(fc.constantFrom(...UNICODE_ATOMS), { maxLength: 14 }).map((parts) => parts.join('')),
);

const arbAttrs: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(null),
  arbText,
  fc.integer(),
  fc.record(
    {
      url: fc.oneof(arbText, fc.integer(), fc.constant(null)),
      text: fc.oneof(arbText, fc.integer(), fc.constant(null)),
      level: fc.integer(),
    },
    { requiredKeys: [] },
  ),
);

const { node: arbAdf } = fc.letrec<{ node: unknown; list: unknown[] }>((tie) => ({
  node: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc.constant(null),
    fc.integer(),
    fc.boolean(),
    arbText,
    tie('list'),
    fc.record(
      {
        type: fc.oneof(
          { weight: 6, arbitrary: fc.constantFrom(...NODE_TYPES) },
          arbText,
          fc.integer(),
        ),
        text: fc.oneof(arbText, fc.integer(), fc.constant(null)),
        attrs: arbAttrs,
        content: fc.oneof(
          { weight: 4, arbitrary: tie('list') },
          arbText,
          fc.constant(null),
          fc.integer(),
          tie('node'),
        ),
        marks: fc.array(fc.record({ type: arbText }), { maxLength: 2 }),
      },
      { requiredKeys: [] },
    ),
  ),
  list: fc.array(tie('node'), { maxLength: 4 }),
}));

const squash = (s: string): string => s.replace(/\s/g, '');
/** `needle` is a subsequence of `hay` (both whitespace-free). */
function isSubsequence(needle: string, hay: string): boolean {
  let j = 0;
  for (let i = 0; i < hay.length && j < needle.length; i += 1) {
    if (hay[i] === needle[j]) j += 1;
  }
  return j === needle.length;
}

// ───────────────────────────── ADF ─────────────────────────────

describe('adfToText — hostile documents', () => {
  it('never throws, always yields strings, never mutates its input; prose is always contained in full text', async () => {
    await checkProperty(
      fc.property(arbAdf, (doc) => {
        const snapshot = structuredClone(doc);
        const prose = adfToText(doc);
        const full = adfToText(doc, { full: true });
        expect(typeof prose).toBe('string');
        expect(typeof full).toBe('string');
        expect(doc).toEqual(snapshot);
        expect(adfToText(doc)).toBe(prose); // deterministic
        // prose mode only ever REMOVES material (code, quotes, cards, mentions…) relative to full mode
        expect(isSubsequence(squash(prose), squash(full))).toBe(true);
        const q = countQuestions(prose);
        expect(Number.isInteger(q) && q >= 0 && q <= CONSTANTS.MAX_QUESTIONS).toBe(true);
      }),
      { numRuns: 600 },
    );
  });

  it('prototype-pollution shaped keys inside nodes are inert', () => {
    const evil = JSON.parse(
      '{"type":"doc","__proto__":{"type":"text","text":"POLLUTED"},"content":[{"type":"paragraph","constructor":{"prototype":{"x":1}},"content":[{"type":"text","text":"ok"}]}]}',
    ) as unknown;
    expect(adfToText(evil)).toBe('ok\n');
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});

// ───────────────────────────── unicode text ─────────────────────────────

describe('countQuestions — unicode and metamorphic properties', () => {
  const noCode = (s: string): boolean => !s.includes('`') && !s.includes('~~~');

  it('is total, deterministic and capped on arbitrary unicode (RTL, emoji, combining marks, lone surrogates)', async () => {
    await checkProperty(
      fc.property(arbText, fc.array(arbText, { maxLength: 3 }), (text, extra) => {
        const n = countQuestions(text, extra);
        expect(Number.isInteger(n) && n >= 0 && n <= CONSTANTS.MAX_QUESTIONS).toBe(true);
        expect(countQuestions(text, extra)).toBe(n);
      }),
      { numRuns: 600 },
    );
  });

  it('appending one more question sentence adds exactly one (until the cap)', async () => {
    await checkProperty(
      fc.property(arbText.filter(noCode), (text) => {
        const base = countQuestions(text);
        expect(countQuestions(`${text}\nWhy is this late?`)).toBe(
          Math.min(CONSTANTS.MAX_QUESTIONS, base + 1),
        );
        expect(countQuestions(`${text}\nthis is unclear`)).toBe(
          Math.min(CONSTANTS.MAX_QUESTIONS, base + 1),
        );
        expect(countQuestions(`${text}\nAll done.`)).toBe(base);
      }),
      { numRuns: 400 },
    );
  });

  it('anything inside a closed code fence never counts', async () => {
    await checkProperty(
      fc.property(arbText.filter(noCode), (text) => {
        expect(countQuestions(`\`\`\`\n${text}\n\`\`\``)).toBe(0);
        expect(countQuestions(`~~~\n${text}\n~~~`)).toBe(0);
      }),
      { numRuns: 300 },
    );
  });

  it.each([
    ['RTL question mark', 'هل هذا جاهز؟', 1],
    ['RTL override + question', '\u202Eهل هذا جاهز؟', 1],
    ['RTL mark before the question mark', 'מוכן\u200F?', 1],
    ['full-width question mark', 'これは準備できていますか？', 1],
    ['emoji-only sentence has no content', '😀?', 0],
    ['ZWJ emoji sequence only', '👩\u200D💻?', 0],
    ['emoji after a real question', 'Ready? 🚀', 1],
    ['combining-mark word', 'e\u0301?', 1],
    [
      'CJK full stop is not a splitter, the whole line is one sentence',
      '準備できました。質問はありますか？',
      1,
    ],
    ['lone surrogate in the middle', 'ready\uD83D?', 1],
    ['NUL and BOM characters', '\u0000\uFEFFready?', 1],
  ])('%s', (_name, text, expected) => {
    expect(countQuestions(text)).toBe(expected);
  });

  it('extra lexicon terms work in non-Latin scripts and for emoji, with Unicode word boundaries', () => {
    expect(countQuestions('نحتاج توضيح', ['توضيح'])).toBe(1);
    expect(countQuestions('Пояснить, пожалуйста', ['пояснить'])).toBe(1);
    expect(countQuestions('ПОЯСНИТЕ это', ['пояснить'])).toBe(0); // different word form: no stemming
    expect(countQuestions('hmm 🤔', ['🤔'])).toBe(1);
    expect(countQuestions('aclaración', ['aclaracion'])).toBe(0); // no accent folding either
    expect(countQuestions('xaclaración', ['aclaración'])).toBe(0); // word boundary
  });
});

// ───────────────────────────── changelogs ─────────────────────────────

const TIMES = [
  T0,
  T0 + 1,
  T0 + MINUTE,
  T0 + HOUR,
  T0 + 3 * HOUR,
  T0 + 30 * HOUR,
  T0 + 80 * HOUR,
] as const;
const STATUS_IDS = ['1', '2', '3', '4', '5', '6', '999'] as const;
const ACCOUNTS = ['SECRETACC-a', 'SECRETACC-b', 'SECRETACC-c', 'SECRETACC-app'] as const;
const arbStatus = fc.constantFrom(...STATUS_IDS);
const arbAccount = fc.constantFrom(...ACCOUNTS);
const arbSecret: fc.Arbitrary<string> = arbText.map((t) => `SECRET ${t}`);
const arbSecretOrNull = fc.option(arbSecret, { nil: null });
const RESOLUTIONS = ['Done', "Won't Do", 'Duplicate', 'Fixed'] as const;

const arbItems: fc.Arbitrary<RawChangeItem[]> = fc.oneof(
  { weight: 8, arbitrary: fc.tuple(arbStatus, arbStatus).map(([f, t]) => [statusChange(f, t)]) },
  {
    weight: 3,
    arbitrary: fc
      .tuple(fc.option(arbAccount, { nil: null }), fc.option(arbAccount, { nil: null }))
      .map(([f, t]) => [assigneeChange(f, t, { fromName: 'SECRET Name', toName: 'SECRET Name' })]),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(arbSecretOrNull, arbSecretOrNull)
      .map(([f, t]) => [descriptionChange(f, t)]),
  },
  {
    weight: 1,
    arbitrary: fc.tuple(arbSecretOrNull, arbSecretOrNull).map(([f, t]) => [summaryChange(f, t)]),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(arbSecretOrNull, arbSecretOrNull)
      .map(([f, t]) => [acChange(AC_FIELD, f, t)]),
  },
  { weight: 1, arbitrary: fc.boolean().map((s) => [flaggedChange(s, FLAG_FIELD)]) },
  {
    weight: 2,
    arbitrary: fc
      .tuple(
        fc.option(fc.constantFrom(...RESOLUTIONS), { nil: null }),
        fc.option(fc.constantFrom(...RESOLUTIONS), { nil: null }),
      )
      .map(([f, t]) => [resolutionChange(f, t)]),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(
        fc.array(fc.constantFrom('SECRETlabel1', 'SECRETlabel2'), { maxLength: 2 }),
        fc.array(fc.constantFrom('SECRETlabel1', 'SECRETlabel3'), { maxLength: 3 }),
      )
      .map(([f, t]) => [labelsChange(f, t)]),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(fc.constantFrom('add', 'remove'), fc.constantFrom('comp', 'fix', 'link', 'att'))
      .map(([op, what]) => [
        what === 'comp'
          ? componentChange(op, 'SECRET comp')
          : what === 'fix'
            ? fixVersionChange(op, 'SECRET ver')
            : what === 'link'
              ? linkChange(op, 'SECRET-1')
              : attachmentChange(op, 'SECRET.png'),
      ]),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(
        fc.option(fc.integer({ min: 0, max: 20 }), { nil: null }),
        fc.option(fc.integer({ min: 0, max: 20 }), { nil: null }),
      )
      .map(([f, t]) => [estimateChange(EST_FIELD, f, t)]),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(
        fc.option(fc.constant('SECRET-7'), { nil: null }),
        fc.option(fc.constant('SECRET-8'), { nil: null }),
        fc.constantFrom('Parent', 'Epic Link'),
      )
      .map(([f, t, field]) => [
        parentChange(f, t, field, field === 'Epic Link' ? EPIC_FIELD : undefined),
      ]),
  },
  { weight: 1, arbitrary: fc.constant(moveChanges('OLD-1', 'PROJ-1')) },
);

interface World {
  raw: RawIssue;
  histories: RawHistory[];
  comments: RawComment[];
  now: number;
}

const arbWorld: fc.Arbitrary<World> = fc
  .record({
    histories: fc.array(
      fc.record({
        at: fc.constantFrom(...TIMES),
        author: fc.option(fc.constantFrom(...ACCOUNTS), { nil: null }),
        items: fc.array(arbItems, { minLength: 1, maxLength: 3 }).map((groups) => groups.flat()),
      }),
      { maxLength: 18 },
    ),
    comments: fc.array(
      fc.record({
        at: fc.constantFrom(...TIMES),
        author: fc.option(fc.constantFrom(...ACCOUNTS), { nil: null }),
        type: fc.constantFrom('atlassian', 'app', 'customer', null),
        body: fc.oneof(
          arbSecret,
          arbSecret.map((s) => ({
            version: 1,
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: `${s} is this ok?` }] }],
          })),
        ),
      }),
      { maxLength: 8 },
    ),
    status: arbStatus,
    assignee: fc.option(arbAccount, { nil: null }),
    description: fc.option(arbSecret, { nil: null }),
    labels: fc.array(fc.constantFrom('SECRETlabel1', 'SECRETlabel2'), { maxLength: 2 }),
    now: fc.constantFrom(T0 + 2 * HOUR, T0 + 40 * HOUR, T0 + 400 * HOUR),
  })
  .map(({ histories, comments, status, assignee, description, labels, now }) => {
    const raw = issue('10001', 'PROJ-1')
      .status(status)
      .assignee(assignee, assignee === 'SECRETACC-app' ? 'app' : 'atlassian')
      .description(description)
      .labels(labels)
      .summary('SECRET summary')
      .build();
    const hs = histories.map((h, i) => {
      const b = history(100 + i * 7).at(h.at);
      if (h.author === null) b.noAuthor();
      else b.by(h.author, h.author === 'SECRETACC-app' ? 'app' : 'atlassian');
      return b.add(...h.items).build();
    });
    const cs = comments.map((c, i) => {
      const b = comment(String(9000 + i * 5))
        .at(c.at)
        .body(c.body);
      if (c.author === null) b.noAuthor();
      else b.by(c.author, c.type);
      return b.build();
    });
    return { raw, histories: hs, comments: cs, now };
  });

const ctx = makeContext({
  fields: {
    acFieldId: AC_FIELD,
    estimateFieldIds: [EST_FIELD],
    flaggedFieldId: FLAG_FIELD,
    epicLinkFieldId: EPIC_FIELD,
  },
  agentAccountIds: new Set(['SECRETACC-c']),
});

const STAGE_BY_STATUS: Readonly<Record<string, RealStageId>> = {
  '1': 'define',
  '2': 'build',
  '3': 'review',
  '4': 'verify',
  '5': 'release',
  '6': 'done',
};
const stageOfTable = (id: string): RealStageId | null => STAGE_BY_STATUS[id] ?? null;

const detectAt = (now: number) =>
  detectCtx({ now, stageOf: stageOfTable, masksAt: featureMasksAt });

const norm = (w: World, hs: RawHistory[] = w.histories, cs: RawComment[] = w.comments) =>
  normalizeIssue(w.raw, hs, cs, ctx);

describe('normalizeIssue + computeInstances — order independence, ties and duplicates', () => {
  it('any permutation of histories and comments gives a deep-equal NormIssue and identical instances', async () => {
    await checkProperty(
      fc.property(
        arbWorld.chain((w) =>
          fc.tuple(
            fc.constant(w),
            fc.shuffledSubarray(w.histories, {
              minLength: w.histories.length,
              maxLength: w.histories.length,
            }),
            fc.shuffledSubarray(w.comments, {
              minLength: w.comments.length,
              maxLength: w.comments.length,
            }),
          ),
        ),
        ([w, hs, cs]) => {
          const a = norm(w);
          const b = norm(w, hs, cs);
          expect(b).toEqual(a);
          expect(computeInstances(b, detectAt(w.now))).toEqual(
            computeInstances(a, detectAt(w.now)),
          );
        },
      ),
      { numRuns: 400 },
    );
  });

  it('duplicated histories / comments (the bulk-changelog page overlap) change nothing', async () => {
    await checkProperty(
      fc.property(
        arbWorld.chain((w) =>
          fc.tuple(
            fc.constant(w),
            fc.shuffledSubarray(w.histories),
            fc.shuffledSubarray(w.comments),
            fc.boolean(),
          ),
        ),
        ([w, dupH, dupC, dupFirst]) => {
          const base = norm(w);
          const hs = dupFirst ? [...dupH, ...w.histories] : [...w.histories, ...dupH];
          const cs = dupFirst ? [...dupC, ...w.comments] : [...w.comments, ...dupC];
          expect(norm(w, hs, cs)).toEqual(base);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('the NormIssue event streams are always ordered by (at, hid), finite and well-formed', async () => {
    await checkProperty(
      fc.property(arbWorld, (w) => {
        const n = norm(w);
        for (const list of [n.statusEvents, n.assigneeEvents, n.scopeEvents, n.flagEvents]) {
          expect(isSortedEvents(list)).toBe(true);
          for (const e of list) expect(Number.isFinite(e.at) && Number.isFinite(e.hid)).toBe(true);
        }
        for (const c of n.comments)
          expect(c.questions >= 0 && c.questions <= CONSTANTS.MAX_QUESTIONS).toBe(true);
        for (const i of computeInstances(n, detectAt(w.now))) {
          expect(Number.isInteger(i.score) && i.score >= 0 && i.score <= 100).toBe(true);
          expect(i.signals.every((s) => SIGNALS.includes(s))).toBe(true);
          expect(i.signals.includes('bounce') && i.signals.includes('reopen')).toBe(false);
          expect(i.present & ~i.detect).toBe(0);
        }
      }),
      { numRuns: 400 },
    );
  });

  it('shuffling the NormIssue event arrays themselves (distinct hids) does not change the instances', async () => {
    /** Permutes whole (at, hid) groups: events of ONE history keep their relative (item) order, as they do in real data. */
    const groupShuffle = <T extends { at: number; hid: number }>(
      events: readonly T[],
    ): fc.Arbitrary<T[]> => {
      const groups = new Map<string, T[]>();
      for (const e of events) {
        const key = `${e.at}:${e.hid}`;
        groups.set(key, [...(groups.get(key) ?? []), e]);
      }
      const keys = [...groups.keys()];
      return fc
        .shuffledSubarray(keys, { minLength: keys.length, maxLength: keys.length })
        .map((order) => order.flatMap((k) => groups.get(k) ?? []));
    };
    await checkProperty(
      fc.property(
        arbWorld.chain((w) => {
          const n = norm(w);
          return fc.tuple(
            fc.constant(w),
            groupShuffle(n.statusEvents),
            groupShuffle(n.assigneeEvents),
            groupShuffle(n.scopeEvents),
            fc.shuffledSubarray(n.comments, {
              minLength: n.comments.length,
              maxLength: n.comments.length,
            }),
          );
        }),
        ([w, status, assignee, scope, cs]) => {
          const n = norm(w);
          const shuffled = {
            ...n,
            statusEvents: status,
            assigneeEvents: assignee,
            scopeEvents: scope,
            comments: cs,
          };
          expect(computeInstances(shuffled, detectAt(w.now))).toEqual(
            computeInstances(n, detectAt(w.now)),
          );
        },
      ),
      { numRuns: 300 },
    );
  });

  it('EVERY event at one single millisecond: order falls back to the numeric history id, never to input order', () => {
    const base = T0 + HOUR;
    const hs = [
      history(30).at(base).status('2', '3').build(), // build → review   (hid 30, last)
      history(10).at(base).status('1', '2').build(), // define → build   (hid 10, first)
      history(20).at(base).assignee(null, 'SECRETACC-c').build(),
    ];
    const w = {
      raw: issue('10001', 'PROJ-1').status('3').build(),
      histories: hs,
      comments: [],
      now: T0 + 400 * HOUR,
    };
    const forward = norm(w, hs);
    const backward = norm(w, [...hs].reverse());
    expect(backward).toEqual(forward);
    expect(forward.statusEvents.map((e) => `${e.fromId}>${e.toId}`)).toEqual(['1>2', '2>3']);
    const out = computeInstances(forward, detectAt(w.now));
    expect(out.map((i) => `${i.from}>${i.to}`)).toEqual([
      'define>build',
      'build>review',
      'review>agent',
    ]);
  });
});

// ───────────────────────────── privacy sweep ─────────────────────────────

describe('end-to-end privacy: no free text or account id survives the pure pipeline', () => {
  const hashCtx = makeContext({
    ...ctx,
    tokenize: (accountId: string) => asActorTok(`a${fnv1a32(accountId).toString(16)}`),
  });

  it('normalise → instances → aggregate → guard/replay digests → codec contain none of the injected secrets', async () => {
    await checkProperty(
      fc.property(arbWorld, (w) => {
        const n = normalizeIssue(w.raw, w.histories, w.comments, hashCtx);
        const dctx = {
          ...detectAt(w.now),
          bulkToken: (actor: string, at: number) => `${actor}@${Math.floor(at / 60_000)}`,
        };
        const inst = computeInstances(n, dctx);
        const published = inst.map(({ bk: _bk, ...rest }) => rest as Instance);
        const { agg, guard, replay } = computeAggregates(published, {
          now: w.now,
          windowMs: 72 * HOUR,
          lossThreshold: 25,
          lookbackDays: 90,
          installAt: null,
        });
        const packed = packBlock(published);
        const enc = encodeBlock(published, unlimited);
        const decoded = enc.success ? decodeBlock(enc.data, unlimited) : enc;
        const blob = JSON.stringify({ n, inst, agg, guard, replay, packed });
        expect(blob).not.toContain('SECRET');
        expect(blob).not.toMatch(/acc-|Beeblebrox/);
        // published instances never carry the bulk token, and the codec round-trips them exactly
        expect(published.every((i) => !('bk' in i))).toBe(true);
        expect(packed.success).toBe(true);
        expect(decoded.success && decoded.data).toEqual(published);
      }),
      { numRuns: 250 },
    );
  });
});

// ───────────────────────────── extreme sizes and numbers ─────────────────────────────

describe('extreme inputs', () => {
  it('zero and one instance everywhere', () => {
    const p = {
      now: NOW,
      windowMs: 72 * HOUR,
      lossThreshold: 25,
      lookbackDays: 90,
      installAt: null,
    };
    for (const list of [[], [instanceFactory().inst()]] as Instance[][]) {
      const { agg, guard, replay } = computeAggregates(list, p);
      expect(JSON.stringify([agg, guard, replay])).not.toMatch(/NaN|Infinity|null,null/);
      expect(
        mergeInstances([], list, new Set(), { now: NOW, windowMs: 72 * HOUR, lookbackDays: 90 }),
      ).toHaveLength(list.length);
      const enc = encodeBlock(list, codecDeps);
      expect(enc.success && decodeBlock(enc.data, codecDeps)).toMatchObject({ success: true });
    }
  });

  it('100,000 distinct issues: merge → aggregate → block codec stay correct, finite and fast', () => {
    const N = 100_000;
    let s = 12345;
    const rnd = (): number => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    const EDGES: readonly (readonly [Instance['from'], Instance['to']])[] = [
      ['define', 'build'],
      ['build', 'review'],
      ['review', 'verify'],
      ['verify', 'release'],
      ['build', 'agent'],
    ];
    const list: Instance[] = Array.from({ length: N }, (_, i) => {
      const [from, to] = EDGES[i % EDGES.length] ?? EDGES[0] ?? ['define', 'build'];
      const loss = rnd() < 0.2;
      return {
        issueId: asIssueId(String(10_000 + i)),
        at: NOW - Math.floor(rnd() * 80 * DAY_MS),
        from,
        to,
        closed: rnd() > 0.02,
        bulk: rnd() < 0.01,
        exposed: rnd() < 0.3,
        signals: loss ? ['bounce'] : [],
        questions: 0,
        reassignCount: 0,
        score: loss ? 35 : 0,
        present: Math.floor(rnd() * 1024),
        detect: 1023,
      };
    });
    const t0 = performance.now();
    const merged = mergeInstances([], list, new Set(), {
      now: NOW,
      windowMs: 72 * HOUR,
      lookbackDays: 90,
    });
    const { agg } = computeAggregates(merged, {
      now: NOW,
      windowMs: 72 * HOUR,
      lossThreshold: 25,
      lookbackDays: 90,
      installAt: NOW - 60 * DAY_MS,
    });
    const enc = encodeBlock(merged, unlimited);
    const dec = enc.success ? decodeBlock(enc.data, unlimited) : enc;
    const elapsed = performance.now() - t0;

    expect(merged).toHaveLength(N);
    expect(agg.overall.n + agg.overall.pending).toBe(merged.filter((i) => !i.bulk).length);
    expect(agg.edges).toHaveLength(5);
    expect(JSON.stringify(agg)).not.toMatch(/NaN|Infinity/);
    expect(dec.success && dec.data).toEqual(merged);
    expect(elapsed).toBeLessThan(15_000);
    // a block of 100k instances is far beyond the 200 KiB value cap: refused with STORAGE_LIMIT, nothing published
    const capped = encodeBlock(merged, codecDeps);
    expect(!capped.success && capped.error.code).toBe('STORAGE_LIMIT');
    // shard routing stays balanced on this id range
    const shards = new Array<number>(CONSTANTS.SHARDS).fill(0);
    for (const i of merged) shards[shardOf(i.issueId)] = (shards[shardOf(i.issueId)] ?? 0) + 1;
    expect(Math.max(...shards) / Math.min(...shards)).toBeLessThan(1.15);
  });

  it('huge and non-finite numbers never escape the documented ranges', async () => {
    const nums = [
      0,
      1,
      -1,
      0.5,
      1e9,
      2 ** 31,
      2 ** 53,
      1e300,
      Number.MAX_VALUE,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const q of nums) {
      for (const r of nums) {
        const score = scoreInstance({ signals: SIGNALS, questions: q, reassignCount: r });
        expect(Number.isInteger(score) && score >= 0 && score <= 100).toBe(true);
        // every signal present: 35 + (15..25) + 15 + (10..15) + 10, i.e. 85..100 whatever the counts
        expect(score).toBeGreaterThanOrEqual(85);
        if (Number.isFinite(q) && q >= 3 && Number.isFinite(r) && r >= 2) expect(score).toBe(100);
        const one = scoreInstance({
          signals: ['clarify', 'reassign'],
          questions: q,
          reassignCount: r,
        });
        expect(one).toBeGreaterThanOrEqual(25);
        expect(one).toBeLessThanOrEqual(40);
      }
    }
    await checkProperty(
      fc.property(
        fc.integer({ min: 0, max: 2 ** 40 }),
        fc.integer({ min: 1, max: 2 ** 40 }),
        (k0, n) => {
          const k = k0 % (n + 1);
          const ci = wilson(k, n);
          expect(ci).not.toBeNull();
          const [lo, hi] = ci ?? [0, 0];
          expect(lo).toBeGreaterThanOrEqual(0);
          expect(hi).toBeLessThanOrEqual(1);
          expect(lo).toBeLessThanOrEqual(k / n + 1e-12);
          expect(hi).toBeGreaterThanOrEqual(k / n - 1e-12);
          const t = twoProportionZ(k, n, n - k, n);
          expect(Number.isFinite(t.z) && t.p >= 0 && t.p <= 1).toBe(true);
          const d = newcombeDiff(k, n, n - k, n);
          expect(d && d[0] >= -1 && d[1] <= 1 && d[0] <= d[1]).toBe(true);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('percentRounded is exact round-half-up for any realistic count (vs BigInt)', async () => {
    await checkProperty(
      fc.property(fc.integer({ min: 0, max: 1e9 }), fc.integer({ min: 1, max: 1e9 }), (k0, n) => {
        const k = k0 % (n + 1);
        const exact = Number((200n * BigInt(k) + BigInt(n)) / (2n * BigInt(n)));
        expect(percentRounded(k, n)).toBe(exact);
      }),
      { numRuns: 500 },
    );
  });

  it('extreme timestamps and ids in the block codec fail as Results (never throw) or round-trip exactly', () => {
    const f = instanceFactory();
    const ok = f.inst({ at: Number.MAX_SAFE_INTEGER, issueId: String(Number.MAX_SAFE_INTEGER) });
    const enc = encodeBlock([ok], codecDeps);
    expect(enc.success && decodeBlock(enc.data, codecDeps)).toMatchObject({
      success: true,
      data: [ok],
    });
    for (const bad of [
      f.inst({ at: 2 ** 53 }),
      f.inst({ at: -1 }),
      f.inst({ at: Number.NaN }),
      f.inst({ at: Number.POSITIVE_INFINITY }),
      f.inst({ issueId: String(2 ** 53) }),
      f.inst({ issueId: '007' }),
      f.inst({ issueId: '' }),
      f.inst({ score: 101 }),
      f.inst({ score: 1.5 }),
      f.inst({ questions: 256 }),
    ]) {
      const r = encodeBlock([bad], codecDeps);
      expect(r.success).toBe(false);
      expect(!r.success && r.error.code).toBe('INTERNAL');
    }
    expect(Number.isFinite(FEATURE_BIT.assignee_set)).toBe(true);
  });
});
