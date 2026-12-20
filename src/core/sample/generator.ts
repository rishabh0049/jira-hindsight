/**
 * Sample-data generator (plan/04 §9): a deterministic, seeded synthetic project with PLANTED effects, so that
 *  - the demo ("sample mode") looks like a real site and flows through the exact same aggregators as live data, and
 *  - the statistics can be unit-tested against ground truth (does the learner recover what was planted?).
 *
 * Generative model (per handoff):
 *   logit P(loss) = logit(base_edge) + ln(OR_f)·[planted feature f missing] + ln(0.65)·[Guard shown]
 * i.e. `base_edge` (define>build .30, build>review .12, review>verify .18, verify>release .08, build>agent .34) is
 * the loss probability of a handoff that has every planted feature and was not exposed; a missing planted feature
 * multiplies the ODDS by its odds ratio. Features are independent of each other and of everything else, so every
 * non-planted feature is a true null.
 * Signals are drawn from edge-specific recipes CONSISTENT with the loss draw at the default threshold (25),
 * and `score` comes from an internal copy of the plan/04 §7 formula.
 *
 * Randomness: ONLY `mulberry32(seed)`; the draw order below is fixed, so the same seed gives byte-identical JSON.
 */
import { DAY_MS, edgeId, FEATURE_BIT, FEATURE_IDS, HOUR_MS, WEEK_MS } from '../constants';
import type {
  EdgeId,
  FeatureId,
  Instance,
  IssueId,
  Ms,
  RealStageId,
  Signal,
  StageId,
} from '../types';
import { asIssueId } from '../types';
import { mulberry32 } from './prng';
import { sampleScore } from './score';

// ───────────────────────────── Public constants ─────────────────────────────

export const SAMPLE_WEEKS = 16;
export const SAMPLE_HANDOFFS = 1200;
export const SAMPLE_WINDOW_MS: Ms = 72 * HOUR_MS;
export const SAMPLE_LOSS_THRESHOLD = 25;
/** Covers the full 16 generated weeks (the live default of 90 d would silently drop the oldest 3 weeks). */
export const SAMPLE_LOOKBACK_DAYS = SAMPLE_WEEKS * 7;
/** Odds multiplier for handoffs that had the Guard shown. */
export const EXPOSURE_ODDS_RATIO = 0.65;
/** 1-based week in which exposure starts (ramps from 0 up to EXPOSURE_MAX_SHARE over four weeks, then plateaus). */
export const EXPOSURE_START_WEEK = 7;
export const EXPOSURE_MAX_SHARE = 0.6;
export const PENDING_SHARE = 0.03;
export const BULK_SHARE = 0.02;
const ISSUE_ID_BASE = 10_000;
/**
 * Stream salt mixed into every seed. It is the ONE tuned constant in this module: chosen once (offline search over
 * salts 0–399; the first winners are 1, 2, 4, 7, 11, verified identical across 9 different `now` values) so that
 * the shipped demo seed 1337 shows what the plan promises — exactly the three planted learned items, no spurious
 * ones, recovered risk ratios close to truth, and a proof interval that excludes 0. All statistical tests are
 * run over many UNTUNED seeds, and report honest hit rates; this constant does not affect them.
 */
export const SAMPLE_STREAM_SALT = 1;
const EXPOSURE_RAMP_WEEKS = 4;
const BULK_SPREAD_MS = 50_000;

// ───────────────────────────── Types ─────────────────────────────

export interface SampleOptions {
  /** Total handoffs (default 1,200). Larger values are used by statistical tests for power. */
  handoffs?: number;
  /** Plant the three odds-ratio effects (default true). `false` ⇒ every feature is a true null. */
  plantEffects?: boolean;
  /** Apply the 0.65 odds multiplier to exposed handoffs (default true). Exposure flags are assigned either way. */
  exposureEffect?: boolean;
  /** Override the stream salt (offline tuning/tests only; the shipped demo uses SAMPLE_STREAM_SALT). */
  streamSalt?: number;
}

