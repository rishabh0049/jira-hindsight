/**
 * Learned checklist (plan/04 §8): which features, when missing at handoff, are statistically associated with
 * context loss on an edge — Benjamini–Hochberg FDR per edge family, plus a practical-significance floor.
 *
 * Statistical notes (kept honest, see docs/algorithms.md):
 *  - Observational association, never causation. Features are tested only among instances where they are DETECTABLE.
 *  - One-sided pooled two-proportion z-test, H1: rate(missing) > rate(present).
 *  - The hypothesis family is "the features that were actually tested on this edge" (degenerate ones are not in it).
 *  - An item is kept iff BH-significant AND risk difference ≥ MIN_RISK_DIFFERENCE.
 */
import { benjaminiHochberg, riskRatio, twoProportionZ } from '../stats';
import { CONSTANTS, FEATURE_BIT, FEATURE_IDS, FEATURE_LABELS } from '../constants';
import type { FeatureId, Instance, StageId } from '../types';
import { baselineFeaturesFor } from './baseline';
import type { DegenerateFeature, EdgeChecklist, LearnedItem } from './types';
import { percentRounded } from './util';

/** Tolerance for the `RD ≥ MIN_RISK_DIFFERENCE` test: rd is a ratio of integers, so noise is ~1e-16 (see below). */
const RD_EPS = 1e-12;
const KEY_SCALE = 1e9;

interface FeatureCounts {
  feature: FeatureId;
  nP: number;
  kP: number;
  nM: number;
  kM: number;
}

export function evidenceText(
  feature: FeatureId,
  kM: number,
  nM: number,
  kP: number,
  nP: number,
): string {
  return (
    `${FEATURE_LABELS[feature]} missing → ${percentRounded(kM, nM)}% lost context vs ` +
    `${percentRounded(kP, nP)}% when present (n=${kM}/${nM} vs ${kP}/${nP})`
  );
}

function countFeatures(eligible: readonly Instance[], lossThreshold: number): FeatureCounts[] {
  const counts: FeatureCounts[] = FEATURE_IDS.map((feature) => ({
    feature,
    nP: 0,
    kP: 0,
    nM: 0,
    kM: 0,
  }));
  for (const inst of eligible) {
    const loss = inst.score >= lossThreshold ? 1 : 0;
    for (const c of counts) {
      const bit = FEATURE_BIT[c.feature];
      if ((inst.detect & bit) === 0) continue;
      if ((inst.present & bit) !== 0) {
        c.nP += 1;
        c.kP += loss;
      } else {
        c.nM += 1;
        c.kM += loss;
      }
    }
  }
  return counts;
}

/** Classifies why a feature cannot enter the hypothesis family, or null when it can. */
function degenerateReason(c: FeatureCounts): DegenerateFeature['reason'] | null {
  const total = c.nP + c.nM;
  if (total === 0) return 'undetectable';
  const prevalence = c.nP / total;
  if (
    prevalence < CONSTANTS.FEATURE_PREVALENCE_MIN ||
    prevalence > CONSTANTS.FEATURE_PREVALENCE_MAX
  ) {
    return 'prevalence';
  }
  if (c.nP < CONSTANTS.MIN_SUPPORT || c.nM < CONSTANTS.MIN_SUPPORT) return 'support';
  return null;
}

function sortKey(x: number): number {
  return Math.round(x * KEY_SCALE);
}

function compareItems(a: LearnedItem, b: LearnedItem): number {
  return (
    sortKey(b.rd) - sortKey(a.rd) ||
    sortKey(b.rr) - sortKey(a.rr) ||
    (a.feature < b.feature ? -1 : a.feature > b.feature ? 1 : 0)
  );
}

/**
 * @param eligible closed, non-bulk, in-lookback instances of ONE edge.
 * @param to       target stage of the edge (selects the baseline list).
 */
export function learnChecklist(
  to: StageId,
  eligible: readonly Instance[],
  lossThreshold: number,
): EdgeChecklist {
  const counts = countFeatures(eligible, lossThreshold);
  const degenerate: DegenerateFeature[] = [];
  const family: FeatureCounts[] = [];
  for (const c of counts) {
    const reason = degenerateReason(c);
    if (reason === null) family.push(c);
    else degenerate.push({ feature: c.feature, reason });
  }

  const tests = family.map((c) => twoProportionZ(c.kP, c.nP, c.kM, c.nM));
  const significant = benjaminiHochberg(
    tests.map((t) => t.p),
    CONSTANTS.FDR_Q,
  );

  const items: LearnedItem[] = [];
  family.forEach((c, idx) => {
    const test = tests[idx];
    if (significant[idx] !== true || test === undefined) return;
    const rateM = c.kM / c.nM;
    const rateP = c.kP / c.nP;
    const rd = rateM - rateP;
    if (rd < CONSTANTS.MIN_RISK_DIFFERENCE - RD_EPS) return;
    items.push({
      feature: c.feature,
      label: FEATURE_LABELS[c.feature],
      rateMissing: rateM,
      ratePresent: rateP,
      nM: c.nM,
      kM: c.kM,
      nP: c.nP,
      kP: c.kP,
      rr: riskRatio(c.kM, c.nM, c.kP, c.nP),
      rd,
      p: test.p,
      evidence: evidenceText(c.feature, c.kM, c.nM, c.kP, c.nP),
    });
  });
  items.sort(compareItems);

  if (items.length === 0) {
    return {
      baseline: true,
      items: [],
      baselineFeatures: baselineFeaturesFor(to),
      rateCompliant: null,
      tested: family.length,
      degenerate,
    };
  }

  // Compliant = no learned feature is detectably missing (an undetectable feature cannot be shown missing).
  const learnedMask = items.reduce((m, it) => m | FEATURE_BIT[it.feature], 0);
  let nC = 0;
  let kC = 0;
  for (const inst of eligible) {
    if ((inst.detect & learnedMask & ~inst.present) !== 0) continue;
    nC += 1;
    if (inst.score >= lossThreshold) kC += 1;
  }

  return {
    baseline: false,
    items,
    baselineFeatures: [],
    rateCompliant: nC >= CONSTANTS.MIN_SUPPORT ? { n: nC, k: kC, rate: kC / nC } : null,
    tested: family.length,
    degenerate,
  };
}
