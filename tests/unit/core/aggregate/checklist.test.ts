import { describe, expect, it } from 'vitest';
import { baselineFeaturesFor, evidenceText, percentRounded } from '@/core/aggregate';
import { learnChecklist } from '@/core/aggregate/checklist';
import { computeAggregates } from '@/core/aggregate';
import { CONSTANTS, FEATURE_BIT, FEATURE_LABELS, STAGE_ORDER } from '@/core/constants';
import type { FeatureId, Instance, StageId } from '@/core/types';
import { riskRatio, twoProportionZ } from '@/core/stats';
import {
  ALL_FEATURES_MASK,
  cellInstances,
  edgeBatch,
  featureGroups,
  featureMask,
  instanceFactory,
  LOOKBACK_DAYS,
  LOSS_THRESHOLD,
  NOW,
  WINDOW_MS,
} from '@tests/support/instanceBuilders';

const learn = (to: StageId, list: readonly Instance[]) => learnChecklist(to, list, LOSS_THRESHOLD);

describe('learned checklist — single-feature goldens (G-CL)', () => {
  it('G-CL-1 plan golden kP=10,nP=50 / kM=20,nM=40: z=3.0, p=0.00135, RD=.30, RR continuity-corrected', () => {
    const f = instanceFactory();
    const list = featureGroups(f, 'define>build', 'acceptance_criteria', {
      nP: 50,
      kP: 10,
      nM: 40,
      kM: 20,
    });
    const c = learn('build', list);
    expect(c.baseline).toBe(false);
    expect(c.items).toHaveLength(1);
    const it = c.items[0];
    expect(it).toBeDefined();
    expect(it?.feature).toBe('acceptance_criteria');
    expect(it?.label).toBe('Acceptance criteria');
    expect([it?.nP, it?.kP, it?.nM, it?.kM]).toEqual([50, 10, 40, 20]);
    expect(it?.rateMissing).toBe(0.5);
    expect(it?.ratePresent).toBe(0.2);
    expect(it?.rd).toBeCloseTo(0.3, 12);
    expect(it?.rr).toBeCloseTo(riskRatio(20, 40, 10, 50), 12);
    expect(it?.rr).toBeCloseTo(2.4286, 4);
    expect(it?.p).toBeCloseTo(0.00135, 5);
    expect(twoProportionZ(10, 50, 20, 40).z).toBeCloseTo(3.0, 10);
    expect(it?.evidence).toBe(
      'Acceptance criteria missing → 50% lost context vs 20% when present (n=20/40 vs 10/50)',
    );
    expect(c.tested).toBe(1);
    // compliant = every learned item present → the present group
    expect(c.rateCompliant).toEqual({ n: 50, k: 10, rate: 0.2 });
    expect(c.baselineFeatures).toEqual([]);
  });

  it('G-CL-2 evidence string uses FEATURE_LABELS and integer round-half-up (57/200 → 29%, naive float gives 28%)', () => {
    expect(Math.round((57 / 200) * 100)).toBe(28); // the float trap this module avoids
    expect(percentRounded(57, 200)).toBe(29);
    expect(percentRounded(1, 3)).toBe(33);
    expect(percentRounded(2, 3)).toBe(67);
    expect(percentRounded(0, 7)).toBe(0);
    expect(percentRounded(7, 7)).toBe(100);
    expect(percentRounded(1, 0)).toBe(0);
    for (const feature of Object.keys(FEATURE_LABELS) as FeatureId[]) {
      expect(evidenceText(feature, 57, 200, 3, 40)).toBe(
        `${FEATURE_LABELS[feature]} missing → 29% lost context vs 8% when present (n=57/200 vs 3/40)`,
      );
    }
  });

  it('G-CL-3 RD floor is inclusive and immune to float noise (0.3 − 0.2 === 0.0999…98 in binary)', () => {
    expect(30 / 100 - 20 / 100).toBeLessThan(0.1); // the trap
    const f = instanceFactory();
    const list = featureGroups(f, 'define>build', 'estimate', { nP: 100, kP: 20, nM: 100, kM: 30 });
    const c = learn('build', list);
    expect(c.items.map((i) => i.feature)).toEqual(['estimate']);
  });

  it('G-CL-4 significant but practically small effect (RD < 0.10) is NOT kept → baseline fallback', () => {
    const f = instanceFactory();
    const list = featureGroups(f, 'define>build', 'estimate', {
      nP: 3000,
      kP: 600,
      nM: 3000,
      kM: 700,
    });
    const c = learn('build', list);
    expect(twoProportionZ(600, 3000, 700, 3000).p).toBeLessThan(0.001); // significant…
    expect(c.items).toEqual([]); // …but RD = .033 < .10
    expect(c.baseline).toBe(true);
    expect(c.tested).toBe(1);
  });

  it('G-CL-5 the test is one-sided: a feature whose ABSENCE is protective is not learned', () => {
    const f = instanceFactory();
    const list = featureGroups(f, 'define>build', 'labels', { nP: 60, kP: 30, nM: 60, kM: 6 });
    expect(learn('build', list).items).toEqual([]);
  });

  it('G-CL-6 an item with a non-significant p-value is not kept even if RD ≥ 0.10', () => {
    const f = instanceFactory();
    // nP=nM=15: rates 0.2 vs 0.4 → RD .2 but p ≈ .13 > q
    const list = featureGroups(f, 'define>build', 'labels', { nP: 15, kP: 3, nM: 15, kM: 6 });
    expect(twoProportionZ(3, 15, 6, 15).p).toBeGreaterThan(CONSTANTS.FDR_Q);
    expect(learn('build', list).items).toEqual([]);
  });
});