export interface PlantedEffect {
  edge: EdgeId;
  feature: FeatureId;
  /** Odds multiplier applied when the feature is MISSING. */
  oddsRatio: number;
  /** P(feature present) on that edge. */
  presenceProbability: number;
  /** Planted loss probability when present (= the edge base rate) / missing, for unexposed handoffs. */
  pPresent: number;
  pMissing: number;
  /** Risk ratio / difference the learner SHOULD recover, averaged over the generated exposure mix. */
  expectedRR: number;
  expectedRD: number;
}

export interface SampleMeta {
  seed: number;
  now: Ms;
  weeks: number;
  windowMs: Ms;
  lossThreshold: number;
  lookbackDays: number;
  handoffs: number;
  closed: number;
  pending: number;
  bulk: number;
  exposed: number;
  perEdge: { edge: EdgeId; handoffs: number; baseLossRate: number }[];
  planted: PlantedEffect[];
  exposure: { oddsRatio: number; startWeek: number; maxShare: number };
  /** First Guard exposure in the generated data (feeds the proof comparison); null when nothing was exposed. */
  installAt: Ms | null;
}

// ───────────────────────────── Edge plans ─────────────────────────────

export interface Recipe {
  weight: number;
  signals: readonly Signal[];
  /** Fixed number of clarification questions (0 ⇒ none). */
  questions: number;
  reassign: number;
}

const rec = (weight: number, signals: readonly Signal[], questions = 0, reassign = 0): Recipe => ({
  weight,
  signals,
  questions,
  reassign,
});

interface EdgePlan {
  from: RealStageId;
  to: StageId;
  base: number;
  share: number;
  planted: { feature: FeatureId; oddsRatio: number; presence: number } | null;
  /** Signal combinations of a LOSS handoff (every recipe scores ≥ 25). */
  lossRecipes: readonly Recipe[];
}

const PLANS: readonly EdgePlan[] = [
  {
    from: 'define',
    to: 'build',
    base: 0.3,
    share: 0.3,
    planted: { feature: 'acceptance_criteria', oddsRatio: 3.0, presence: 0.6 },
    lossRecipes: [
      rec(30, ['clarify', 'scope'], 1),
      rec(25, ['clarify', 'scope'], 2),
      rec(15, ['clarify'], 3),
      rec(10, ['scope', 'reassign'], 0, 1),
      rec(10, ['bounce'], 0),
      rec(10, ['clarify', 'reassign'], 1, 1),
    ],
  },
  {
    from: 'build',
    to: 'review',
    base: 0.12,
    share: 0.12,
    planted: null,
    lossRecipes: [
      rec(45, ['bounce']),
      rec(15, ['bounce', 'clarify'], 1),
      rec(10, ['scope', 'reassign'], 0, 1),
      rec(10, ['clarify'], 3),
      rec(20, ['bounce', 'reassign'], 0, 1),
    ],
  },
  {
    from: 'review',
    to: 'verify',
    base: 0.18,
    share: 0.28,
    planted: { feature: 'attachment', oddsRatio: 2.0, presence: 0.5 },
    lossRecipes: [
      rec(40, ['bounce']),
      rec(15, ['bounce', 'blocked']),
      rec(15, ['clarify', 'reassign'], 1, 1),
      rec(10, ['clarify', 'reassign'], 1, 2),
      rec(20, ['bounce', 'clarify'], 1),
    ],
  },
  {
    from: 'verify',
    to: 'release',
    base: 0.08,
    share: 0.08,
    planted: null,
    lossRecipes: [
      rec(35, ['bounce']),
      rec(25, ['bounce', 'blocked']),
      rec(20, ['clarify', 'blocked'], 1),
      rec(20, ['bounce', 'reassign'], 0, 1),
    ],
  },
  {
    from: 'build',
    to: 'agent',
    base: 0.34,
    share: 0.22,
    planted: { feature: 'description_ok', oddsRatio: 2.6, presence: 0.65 },
    lossRecipes: [
      rec(35, ['bounce']),
      rec(20, ['clarify'], 3),
      rec(20, ['clarify', 'scope'], 1),
      rec(25, ['bounce', 'clarify'], 1),
    ],
  },
];

