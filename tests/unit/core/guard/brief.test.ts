import { describe, expect, it } from 'vitest';
import { evidenceText } from '@/core/aggregate';
import type {
  EdgeChecklist,
  GuardDigest,
  GuardEdgeDigest,
  LearnedItem,
  SignalStat,
} from '@/core/aggregate';
import { BASELINE_EVIDENCE, buildBrief, nextStageOf, tierFor } from '@/core/guard';
import type { BriefInput } from '@/core/guard';
import { CONSTANTS, FEATURE_BIT, FEATURE_LABELS, SIGNAL_LABELS } from '@/core/constants';
import type { EdgeId, FeatureId, RealStageId } from '@/core/types';
import { riskRatio } from '@/core/stats';
import { ALL_FEATURES_MASK, featureMask, NOW } from '@tests/support/instanceBuilders';

// ───────────── digest builders ─────────────
function learned(feature: FeatureId, kM: number, nM: number, kP: number, nP: number): LearnedItem {
  return {
    feature,
    label: FEATURE_LABELS[feature],
    rateMissing: kM / nM,
    ratePresent: kP / nP,
    nM,
    kM,
    nP,
    kP,
    rr: riskRatio(kM, nM, kP, nP),
    rd: kM / nM - kP / nP,
    p: 0.001,
    evidence: evidenceText(feature, kM, nM, kP, nP),
  };
}

const sig = (signal: SignalStat['signal'], count: number, n: number): SignalStat => ({
  signal,
  count,
  rate: count / n,
});

function edgeDigest(
  edgeId: EdgeId,
  n: number,
  k: number,
  items: LearnedItem[],
  over: Partial<GuardEdgeDigest> & { rateCompliant?: EdgeChecklist['rateCompliant'] } = {},
): GuardEdgeDigest {
  const { rateCompliant, ...rest } = over;
  return {
    edgeId,
    n,
    k,
    rate: k / n,
    checklist: {
      baseline: items.length === 0,
      items,
      baselineFeatures: items.length === 0 ? ['description_ok'] : [],
      rateCompliant: rateCompliant ?? null,
      tested: 10,
      degenerate: [],
    },
    signals: [sig('bounce', 20, n), sig('clarify', 10, n)],
    exampleIssueIds: ['101', '102', '103'],
    ...rest,
  };
}

const digestOf = (...edges: GuardEdgeDigest[]): GuardDigest => ({
  v: 1,
  computedAt: NOW,
  edges: Object.fromEntries(edges.map((e) => [e.edgeId, e])),
});

const input = (over: Partial<BriefInput> = {}): BriefInput => ({
  currentStage: 'define',
  present: ALL_FEATURES_MASK,
  detect: ALL_FEATURES_MASK,
  digest: null,
  agentEdgeEnabled: true,
  ...over,
});

const AC = FEATURE_BIT.acceptance_criteria;

describe('nextStageOf (G-BR next stage)', () => {
  it('smallest order greater than current among {build, review, verify, release, done}', () => {
    const table: [RealStageId, RealStageId | null][] = [
      ['define', 'build'],
      ['build', 'review'],
      ['review', 'verify'],
      ['verify', 'release'],
      ['release', 'done'],
      ['done', null],
    ];
    for (const [cur, next] of table) expect(nextStageOf(cur)).toBe(next);
  });
});