describe('learned checklist — hypothesis family & Benjamini–Hochberg', () => {
  it('G-CL-7 BH is applied per edge FAMILY: adding a tested null feature can remove a borderline item', () => {
    const f1 = instanceFactory();
    // X borderline: nP=100/kP=20 vs nM=100/kM=30 → p ≈ 0.051 (passes alone at q=.10, fails at rank 1 of 2)
    const alone = featureGroups(f1, 'define>build', 'estimate', {
      nP: 100,
      kP: 20,
      nM: 100,
      kM: 30,
    });
    expect(learn('build', alone).items.map((i) => i.feature)).toEqual(['estimate']);

    const f2 = instanceFactory();
    // cross X (estimate) with a null Y (labels): same X margins, Y margins equal (25/100 vs 25/100)
    const crossed = [
      ...cellInstances(f2, 'define>build', [], 50, 10), // X present, Y present
      ...cellInstances(f2, 'define>build', ['labels'], 50, 10), // X present, Y missing
      ...cellInstances(f2, 'define>build', ['estimate'], 50, 15), // X missing, Y present
      ...cellInstances(f2, 'define>build', ['estimate', 'labels'], 50, 15), // both missing
    ];
    const c = learn('build', crossed);
    expect(c.tested).toBe(2);
    expect(c.items).toEqual([]);
    expect(c.baseline).toBe(true);
  });

  it('G-CL-8 BH step-up: the weaker feature passes at rank 2 (p ≈ .069 ≤ q·2/2) though it would fail Bonferroni (q/m = .05)', () => {
    const f = instanceFactory();
    const cells = [
      ...cellInstances(f, 'define>build', [], 50, 5), // A present, B present
      ...cellInstances(f, 'define>build', ['estimate'], 50, 10), // A present, B missing
      ...cellInstances(f, 'define>build', ['acceptance_criteria'], 50, 25), // A missing, B present
      ...cellInstances(f, 'define>build', ['acceptance_criteria', 'estimate'], 50, 30),
    ];
    const pB = twoProportionZ(30, 100, 40, 100).p;
    expect(pB).toBeGreaterThan(CONSTANTS.FDR_Q / 2);
    expect(pB).toBeLessThan(CONSTANTS.FDR_Q);
    const c = learn('build', cells);
    expect(c.tested).toBe(2);
    expect(c.items.map((i) => i.feature)).toEqual(['acceptance_criteria', 'estimate']);
  });

  it('G-CL-9 items are ranked by RD desc, then RR desc, then feature id asc', () => {
    const f = instanceFactory();
    // Perfectly correlated pair (estimate & acceptance_criteria share missing set → identical tables): tie → id asc
    const tied = [
      ...cellInstances(f, 'define>build', [], 60, 6),
      ...cellInstances(f, 'define>build', ['estimate', 'acceptance_criteria'], 60, 30),
    ];
    const c = learn('build', tied);
    expect(c.items.map((i) => i.feature)).toEqual(['acceptance_criteria', 'estimate']);
    expect(c.items[0]?.rd).toBe(c.items[1]?.rd);
    expect(c.items[0]?.rr).toBe(c.items[1]?.rr);

    // distinct effects: the bigger RD ranks first even though 'component' < 'labels' alphabetically
    const f2 = instanceFactory();
    const disjoint = [
      ...cellInstances(f2, 'define>build', [], 200, 20),
      ...cellInstances(f2, 'define>build', ['labels'], 60, 42),
      ...cellInstances(f2, 'define>build', ['component'], 60, 30),
    ];
    const ranked = learn('build', disjoint).items;
    expect(ranked.map((i) => i.feature)).toEqual(['labels', 'component']);
    expect(ranked[0]?.rd).toBeGreaterThan(ranked[1]?.rd ?? 1);
  });

  it('G-CL-10 keeps rateCompliant = null when fewer than MIN_SUPPORT instances have ALL learned items present', () => {
    const f = instanceFactory();
    const cells = [
      ...cellInstances(f, 'define>build', ['acceptance_criteria', 'estimate'], 40, 24),
      ...cellInstances(f, 'define>build', ['acceptance_criteria'], 5, 2),
      ...cellInstances(f, 'define>build', ['estimate'], 5, 2),
      ...cellInstances(f, 'define>build', [], 10, 0),
    ];
    const c = learn('build', cells);
    expect(c.items.map((i) => i.feature).sort()).toEqual(['acceptance_criteria', 'estimate']);
    expect(c.rateCompliant).toBeNull();
  });

  it('G-CL-11 rateCompliant counts an undetectable learned feature as "not missing"', () => {
    const f = instanceFactory();
    const noEstimate = ALL_FEATURES_MASK & ~FEATURE_BIT.estimate;
    const list = [
      ...featureGroups(f, 'define>build', 'acceptance_criteria', {
        nP: 50,
        kP: 10,
        nM: 40,
        kM: 20,
      }),
      // 20 more instances where AC is present but `estimate` is undetectable; they do not affect AC's table
      ...cellInstances(f, 'define>build', [], 20, 2, { detect: noEstimate }),
    ];
    const c = learn('build', list);
    expect(c.items.map((i) => i.feature)).toEqual(['acceptance_criteria']);
    // compliant: present group (50, 10 losses) + 20 extra with AC present (2 losses) = 70, 12
    expect(c.rateCompliant).toEqual({ n: 70, k: 12, rate: 12 / 70 });
  });
});