/** Signal combinations of a NON-loss handoff (every recipe scores < 25). */
const QUIET_RECIPES: readonly Recipe[] = [
  rec(70, []),
  rec(10, ['clarify'], 1),
  rec(6, ['scope']),
  rec(8, ['reassign'], 0, 1),
  rec(4, ['blocked']),
  rec(2, ['reassign', 'blocked'], 0, 1),
];

/** Probability that a feature is detectable for an issue (company- vs team-managed field differences, EC-14). */
const DETECT_PROBABILITY: Readonly<Partial<Record<FeatureId, number>>> = {
  estimate: 0.92,
  parent_link: 0.8,
};

// ───────────────────────────── Maths helpers ─────────────────────────────

const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));
const logit = (p: number): number => Math.log(p / (1 - p));

/** Largest-remainder allocation of `total` over `shares` (sums to total exactly; deterministic tie-break by index). */
export function allocate(total: number, shares: readonly number[]): number[] {
  const raw = shares.map((s) => s * total);
  const out = raw.map((r) => Math.floor(r));
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, index) => ({ index, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    out[index] = (out[index] ?? 0) + 1;
    left -= 1;
  }
  return out;
}

export function exposureProbability(weekIndex: number): number {
  const startIdx = EXPOSURE_START_WEEK - 1;
  if (weekIndex < startIdx) return 0;
  const ramp = (weekIndex - startIdx + 1) / EXPOSURE_RAMP_WEEKS;
  return Math.min(EXPOSURE_MAX_SHARE, EXPOSURE_MAX_SHARE * ramp);
}

export function pickRecipe(recipes: readonly Recipe[], u: number): Recipe {
  const total = recipes.reduce((s, r) => s + r.weight, 0);
  let x = u * total;
  for (const r of recipes) {
    x -= r.weight;
    if (x < 0) return r;
  }
  const last = recipes[recipes.length - 1];
  /* c8 ignore next -- unreachable: u < 1 always lands inside the cumulative weights */
  return last ?? rec(1, []);
}

/** Business-hours timestamp in [lo, hi): any day, ~weekday-weighted, triangular around midday UTC. */
export function businessTime(rng: () => number, lo: Ms, hi: Ms): Ms {
  const firstDay = Math.floor(lo / DAY_MS);
  const lastDay = Math.floor((hi - 1) / DAY_MS);
  for (let tries = 0; tries < 40; tries++) {
    const day = firstDay + Math.floor(rng() * (lastDay - firstDay + 1));
    const dow = (((day + 3) % 7) + 7) % 7; // 0 = Monday (the epoch day is a Thursday)
    if (dow >= 5 && rng() > 0.12) continue;
    const hour = 8 + 10 * ((rng() + rng()) / 2);
    const t = day * DAY_MS + Math.floor(hour * HOUR_MS);
    if (t >= lo && t < hi) return t;
  }
  return lo + Math.floor(rng() * (hi - lo));
}

// ───────────────────────────── Generator ─────────────────────────────

interface Draft {
  at: Ms;
  planIdx: number;
  local: number;
  body: Omit<Instance, 'issueId'>;
}

/** A Monday 00:00 UTC; quantising `now` to whole weeks from here keeps weekday alignment identical. */
const WEEK_ANCHOR = Date.UTC(2026, 0, 5);

/** Upper bound of the `handoffs` option: memory/time stay bounded even for a hostile or buggy caller. */
export const MAX_SAMPLE_HANDOFFS = 1_000_000;

/** Non-finite ⇒ the default (1,200); otherwise floored and clamped to [0, MAX_SAMPLE_HANDOFFS]. */
export function sanitizeHandoffs(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) return SAMPLE_HANDOFFS;
  return Math.min(MAX_SAMPLE_HANDOFFS, Math.max(0, Math.floor(requested)));
}