describe('tierFor — exact integer thresholds (G-BR-tier)', () => {
  const edge = (k: number, n: number) => ({ k, n });
  it('High ⇔ est ≥ 0.40 and ≥ 1.5·edge; boundaries inclusive', () => {
    expect(tierFor({ k: 40, n: 100 }, edge(20, 100))).toBe('High'); // .40 vs max(.40, .30)
    expect(tierFor({ k: 39, n: 100 }, edge(20, 100))).toBe('Medium'); // .39 < .40
    expect(tierFor({ k: 40, n: 100 }, edge(30, 100))).toBe('Medium'); // 1.5×.30 = .45
    expect(tierFor({ k: 45, n: 100 }, edge(30, 100))).toBe('High'); // exactly 1.5× edge
    expect(tierFor({ k: 44, n: 100 }, edge(30, 100))).toBe('Medium');
  });
  it('Medium ⇔ est ≥ 0.20 and ≥ 1.2·edge; Low otherwise', () => {
    expect(tierFor({ k: 20, n: 100 }, edge(10, 100))).toBe('Medium'); // .20 vs max(.20,.12)
    expect(tierFor({ k: 19, n: 100 }, edge(10, 100))).toBe('Low');
    expect(tierFor({ k: 36, n: 100 }, edge(30, 100))).toBe('Medium'); // exactly 1.2× edge
    expect(tierFor({ k: 35, n: 100 }, edge(30, 100))).toBe('Low');
    expect(tierFor({ k: 0, n: 50 }, edge(0, 50))).toBe('Low');
  });
  it('G-BR-float-trap: exact where the naive float comparison is wrong (1.5×0.4 = 0.6000000000000001)', () => {
    expect(24 / 40 >= 1.5 * (6 / 15)).toBe(false); // naive: "not High"
    expect(tierFor({ k: 24, n: 40 }, edge(6, 15))).toBe('High'); // exact: .6 ≥ .6
    expect(14 / 40 >= 1.2 * (7 / 24)).toBe(false); // naive: "not Medium"
    expect(tierFor({ k: 14, n: 40 }, edge(7, 24))).toBe('Medium'); // exact: .35 ≥ .35
  });
  it('estimate equal to the edge rate can never raise the tier above Low', () => {
    for (const [k, n] of [
      [1, 15],
      [7, 15],
      [15, 30],
      [29, 30],
      [30, 30],
    ] as const) {
      expect(tierFor({ k, n }, { k, n })).toBe('Low');
    }
  });
});

describe('buildBrief — no next stage (EC)', () => {
  it('G-BR-1 a done issue ⇒ tier None, next null, "Already done", no items/examples', () => {
    const { brief, exampleIssueIds } = buildBrief(
      input({ currentStage: 'done', digest: digestOf(edgeDigest('define>build', 50, 10, [])) }),
    );
    expect(brief).toMatchObject({
      stage: 'done',
      next: null,
      edgeId: null,
      tier: 'None',
      baseline: false,
      partial: false,
      items: [],
      commonSignals: [],
      exampleKeys: [],
      note: 'Already done',
      estimate: {
        missingRate: null,
        nMissing: null,
        completeRate: null,
        nComplete: null,
        edgeRate: null,
      },
    });
    expect(exampleIssueIds).toEqual([]);
  });

  it('G-BR-2 an unmapped status (stage null) ⇒ tier None with an honest note (not "Already done")', () => {
    const { brief } = buildBrief(input({ currentStage: null }));
    expect(brief.tier).toBe('None');
    expect(brief.stage).toBeNull();
    expect(brief.next).toBeNull();
    expect(brief.note).toBe('No handoff brief: this status is not mapped to a stage');
  });

  it('G-BR-3 target "agent" from done / unmapped is also None', () => {
    expect(buildBrief(input({ currentStage: 'done', target: 'agent' })).brief.tier).toBe('None');
    expect(buildBrief(input({ currentStage: null, target: 'agent' })).brief.tier).toBe('None');
  });
});