describe('learned checklist — degenerate features (support / prevalence / undetectable)', () => {
  const reasonOf = (c: ReturnType<typeof learn>, feature: FeatureId) =>
    c.degenerate.find((d) => d.feature === feature)?.reason;

  it('G-CL-12 classifies each reason; every feature is accounted for exactly once (tested + degenerate = 10)', () => {
    const f = instanceFactory();
    const noParent = ALL_FEATURES_MASK & ~FEATURE_BIT.parent_link;
    const list = [
      // estimate varies reasonably → tested
      ...cellInstances(f, 'define>build', [], 60, 6, { detect: noParent }),
      ...cellInstances(f, 'define>build', ['estimate'], 40, 20, { detect: noParent }),
      // labels: 3 missing of 100 → prevalence of present 0.97 → 'prevalence'
      ...cellInstances(f, 'define>build', ['labels'], 3, 1, { detect: noParent }),
      // component: nM = 12 of 112 (prevalence .89 in range, nM < 15) → 'support'
      ...cellInstances(f, 'define>build', ['component'], 12, 2, { detect: noParent }),
    ];
    const c = learn('build', list);
    expect(reasonOf(c, 'parent_link')).toBe('undetectable');
    expect(reasonOf(c, 'labels')).toBe('prevalence');
    expect(reasonOf(c, 'component')).toBe('support');
    expect(reasonOf(c, 'estimate')).toBeUndefined();
    expect(c.tested + c.degenerate.length).toBe(10);
  });

  it('G-CL-13 prevalence bounds are inclusive: exactly 5% / 95% present is testable, just beyond is degenerate', () => {
    const mk = (nP: number, nM: number) => {
      const f = instanceFactory();
      return learn('build', featureGroups(f, 'define>build', 'labels', { nP, kP: 0, nM, kM: 0 }));
    };
    expect(reasonOf(mk(15, 285), 'labels')).toBeUndefined(); // 15/300 = .05 exactly
    expect(reasonOf(mk(14, 286), 'labels')).toBe('prevalence'); // .0467
    expect(reasonOf(mk(285, 15), 'labels')).toBeUndefined(); // .95 exactly
    expect(reasonOf(mk(286, 14), 'labels')).toBe('prevalence'); // .9533
  });

  it('G-CL-14 both groups need ≥ MIN_SUPPORT (15): 14 is "support", 15 is tested', () => {
    const mk = (nP: number, nM: number) =>
      learn(
        'build',
        featureGroups(instanceFactory(), 'define>build', 'labels', { nP, kP: 0, nM, kM: 0 }),
      );
    expect(reasonOf(mk(14, 20), 'labels')).toBe('support');
    expect(reasonOf(mk(20, 14), 'labels')).toBe('support');
    expect(reasonOf(mk(15, 15), 'labels')).toBeUndefined();
  });

  it('G-CL-15 an empty edge has every feature undetectable and falls back to the baseline list', () => {
    const c = learn('release', []);
    expect(c.baseline).toBe(true);
    expect(c.tested).toBe(0);
    expect(c.degenerate).toHaveLength(10);
    expect(c.degenerate.every((d) => d.reason === 'undetectable')).toBe(true);
    expect(c.baselineFeatures).toEqual(['issue_links', 'fix_version']);
    expect(c.rateCompliant).toBeNull();
  });

  it('EC-14 a feature only counts among instances where it is DETECTABLE (undetectable ≠ missing)', () => {
    const f = instanceFactory();
    const noEstimate = ALL_FEATURES_MASK & ~FEATURE_BIT.estimate;
    const list = [
      // 100 instances without the estimate field: all "missing" bits but undetectable → must not create an item
      ...cellInstances(f, 'define>build', ['estimate'], 100, 90, { detect: noEstimate }),
      ...featureGroups(f, 'define>build', 'estimate', { nP: 30, kP: 3, nM: 30, kM: 3 }),
    ];
    const c = learn('build', list);
    expect(c.items.map((i) => i.feature)).not.toContain('estimate');
    const row = c.degenerate.find((d) => d.feature === 'estimate');
    expect(row).toBeUndefined(); // tested (30 vs 30), just not significant
  });

  it('present bits without the detect bit are ignored (inconsistent row cannot create evidence)', () => {
    const f = instanceFactory();
    const list: Instance[] = [];
    for (let i = 0; i < 40; i++)
      list.push(f.inst({ present: ALL_FEATURES_MASK, detect: 0, score: 35 }));
    const c = learn('build', list);
    expect(c.degenerate.every((d) => d.reason === 'undetectable')).toBe(true);
  });
});