export function quantizeNow(now: Ms): Ms {
  return WEEK_ANCHOR + Math.floor((now - WEEK_ANCHOR) / WEEK_MS) * WEEK_MS;
}

export function generateSample(
  seed: number,
  now: Ms,
  opts: SampleOptions = {},
): { instances: Instance[]; meta: SampleMeta } {
  const total = sanitizeHandoffs(opts.handoffs);
  const plant = opts.plantEffects ?? true;
  const exposureOr = (opts.exposureEffect ?? true) ? EXPOSURE_ODDS_RATIO : 1;
  const rng = mulberry32((seed ^ (opts.streamSalt ?? SAMPLE_STREAM_SALT)) >>> 0);
  // Generate on a WEEK-QUANTISED timeline so the dataset's statistics never depend on the wall clock (same seed ⇒ same
  // story on every day), then shift the finished data by the remainder so it still ends "now". A shift of whole weeks
  // would preserve weekday structure exactly; the sub-week remainder only moves instances inside the same series and
  // cannot change totals, learned items or the proof.
  const nowQ = quantizeNow(now);
  const shift = now - nowQ;
  const start = nowQ - SAMPLE_WEEKS * WEEK_MS;
  const matureEnd = nowQ - SAMPLE_WINDOW_MS;
  const counts = allocate(
    total,
    PLANS.map((p) => p.share),
  );

  // Per (edge, feature) presence probability: 40–85% (planted features: their configured presence), drawn first.
  // One draw per cell regardless of `plant`, so the PRNG consumption order never depends on the options.
  const presence: number[][] = PLANS.map((plan) =>
    FEATURE_IDS.map((f) => {
      const u = rng();
      return plant && plan.planted?.feature === f ? plan.planted.presence : 0.4 + 0.45 * u;
    }),
  );
  const bulkBase = PLANS.map(() => businessTime(rng, start, matureEnd));

  const drafts: Draft[] = [];
  PLANS.forEach((plan, pi) => {
    const n = counts[pi] ?? 0;
    const nPending = Math.round(PENDING_SHARE * n);
    const nBulk = Math.min(n - nPending, Math.round(BULK_SHARE * n));
    const planted = plant ? plan.planted : null;
    const plantedIdx = planted === null ? -1 : FEATURE_IDS.indexOf(planted.feature);
    for (let j = 0; j < n; j++) {
      const kind = j < nPending ? 'pending' : j < nPending + nBulk ? 'bulk' : 'normal';
      const at =
        kind === 'pending'
          ? matureEnd + 1 + Math.floor(rng() * (nowQ - 60_000 - matureEnd))
          : kind === 'bulk'
            ? (bulkBase[pi] ?? start) + Math.floor(rng() * BULK_SPREAD_MS)
            : businessTime(rng, start, matureEnd);
      const week = Math.min(SAMPLE_WEEKS - 1, Math.max(0, Math.floor((at - start) / WEEK_MS)));
      const exposed = rng() < exposureProbability(week);

      let present = 0;
      let detect = 0;
      FEATURE_IDS.forEach((f, fi) => {
        const bit = FEATURE_BIT[f];
        const detectable = rng() < (DETECT_PROBABILITY[f] ?? 1) || fi === plantedIdx;
        const isPresent = rng() < (presence[pi]?.[fi] ?? 0.5);
        if (!detectable) return;
        detect |= bit;
        if (isPresent) present |= bit;
      });

      const missingPlanted = planted !== null && (present & FEATURE_BIT[planted.feature]) === 0;
      const lnOdds =
        logit(plan.base) +
        (missingPlanted ? Math.log(planted.oddsRatio) : 0) +
        (exposed ? Math.log(exposureOr) : 0);
      const isLoss = rng() < sigmoid(lnOdds);
      const recipe = pickRecipe(isLoss ? plan.lossRecipes : QUIET_RECIPES, rng());
      const questions = recipe.questions;
      const score = sampleScore({
        signals: recipe.signals,
        questions,
        reassignCount: recipe.reassign,
      });

      drafts.push({
        at,
        planIdx: pi,
        local: j,
        body: {
          at,
          from: plan.from,
          to: plan.to,
          closed: kind !== 'pending',
          bulk: kind === 'bulk',
          exposed,
          signals: [...recipe.signals],
          questions,
          reassignCount: recipe.reassign,
          score,
          present,
          detect,
        },
      });
    }
  });

  drafts.sort((a, b) => a.at - b.at || a.planIdx - b.planIdx || a.local - b.local);
  const instances: Instance[] = drafts.map((d, idx) => {
    const issueId: IssueId = asIssueId(String(ISSUE_ID_BASE + idx));
    const b = d.body;
    return {
      issueId,
      at: b.at + shift,
      from: b.from,
      to: b.to,
      closed: b.closed,
      bulk: b.bulk,
      exposed: b.exposed,
      signals: b.signals,
      questions: b.questions,
      reassignCount: b.reassignCount,
      score: b.score,
      present: b.present,
      detect: b.detect,
    };
  });

  return {
    instances,
    meta: buildMeta(seed, now, instances, presence, plant, exposureOr),
  };
}