describe('buildBrief — baseline-only (no snapshot / thin data)', () => {
  it('G-BR-4 digest null ⇒ Baseline, partial=true, static list for the target stage, present/missing from masks', () => {
    const { brief, exampleIssueIds } = buildBrief(
      input({
        digest: null,
        present: featureMask(['description_ok', 'estimate']),
        detect: ALL_FEATURES_MASK & ~FEATURE_BIT.parent_link,
      }),
    );
    expect(brief).toMatchObject({
      stage: 'define',
      next: 'build',
      edgeId: 'define>build',
      tier: 'Baseline',
      baseline: true,
      partial: true,
      commonSignals: [],
      exampleKeys: [],
    });
    expect(brief.estimate).toEqual({
      missingRate: null,
      nMissing: null,
      completeRate: null,
      nComplete: null,
      edgeRate: null,
    });
    // *>build baseline: acceptance_criteria, description_ok, estimate, parent_link; missing first, undetectable last
    expect(brief.items.map((i) => [i.feature, i.present])).toEqual([
      ['acceptance_criteria', false],
      ['description_ok', true],
      ['estimate', true],
      ['parent_link', null],
    ]);
    expect(brief.items.every((i) => i.evidence === BASELINE_EVIDENCE)).toBe(true);
    expect(brief.note).toContain('Please add before handing over: Acceptance criteria');
    expect(brief.note).toContain('Checklist: baseline');
    expect(exampleIssueIds).toEqual([]);
  });

  it('G-BR-5 digest present but edge absent ⇒ Baseline, partial=false', () => {
    const { brief } = buildBrief(
      input({ digest: digestOf(edgeDigest('build>review', 50, 10, [])) }),
    );
    expect(brief).toMatchObject({
      tier: 'Baseline',
      baseline: true,
      partial: false,
      edgeId: 'define>build',
    });
    expect(brief.estimate.edgeRate).toBeNull();
  });

  it('G-BR-6 edge n < MIN_SUPPORT ⇒ Baseline with NO rate, signals or examples (noise is not evidence)', () => {
    const d = edgeDigest('define>build', CONSTANTS.MIN_SUPPORT - 1, 7, [], {
      exampleIssueIds: ['9'],
    });
    const { brief, exampleIssueIds } = buildBrief(input({ digest: digestOf(d) }));
    expect(brief.tier).toBe('Baseline');
    expect(brief.estimate.edgeRate).toBeNull();
    expect(brief.commonSignals).toEqual([]);
    expect(exampleIssueIds).toEqual([]);
  });

  it('G-BR-7 enough history but nothing learned ⇒ still Baseline, but edge rate, signals and examples are shown', () => {
    const d = edgeDigest('define>build', 40, 12, []);
    const { brief, exampleIssueIds } = buildBrief(input({ digest: digestOf(d) }));
    expect(brief).toMatchObject({ tier: 'Baseline', baseline: true, partial: false });
    expect(brief.estimate.edgeRate).toBe(0.3);
    expect(brief.commonSignals.map((s) => s.signal)).toEqual(['bounce', 'clarify']);
    expect(brief.commonSignals[0]).toEqual({
      signal: 'bounce',
      label: SIGNAL_LABELS.bounce,
      rate: 0.5,
    });
    expect(exampleIssueIds).toEqual(['101', '102', '103']);
    expect(brief.items.length).toBeGreaterThan(0);
  });

  it('G-BR-8 the digest edge baselineFeatures win over the static table (single source of truth for the list)', () => {
    const d = edgeDigest('define>build', 40, 12, []);
    d.checklist.baselineFeatures = ['labels', 'component'];
    const { brief } = buildBrief(input({ digest: digestOf(d), present: 0 }));
    expect(brief.items.map((i) => i.feature)).toEqual(['labels', 'component']);
  });
});