describe('baseline fallback list (plan/04 §8)', () => {
  it('G-CL-16 static list by TARGET stage', () => {
    expect(baselineFeaturesFor('build')).toEqual([
      'acceptance_criteria',
      'description_ok',
      'estimate',
      'parent_link',
    ]);
    expect(baselineFeaturesFor('review')).toEqual(['description_ok', 'issue_links']);
    expect(baselineFeaturesFor('verify')).toEqual([
      'acceptance_criteria',
      'description_ok',
      'attachment',
    ]);
    expect(baselineFeaturesFor('release')).toEqual(['issue_links', 'fix_version']);
    expect(baselineFeaturesFor('agent')).toEqual([
      'description_ok',
      'acceptance_criteria',
      'issue_links',
      'attachment',
    ]);
    expect(baselineFeaturesFor('done')).toEqual(['description_ok']);
    expect(baselineFeaturesFor('define')).toEqual(['description_ok']);
  });

  it('returns a fresh array each call (callers cannot corrupt the table)', () => {
    const a = baselineFeaturesFor('build');
    a.push('labels');
    expect(baselineFeaturesFor('build')).toHaveLength(4);
  });

  it('every baseline feature is a known feature id', () => {
    for (const to of ['build', 'review', 'verify', 'release', 'agent', 'done'] as const) {
      for (const f of baselineFeaturesFor(to)) expect(f in FEATURE_BIT).toBe(true);
    }
    expect(Object.keys(STAGE_ORDER)).toHaveLength(6);
  });
});

describe('checklist through computeAggregates — only the eligible set learns', () => {
  it('pending, bulk and out-of-lookback instances never contribute to the learned checklist', () => {
    const f = instanceFactory();
    const eligible = featureGroups(f, 'define>build', 'estimate', { nP: 40, kP: 4, nM: 40, kM: 4 });
    const noise: Instance[] = [
      // a perfect "effect" hidden in ineligible rows
      ...cellInstances(f, 'define>build', ['estimate'], 60, 60).map((i) => ({
        ...i,
        closed: false,
      })),
      ...cellInstances(f, 'define>build', ['estimate'], 60, 60).map((i) => ({ ...i, bulk: true })),
      ...cellInstances(f, 'define>build', ['estimate'], 60, 60, {
        at: NOW - (LOOKBACK_DAYS + 1) * 86_400_000,
      }),
    ];
    const { agg, guard } = computeAggregates([...eligible, ...noise], {
      now: NOW,
      windowMs: WINDOW_MS,
      lossThreshold: LOSS_THRESHOLD,
      lookbackDays: LOOKBACK_DAYS,
      installAt: null,
    });
    const e = agg.edges.find((x) => x.id === 'define>build');
    expect(e?.checklist.items).toEqual([]);
    expect(e?.n).toBe(80);
    expect(guard.edges['define>build']?.checklist.degenerate).toEqual([]);
  });

  it('is invariant to the order of the input', () => {
    const f = instanceFactory();
    const list = [
      ...featureGroups(f, 'define>build', 'estimate', { nP: 50, kP: 10, nM: 40, kM: 20 }),
      ...edgeBatch(f, 'build>review', 20, 4),
    ];
    const p = {
      now: NOW,
      windowMs: WINDOW_MS,
      lossThreshold: LOSS_THRESHOLD,
      lookbackDays: LOOKBACK_DAYS,
      installAt: null,
    };
    const a = computeAggregates(list, p);
    const b = computeAggregates([...list].reverse(), p);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(featureMask(['estimate'])).toBe(FEATURE_BIT.estimate);
  });
});