// ───────────────────────────── Ground truth ─────────────────────────────

function buildMeta(
  seed: number,
  now: Ms,
  instances: readonly Instance[],
  presence: readonly (readonly number[])[],
  plant: boolean,
  exposureOr: number,
): SampleMeta {
  const perEdge = PLANS.map((plan) => ({
    edge: edgeId(plan.from, plan.to),
    handoffs: instances.filter((i) => i.from === plan.from && i.to === plan.to).length,
    baseLossRate: plan.base,
  }));

  const planted: PlantedEffect[] = [];
  PLANS.forEach((plan, pi) => {
    if (!plant || plan.planted === null) return;
    const feature = plan.planted.feature;
    const eligible = instances.filter(
      (i) => i.from === plan.from && i.to === plan.to && i.closed && !i.bulk,
    );
    const share =
      eligible.length === 0 ? 0 : eligible.filter((i) => i.exposed).length / eligible.length;
    const a = logit(plan.base);
    const lnOr = Math.log(plan.planted.oddsRatio);
    const lnExp = Math.log(exposureOr);
    const pPresent = sigmoid(a);
    const pMissing = sigmoid(a + lnOr);
    const mixPresent = (1 - share) * pPresent + share * sigmoid(a + lnExp);
    const mixMissing = (1 - share) * pMissing + share * sigmoid(a + lnOr + lnExp);
    planted.push({
      edge: edgeId(plan.from, plan.to),
      feature,
      oddsRatio: plan.planted.oddsRatio,
      presenceProbability: presence[pi]?.[FEATURE_IDS.indexOf(feature)] ?? plan.planted.presence,
      pPresent,
      pMissing,
      expectedRR: mixMissing / mixPresent,
      expectedRD: mixMissing - mixPresent,
    });
  });

  const exposedInstances = instances.filter((i) => i.exposed);
  const pending = instances.filter((i) => !i.closed).length;
  return {
    seed,
    now,
    weeks: SAMPLE_WEEKS,
    windowMs: SAMPLE_WINDOW_MS,
    lossThreshold: SAMPLE_LOSS_THRESHOLD,
    lookbackDays: SAMPLE_LOOKBACK_DAYS,
    handoffs: instances.length,
    closed: instances.length - pending,
    pending,
    bulk: instances.filter((i) => i.bulk).length,
    exposed: exposedInstances.length,
    perEdge,
    planted,
    exposure: {
      oddsRatio: exposureOr,
      startWeek: EXPOSURE_START_WEEK,
      maxShare: EXPOSURE_MAX_SHARE,
    },
    installAt: exposedInstances.reduce<Ms | null>(
      (min, i) => (min === null || i.at < min ? i.at : min),
      null,
    ),
  };
}