describe('buildBrief — learned checklist (G-BR-learned)', () => {
  const ac = learned('acceptance_criteria', 24, 40, 6, 60); // rateM .60 vs .10
  const est = learned('estimate', 10, 40, 8, 60); // rateM .25
  const edge = edgeDigest('define>build', 100, 20, [ac, est], {
    rateCompliant: { n: 45, k: 3, rate: 3 / 45 },
  });

  it('G-BR-9 missing items ⇒ estimate = MAX rateMissing over missing items (with its nM); tier from the exact rule', () => {
    const { brief, exampleIssueIds } = buildBrief(
      input({ digest: digestOf(edge), present: ALL_FEATURES_MASK & ~AC & ~FEATURE_BIT.estimate }),
    );
    expect(brief).toMatchObject({
      tier: 'High',
      baseline: false,
      partial: false,
      next: 'build',
      edgeId: 'define>build',
    });
    expect(brief.estimate).toEqual({
      missingRate: 0.6,
      nMissing: 40,
      completeRate: null,
      nComplete: null,
      edgeRate: 0.2,
    });
    // missing first, in checklist (RD) order; evidence carried through verbatim
    expect(brief.items.map((i) => [i.feature, i.present])).toEqual([
      ['acceptance_criteria', false],
      ['estimate', false],
    ]);
    expect(brief.items[0]?.evidence).toBe(
      'Acceptance criteria missing → 60% lost context vs 10% when present (n=24/40 vs 6/60)',
    );
    expect(brief.note).toContain('Please add before handing over: Acceptance criteria, Estimate');
    expect(exampleIssueIds).toEqual(['101', '102', '103']);
    expect(brief.commonSignals).toHaveLength(2);
  });

  it('G-BR-10 only the weaker item missing ⇒ that item’s rate drives the tier (Medium: .25 ≥ max(.20, .24))', () => {
    const { brief } = buildBrief(
      input({ digest: digestOf(edge), present: ALL_FEATURES_MASK & ~FEATURE_BIT.estimate }),
    );
    expect(brief.estimate.missingRate).toBe(0.25);
    expect(brief.estimate.nMissing).toBe(40);
    expect(brief.tier).toBe('Medium');
    expect(brief.items.map((i) => [i.feature, i.present])).toEqual([
      ['estimate', false],
      ['acceptance_criteria', true],
    ]);
  });

  it('G-BR-11 nothing missing ⇒ estimate = rateCompliant (with nC) and the tier is Low', () => {
    const { brief } = buildBrief(input({ digest: digestOf(edge), present: ALL_FEATURES_MASK }));
    expect(brief.estimate).toEqual({
      missingRate: null,
      nMissing: null,
      completeRate: 3 / 45,
      nComplete: 45,
      edgeRate: 0.2,
    });
    expect(brief.tier).toBe('Low');
    expect(brief.note).toContain('Nothing known to be missing');
    expect(brief.note).toContain('Already in place: Acceptance criteria, Estimate');
  });

  it('G-BR-12 nothing missing and rateCompliant unavailable ⇒ Low, with NO invented complete-rate numbers', () => {
    const noCompliant = edgeDigest('define>build', 100, 60, [ac], { rateCompliant: null });
    const { brief } = buildBrief(
      input({ digest: digestOf(noCompliant), present: ALL_FEATURES_MASK }),
    );
    expect(brief.tier).toBe('Low');
    expect(brief.estimate.completeRate).toBeNull();
    expect(brief.estimate.nComplete).toBeNull();
    expect(brief.estimate.edgeRate).toBe(0.6);
  });

  it('G-BR-13 a non-detectable item is present:null and is NOT counted as missing', () => {
    const { brief } = buildBrief(
      input({
        digest: digestOf(edge),
        present: ALL_FEATURES_MASK & ~AC & ~FEATURE_BIT.estimate,
        detect: ALL_FEATURES_MASK & ~AC, // AC absent AND undetectable (e.g. no such field)
      }),
    );
    expect(brief.items.map((i) => [i.feature, i.present])).toEqual([
      ['estimate', false],
      ['acceptance_criteria', null],
    ]);
    expect(brief.estimate.missingRate).toBe(0.25); // only `estimate` is missing
    expect(brief.note).not.toContain('Acceptance criteria');
  });

  it('G-BR-14 all learned items undetectable ⇒ treated as "nothing missing" (complete branch)', () => {
    const { brief } = buildBrief(input({ digest: digestOf(edge), present: 0, detect: 0 }));
    expect(brief.items.every((i) => i.present === null)).toBe(true);
    expect(brief.estimate.missingRate).toBeNull();
    expect(brief.estimate.completeRate).toBe(3 / 45);
  });

  it('G-BR-15 estimate ties are broken exactly (3/7 == 6/14) toward the better-ranked item; no float equality', () => {
    const a = learned('labels', 3, 15, 1, 40); // .20  (kM/nM)
    const x = learned('component', 6, 30, 1, 40); // .20 too
    const y = learned('estimate', 3, 7 + 8, 1, 40); // same as a
    const d = edgeDigest('define>build', 100, 5, [a, x, y]);
    const { brief } = buildBrief(input({ digest: digestOf(d), present: 0 }));
    expect(brief.estimate.nMissing).toBe(15); // first (labels), not the later equal ones
    const d2 = edgeDigest('define>build', 100, 5, [x, a]);
    expect(buildBrief(input({ digest: digestOf(d2), present: 0 })).brief.estimate.nMissing).toBe(
      30,
    );
  });

  it('G-BR-16 the brief copies digest arrays (callers cannot mutate the digest through it)', () => {
    const d = digestOf(edge);
    const { exampleIssueIds } = buildBrief(input({ digest: d }));
    exampleIssueIds.push('X');
    expect(d.edges['define>build']?.exampleIssueIds).toEqual(['101', '102', '103']);
  });

  it('G-BR-17 works from every current stage with its own edge', () => {
    const stages: [RealStageId, RealStageId][] = [
      ['build', 'review'],
      ['review', 'verify'],
      ['verify', 'release'],
      ['release', 'done'],
    ];
    for (const [from, to] of stages) {
      const e = edgeDigest(`${from}>${to}` as EdgeId, 50, 10, [learned('labels', 20, 30, 2, 40)]);
      const { brief } = buildBrief(input({ currentStage: from, digest: digestOf(e), present: 0 }));
      expect(brief.edgeId).toBe(`${from}>${to}`);
      expect(brief.next).toBe(to);
      expect(brief.tier).not.toBe('Baseline');
    }
  });
});

describe('buildBrief — AI-agent edge', () => {
  const agentEdge = edgeDigest('build>agent', 60, 25, [learned('description_ok', 18, 30, 5, 30)]);

  it('G-BR-18 target "agent" builds the {stage}>agent brief from the digest when enabled', () => {
    const { brief } = buildBrief(
      input({
        currentStage: 'build',
        target: 'agent',
        digest: digestOf(agentEdge),
        present: 0,
        agentEdgeEnabled: true,
      }),
    );
    expect(brief).toMatchObject({
      stage: 'build',
      next: 'agent',
      edgeId: 'build>agent',
      baseline: false,
    });
    expect(brief.estimate.missingRate).toBe(0.6);
    expect(brief.note).toContain('Build → AI agent');
  });

  it('G-BR-19 target "agent" with NO digest data still returns a baseline brief for the agent edge (also when disabled)', () => {
    for (const enabled of [true, false]) {
      const { brief } = buildBrief(
        input({
          currentStage: 'define',
          target: 'agent',
          digest: null,
          agentEdgeEnabled: enabled,
          present: 0,
        }),
      );
      expect(brief).toMatchObject({
        edgeId: 'define>agent',
        next: 'agent',
        tier: 'Baseline',
        baseline: true,
        partial: true,
      });
      // *>agent baseline: description_ok, acceptance_criteria, issue_links, attachment
      expect(brief.items.map((i) => i.feature)).toEqual([
        'description_ok',
        'acceptance_criteria',
        'issue_links',
        'attachment',
      ]);
    }
    const empty = buildBrief(
      input({
        currentStage: 'define',
        target: 'agent',
        digest: digestOf(),
        agentEdgeEnabled: false,
      }),
    );
    expect(empty.brief).toMatchObject({ tier: 'Baseline', partial: false });
  });

  it('G-BR-20 agent edge disabled ⇒ no learned claims for it, even if the digest has rows (baseline only)', () => {
    const { brief } = buildBrief(
      input({
        currentStage: 'build',
        target: 'agent',
        digest: digestOf(agentEdge),
        agentEdgeEnabled: false,
      }),
    );
    expect(brief.tier).toBe('Baseline');
    expect(brief.estimate.edgeRate).toBeNull();
  });

  it('G-BR-21 the "next" target ignores agentEdgeEnabled (it is only a gate for agent claims)', () => {
    const e = edgeDigest('build>review', 50, 10, [learned('labels', 20, 30, 2, 40)]);
    const a = buildBrief(
      input({ currentStage: 'build', digest: digestOf(e), agentEdgeEnabled: false, present: 0 }),
    );
    const b = buildBrief(
      input({ currentStage: 'build', digest: digestOf(e), agentEdgeEnabled: true, present: 0 }),
    );
    expect(a).toEqual(b);
    expect(a.brief.tier).not.toBe('Baseline');
  });
});
