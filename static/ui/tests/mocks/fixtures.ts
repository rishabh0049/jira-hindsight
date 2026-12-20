/**
 * Hand-authored, deterministic fixtures for EVERY `Defs` function, typed with the shared DTOs.
 * Numbers are internally consistent (rate = k/n, evidence strings derived from the same counts, ranks follow
 * n x meanScore) and mirror the backend's real shapes (see src/core/guard/brief.ts, src/core/aggregate/checklist.ts).
 * Pure functions of (args, options): no clocks, no randomness (the replay uses a fixed-seed LCG).
 */
import type {
  BootstrapDTO,
  BriefCoreDTO,
  BriefDTO,
  BriefItemDTO,
  EdgeDetailDTO,
  EdgeSummaryDTO,
  LearnedItemDTO,
  ManifestDTO,
  Mode,
  OverviewDTO,
  ProofDTO,
  ReplayDTO,
  ReplayEventDTO,
  RiskTier,
  RunDTO,
  RunSummaryDTO,
  SettingsDTO,
  SnapshotMeta,
  StatusMappingDTO,
  TrendsDTO,
  WeeklyPointDTO,
} from '@shared/defs';
import {
  FEATURE_LABELS,
  SIGNAL_LABELS,
  STAGE_LABELS,
  DAY_MS,
  HOUR_MS,
  WEEK_MS,
  edgeLabel,
  parseEdgeId,
} from '@shared/vocab';
import type { EdgeId, FeatureId, Signal, StageId } from '@shared/vocab';

/** 2026-12-17 09:00 UTC (a Thursday). Pin Playwright's clock to this for stable screenshots. */
export const FIXTURE_NOW = Date.UTC(2026, 11, 17, 9, 0, 0);
export const FIXTURE_SEQ = 42;
export const FIXTURE_COMPUTED_AT = FIXTURE_NOW - 3 * HOUR_MS;

/** Wilson 95% interval, as the backend computes it. */
export function wilson(k: number, n: number): [number, number] {
  if (n <= 0) return [0, 1];
  const z = 1.96;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [round3(Math.max(0, centre - half)), round3(Math.min(1, centre + half))];
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const pct = (k: number, n: number): number => Math.round((100 * k) / n);

export function snapshotMeta(
  source: Mode = 'live',
  over: Partial<SnapshotMeta> = {},
): SnapshotMeta {
  return source === 'sample'
    ? { seq: 1, computedAt: FIXTURE_NOW, source, ...over }
    : { seq: FIXTURE_SEQ, computedAt: FIXTURE_COMPUTED_AT, source, ...over };
}

// ───────────── edges ─────────────

interface EdgeSeed {
  id: EdgeId;
  n: number;
  k: number;
  meanScore: number;
  volumePerWeek: number;
  lowVolume: boolean;
}

/** Order = forward stage order, agent lane last. */
const EDGE_SEEDS: readonly EdgeSeed[] = [
  { id: 'define>build', n: 112, k: 58, meanScore: 31.4, volumePerWeek: 8.6, lowVolume: false },
  { id: 'define>review', n: 6, k: 3, meanScore: 29, volumePerWeek: 0.5, lowVolume: true },
  { id: 'build>review', n: 104, k: 33, meanScore: 19.8, volumePerWeek: 8, lowVolume: false },
  { id: 'build>agent', n: 41, k: 18, meanScore: 27.1, volumePerWeek: 3.2, lowVolume: false },
  { id: 'review>verify', n: 87, k: 17, meanScore: 11.2, volumePerWeek: 6.7, lowVolume: false },
  { id: 'verify>release', n: 64, k: 8, meanScore: 7.4, volumePerWeek: 4.9, lowVolume: false },
];

function edgeSummaries(): EdgeSummaryDTO[] {
  const ranked = EDGE_SEEDS.filter((e) => !e.lowVolume)
    .map((e) => ({ id: e.id, weight: e.n * e.meanScore }))
    .sort((a, b) => b.weight - a.weight)
    .map((e, i) => [e.id, i + 1] as const);
  const rankOf = new Map<string, number>(ranked);
  return EDGE_SEEDS.map((e) => {
    const parsed = parseEdgeId(e.id);
    if (!parsed) throw new Error(`bad fixture edge ${e.id}`);
    return {
      id: e.id,
      from: parsed.from,
      to: parsed.to,
      n: e.n,
      k: e.k,
      rate: round3(e.k / e.n),
      ci: e.lowVolume ? null : wilson(e.k, e.n),
      meanScore: e.meanScore,
      volumePerWeek: e.volumePerWeek,
      rank: rankOf.get(e.id) ?? 0,
      lowVolume: e.lowVolume,
    };
  });
}

export interface OverviewOptions {
  source?: Mode;
  stale?: boolean;
  empty?: boolean;
  degraded?: string[];
  settingsChanged?: boolean;
}

export function overviewFixture(opts: OverviewOptions = {}): OverviewDTO {
  const source = opts.source ?? 'live';
  const meta = snapshotMeta(source, opts.stale ? { computedAt: FIXTURE_NOW - 52 * HOUR_MS } : {});
  const stages: OverviewDTO['stages'] = [
    ...(['define', 'build', 'review', 'verify', 'release', 'done'] as const).map((id, i) => ({
      id,
      label: STAGE_LABELS[id],
      order: (i + 1) * 10,
    })),
    { id: 'agent', label: STAGE_LABELS.agent, order: 70 },
  ];
  if (opts.empty) {
    return {
      ...meta,
      coverage: { pct: 100, analyzed: 0, eligible: 0 },
      degraded: opts.degraded ?? [],
      stale: opts.stale ?? false,
      settingsChanged: false,
      kpis: { overallRate: { rate: 0, ci: null, n: 0 }, handoffs: 0, pending: 0 },
      stages,
      edges: [],
      unmappedStatuses: [],
    };
  }
  const edges = edgeSummaries();
  const n = edges.reduce((s, e) => s + e.n, 0);
  const k = edges.reduce((s, e) => s + e.k, 0);
  const leakiest = edges.find((e) => e.rank === 1);
  return {
    ...meta,
    coverage: { pct: 97.4, analyzed: 401, eligible: 412 },
    degraded: opts.degraded ?? [],
    stale: opts.stale ?? false,
    settingsChanged: opts.settingsChanged ?? false,
    kpis: {
      overallRate: { rate: round3(k / n), ci: wilson(k, n), n },
      ...(leakiest
        ? { leakiest: { edgeId: leakiest.id, label: edgeLabel(leakiest.id), rate: leakiest.rate } }
        : {}),
      handoffs: n,
      pending: 23,
    },
    stages,
    edges,
    unmappedStatuses: [
      { id: '10042', name: 'Awaiting Customer', count: 14 },
      {
        id: '10043',
        name: 'Blocked by an extremely long upstream dependency status name',
        count: 5,
      },
    ],
    proof: proofFixture(),
  };
}

// ───────────── edge detail ─────────────

function learned(
  feature: FeatureId,
  kM: number,
  nM: number,
  kP: number,
  nP: number,
  p: number,
): LearnedItemDTO {
  const rateMissing = kM / nM;
  const ratePresent = kP / nP;
  return {
    feature,
    label: FEATURE_LABELS[feature],
    rateMissing: round3(rateMissing),
    ratePresent: round3(ratePresent),
    nM,
    kM,
    nP,
    kP,
    rr: round3(rateMissing / ratePresent),
    rd: round3(rateMissing - ratePresent),
    p,
    // Exactly the backend's format (src/core/aggregate/checklist.ts#evidenceText).
    evidence: `${FEATURE_LABELS[feature]} missing → ${pct(kM, nM)}% lost context vs ${pct(kP, nP)}% when present (n=${kM}/${nM} vs ${kP}/${nP})`,
  };
}

const sig = (signal: Signal, rate: number): { signal: Signal; label: string; rate: number } => ({
  signal,
  label: SIGNAL_LABELS[signal],
  rate,
});

interface EdgeExtras {
  signals: { signal: Signal; label: string; rate: number }[];
  learned: LearnedItemDTO[];
  baselineFeatures: FeatureId[];
  rateCompliant: { rate: number; n: number } | null;
  trend: EdgeDetailDTO['trend'];
}

const EDGE_EXTRAS: Readonly<Partial<Record<EdgeId, EdgeExtras>>> = {
  'define>build': {
    signals: [
      sig('clarify', 0.34),
      sig('bounce', 0.27),
      sig('scope', 0.18),
      sig('reassign', 0.11),
      sig('blocked', 0.07),
      sig('reopen', 0.03),
    ],
    learned: [
      learned('acceptance_criteria', 13, 25, 16, 84, 0.0004),
      learned('description_ok', 21, 36, 29, 73, 0.0021),
      learned('estimate', 14, 28, 33, 80, 0.0137),
    ],
    baselineFeatures: [],
    rateCompliant: { rate: 0.14, n: 71 },
    trend: { recent: { rate: 0.46, n: 48 }, prior: { rate: 0.57, n: 64 } },
  },
  'build>review': {
    signals: [
      sig('bounce', 0.42),
      sig('clarify', 0.28),
      sig('scope', 0.14),
      sig('reassign', 0.09),
      sig('blocked', 0.05),
      sig('reopen', 0.02),
    ],
    learned: [
      learned('acceptance_criteria', 15, 27, 17, 74, 0.0003),
      learned('estimate', 12, 26, 20, 72, 0.0049),
      learned('issue_links', 14, 31, 19, 69, 0.0215),
    ],
    baselineFeatures: [],
    rateCompliant: { rate: 0.11, n: 54 },
    trend: { recent: { rate: 0.27, n: 49 }, prior: { rate: 0.36, n: 55 } },
  },
  'review>verify': {
    signals: [
      sig('reopen', 0.31),
      sig('bounce', 0.24),
      sig('clarify', 0.2),
      sig('blocked', 0.12),
      sig('scope', 0.08),
      sig('reassign', 0.05),
    ],
    learned: [learned('attachment', 6, 20, 11, 65, 0.0312)],
    baselineFeatures: [],
    rateCompliant: { rate: 0.12, n: 65 },
    trend: { recent: { rate: 0.17, n: 41 }, prior: { rate: 0.21, n: 46 } },
  },
  'verify>release': {
    signals: [
      sig('reopen', 0.38),
      sig('blocked', 0.25),
      sig('scope', 0.13),
      sig('bounce', 0.13),
      sig('clarify', 0.08),
      sig('reassign', 0.03),
    ],
    learned: [],
    baselineFeatures: ['fix_version', 'issue_links', 'description_ok'],
    rateCompliant: null,
    trend: { recent: { rate: 0.11, n: 30 }, prior: { rate: 0.14, n: 34 } },
  },
  'build>agent': {
    signals: [sig('clarify', 0.44), sig('bounce', 0.33), sig('scope', 0.17), sig('reassign', 0.06)],
    learned: [
      learned('acceptance_criteria', 11, 15, 7, 24, 0.0012),
      learned('description_ok', 10, 14, 8, 25, 0.0148),
    ],
    baselineFeatures: [],
    rateCompliant: { rate: 0.2, n: 20 },
    trend: null,
  },
  'define>review': {
    signals: [sig('clarify', 0.5), sig('scope', 0.33)],
    learned: [],
    baselineFeatures: ['description_ok', 'acceptance_criteria', 'estimate'],
    rateCompliant: null,
    trend: null,
  },
};

const EXAMPLE_KEYS = ['PROJ-41', 'PROJ-57', 'PROJ-63', 'PROJ-88', 'PROJ-91'];

/** `null` for an edge id that is not part of the fixture set (callers answer NOT_FOUND). */
export function edgeDetailFixture(edgeId: string, source: Mode = 'live'): EdgeDetailDTO | null {
  const summary = edgeSummaries().find((e) => e.id === edgeId);
  const extras = EDGE_EXTRAS[edgeId as EdgeId];
  if (!summary || !extras) return null;
  return {
    ...snapshotMeta(source),
    edgeId: summary.id,
    label: edgeLabel(summary.id),
    n: summary.n,
    k: summary.k,
    rate: summary.rate,
    ci: summary.ci,
    meanScore: summary.meanScore,
    signals: extras.signals,
    learned: extras.learned,
    baseline: extras.learned.length === 0,
    baselineFeatures: extras.baselineFeatures.map((feature) => ({
      feature,
      label: FEATURE_LABELS[feature],
    })),
    rateCompliant: extras.rateCompliant,
    trend: extras.trend,
    exampleKeys: summary.lowVolume ? EXAMPLE_KEYS.slice(0, 2) : EXAMPLE_KEYS,
  };
}

/** Sample issues for `requestJira` summaries (free text: only ever shown via React text nodes). */
export const ISSUE_FIXTURES: Readonly<Record<string, { summary: string; status: string }>> = {
  'PROJ-12': { summary: 'Export report as CSV', status: 'In Progress' },
  'PROJ-41': { summary: 'Add retry to webhook delivery', status: 'In Review' },
  'PROJ-57': { summary: 'Checkout page flickers on slow networks', status: 'Done' },
  'PROJ-63': {
    summary:
      'Migrate settings storage to the new schema with a very long descriptive title that must truncate',
    status: 'In Progress',
  },
  'PROJ-88': { summary: '<img src=x onerror=alert(1)> escaped, not rendered', status: 'Verify' },
  'PROJ-91': { summary: 'Rename “Backlog” status', status: 'Backlog' },
};

// ───────────── trends ─────────────

const WEEKS_AVAILABLE = 26;
// Oldest -> newest; the newest (index 25) is the partial current week.
const OVERALL_N = [
  38, 44, 41, 47, 50, 43, 46, 52, 49, 45, 51, 48, 41, 38, 45, 52, 47, 44, 49, 55, 51, 48, 53, 46,
  50, 19,
];
const OVERALL_RATE = [
  0.52, 0.5, 0.53, 0.51, 0.5, 0.49, 0.5, 0.48, 0.49, 0.47, 0.49, 0.46, 0.44, 0.45, 0.44, 0.42, 0.4,
  0.38, 0.37, 0.35, 0.33, 0.34, 0.31, 0.32, 0.3, 0.32,
];

const EDGE_SHARE: readonly (readonly [EdgeId, number, number])[] = [
  ['define>build', 0.27, 0.12],
  ['build>review', 0.25, 0.0],
  ['build>agent', 0.1, 0.1],
  ['review>verify', 0.21, -0.1],
  ['verify>release', 0.15, -0.18],
  ['define>review', 0.02, 0.15],
];

function weekPoints(
  n: readonly number[],
  rate: readonly number[],
  share: number,
  offset: number,
): WeeklyPointDTO[] {
  const lastMonday = Date.UTC(2026, 11, 14); // Monday of the (partial) current week
  return n.map((total, i) => {
    const nn = Math.max(1, Math.round(total * share));
    const rr = Math.min(0.95, Math.max(0.02, (rate[i] ?? 0) + offset));
    const kk = Math.round(nn * rr);
    return {
      weekStart: lastMonday - (n.length - 1 - i) * WEEK_MS,
      n: nn,
      k: kk,
      rate: round3(kk / nn),
      partial: i === n.length - 1,
    };
  });
}

export function proofFixture(): ProofDTO {
  return {
    exposed: { n: 74, k: 17, rate: 0.23, ci: wilson(17, 74) },
    unexposed: { n: 132, k: 52, rate: 0.394, ci: wilson(52, 132) },
    riskDifference: -0.164,
    riskDifferenceCi: [-0.272, -0.049],
    kind: 'association',
  };
}

export interface TrendsArgs {
  mode: Mode;
  edgeId?: string | undefined;
  weeks?: number | undefined;
  empty?: boolean;
}

export function trendsFixture(args: TrendsArgs): TrendsDTO {
  const weeks = Math.min(WEEKS_AVAILABLE, Math.max(4, args.weeks ?? 16));
  const meta = snapshotMeta(args.mode);
  if (args.empty) return { ...meta, weeks, overall: [], byEdge: [], proof: null };
  const start = WEEKS_AVAILABLE - weeks;
  const n = OVERALL_N.slice(start);
  const rate = OVERALL_RATE.slice(start);
  const byEdge = EDGE_SHARE.filter(([id]) => args.edgeId === undefined || id === args.edgeId).map(
    ([id, share, offset]) => ({
      edgeId: id,
      label: edgeLabel(id),
      points: weekPoints(n, rate, share, offset),
    }),
  );
  const overall = args.edgeId === undefined ? weekPoints(n, rate, 1, 0) : (byEdge[0]?.points ?? []);
  return {
    ...meta,
    weeks,
    overall,
    byEdge,
    proof: args.edgeId === undefined ? proofFixture() : null,
  };
}

// ───────────── replay ─────────────

/** Deterministic LCG (numerical recipes constants). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function replayFixture(args: {
  mode: Mode;
  days?: number | undefined;
  empty?: boolean;
}): ReplayDTO {
  const days = Math.min(90, Math.max(7, args.days ?? 30));
  const to = FIXTURE_COMPUTED_AT;
  const from = to - days * DAY_MS;
  const meta = snapshotMeta(args.mode);
  if (args.empty) return { ...meta, from, to, events: [], total: 0, truncated: false };
  const rand = lcg(1337);
  const ids = edgeSummaries()
    .filter((e) => !e.lowVolume)
    .map((e) => ({ id: e.id, weight: e.n, rate: e.rate }));
  const totalWeight = ids.reduce((s, e) => s + e.weight, 0);
  const events: ReplayEventDTO[] = [];
  for (let i = 0; i < 400; i++) {
    let pick = rand() * totalWeight;
    let chosen = ids[0];
    for (const e of ids) {
      pick -= e.weight;
      if (pick <= 0) {
        chosen = e;
        break;
      }
    }
    const lossy = rand() < (chosen?.rate ?? 0.3);
    const score = lossy ? 25 + Math.floor(rand() * 76) : Math.floor(rand() * 25);
    events.push({
      at: from + Math.floor(rand() * (to - from)),
      edgeId: chosen?.id ?? 'define>build',
      score,
    });
  }
  events.sort((a, b) => a.at - b.at || a.score - b.score);
  return { ...meta, from, to, events, total: events.length, truncated: false };
}

// ───────────── briefs ─────────────

function item(feature: FeatureId, present: boolean | null, evidence: string): BriefItemDTO {
  return { feature, label: FEATURE_LABELS[feature], present, evidence };
}

const BASELINE_EVIDENCE = 'Baseline checklist item — not yet learned from this team’s history';

function noteFor(
  from: StageId,
  to: StageId,
  tier: string,
  missing: string[],
  present: string[],
  baseline: boolean,
): string {
  const lines = [
    `Handoff: ${STAGE_LABELS[from]} → ${STAGE_LABELS[to]}`,
    `Context-loss risk: ${tier}`,
  ];
  lines.push(
    missing.length > 0
      ? `Please add before handing over: ${missing.join(', ')}`
      : baseline
        ? 'Nothing from the generic checklist is missing'
        : 'Nothing known to be missing',
  );
  if (present.length > 0) lines.push(`Already in place: ${present.join(', ')}`);
  if (baseline) lines.push('Checklist: baseline (not yet learned from this team’s history)');
  return lines.join('\n');
}

function learnedBrief(
  edge: EdgeId,
  tier: 'High' | 'Medium' | 'Low',
  missingFeatures: FeatureId[],
  opts: { partial?: boolean } = {},
): BriefCoreDTO {
  const parsed = parseEdgeId(edge);
  const extras = EDGE_EXTRAS[edge];
  const summary = edgeSummaries().find((e) => e.id === edge);
  if (!parsed || !extras || !summary) throw new Error(`bad fixture edge ${edge}`);
  const learnedItems = extras.learned;
  const rows = learnedItems.map((l) => {
    const isMissing = missingFeatures.includes(l.feature);
    return item(l.feature, isMissing ? false : true, l.evidence);
  });
  const order = (i: BriefItemDTO): number => (i.present === false ? 0 : i.present === true ? 1 : 2);
  const items = rows
    .map((r, idx) => ({ r, idx }))
    .sort((a, b) => order(a.r) - order(b.r) || a.idx - b.idx)
    .map((x) => x.r);
  const top = learnedItems
    .filter((l) => missingFeatures.includes(l.feature))
    .sort((a, b) => b.rateMissing - a.rateMissing)[0];
  const estimate: BriefCoreDTO['estimate'] = top
    ? {
        missingRate: top.rateMissing,
        nMissing: top.nM,
        completeRate: null,
        nComplete: null,
        edgeRate: summary.rate,
      }
    : {
        missingRate: null,
        nMissing: null,
        completeRate: extras.rateCompliant?.rate ?? null,
        nComplete: extras.rateCompliant?.n ?? null,
        edgeRate: summary.rate,
      };
  return {
    stage: parsed.from,
    next: parsed.to,
    edgeId: edge,
    tier,
    baseline: false,
    partial: opts.partial ?? false,
    estimate,
    items,
    commonSignals: extras.signals.slice(0, 3),
    exampleKeys: EXAMPLE_KEYS.slice(0, 3),
    note: noteFor(
      parsed.from,
      parsed.to,
      tier,
      items.filter((i) => i.present === false).map((i) => i.label),
      items.filter((i) => i.present === true).map((i) => i.label),
      false,
    ),
  };
}

function baselineBrief(edge: EdgeId): BriefCoreDTO {
  const parsed = parseEdgeId(edge);
  const extras = EDGE_EXTRAS[edge];
  if (!parsed || !extras) throw new Error(`bad fixture edge ${edge}`);
  const items = extras.baselineFeatures.map((f, i) =>
    item(f, i === 0 ? true : i === 1 ? false : null, BASELINE_EVIDENCE),
  );
  items.sort(
    (a, b) =>
      (a.present === false ? 0 : a.present === true ? 1 : 2) -
      (b.present === false ? 0 : b.present === true ? 1 : 2),
  );
  return {
    stage: parsed.from,
    next: parsed.to,
    edgeId: edge,
    tier: 'Baseline',
    baseline: true,
    partial: false,
    estimate: {
      missingRate: null,
      nMissing: null,
      completeRate: null,
      nComplete: null,
      edgeRate: null,
    },
    items,
    commonSignals: [],
    exampleKeys: [],
    note: noteFor(
      parsed.from,
      parsed.to,
      'Not rated (generic checklist, not yet learned from this team)',
      items.filter((i) => i.present === false).map((i) => i.label),
      items.filter((i) => i.present === true).map((i) => i.label),
      true,
    ),
  };
}

function noneBrief(stage: StageId | null): BriefCoreDTO {
  return {
    stage,
    next: null,
    edgeId: null,
    tier: 'None',
    baseline: false,
    partial: false,
    estimate: {
      missingRate: null,
      nMissing: null,
      completeRate: null,
      nComplete: null,
      edgeRate: null,
    },
    items: [],
    commonSignals: [],
    exampleKeys: [],
    note: 'Already done',
  };
}

/**
 * Deterministic brief per issue key, so tests/harness can pick a tier by key:
 * PROJ-1 High · PROJ-2 Medium · PROJ-3 Low (nothing missing) · PROJ-4 Baseline · PROJ-5 None (done) · PROJ-6 High+partial ·
 * PROJ-7 Low (nothing missing). Any other key (default PROJ-12) is High with an `agentEdge`.
 */
export function briefFixture(issueKey: string, source: Mode = 'live'): BriefDTO {
  const snapshot = snapshotMeta(source);
  const n = Number(issueKey.slice(issueKey.lastIndexOf('-') + 1));
  const base = (core: BriefCoreDTO, withAgent = false): BriefDTO => ({
    issueKey,
    ...core,
    ...(withAgent
      ? {
          agentEdge: learnedBrief('build>agent', 'High', ['acceptance_criteria', 'description_ok']),
        }
      : {}),
    snapshot,
  });
  switch (n) {
    case 1:
      return base(learnedBrief('build>review', 'High', ['acceptance_criteria', 'estimate']));
    case 2:
      return base(learnedBrief('review>verify', 'Medium', ['attachment']));
    case 3:
      return base(learnedBrief('review>verify', 'Low', []));
    case 4:
      return base(baselineBrief('define>review'));
    case 5:
      return base(noneBrief('done'));
    case 6:
      return base(learnedBrief('build>review', 'High', ['acceptance_criteria'], { partial: true }));
    case 7:
      return base(learnedBrief('build>review', 'Low', []));
    default:
      return base(learnedBrief('build>review', 'High', ['acceptance_criteria', 'estimate']), true);
  }
}

export const BRIEF_TIERS: Readonly<Record<RiskTier, string>> = {
  High: 'PROJ-1',
  Medium: 'PROJ-2',
  Low: 'PROJ-3',
  Baseline: 'PROJ-4',
  None: 'PROJ-5',
};

// ───────────── settings, runs, bootstrap ─────────────

const STATUS_ROWS: readonly StatusMappingDTO[] = [
  {
    id: '10001',
    name: 'Backlog',
    category: 'new',
    stage: 'define',
    unmapped: false,
    overridden: false,
  },
  {
    id: '10002',
    name: 'Selected for Development',
    category: 'new',
    stage: 'define',
    unmapped: false,
    overridden: false,
  },
  {
    id: '10003',
    name: 'In Progress',
    category: 'indeterminate',
    stage: 'build',
    unmapped: false,
    overridden: false,
  },
  {
    id: '10004',
    name: 'In Review',
    category: 'indeterminate',
    stage: 'review',
    unmapped: false,
    overridden: false,
  },
  {
    id: '10005',
    name: 'Verify',
    category: 'indeterminate',
    stage: 'verify',
    unmapped: false,
    overridden: false,
  },
  {
    id: '10006',
    name: 'Ready to Ship',
    category: 'indeterminate',
    stage: 'release',
    unmapped: false,
    overridden: false,
  },
  {
    id: '10007',
    name: 'Done',
    category: 'done',
    stage: 'done',
    unmapped: false,
    overridden: false,
  },
  {
    id: '10009',
    name: 'Shipped',
    category: 'done',
    stage: 'release',
    unmapped: false,
    overridden: true,
  },
  {
    id: '10042',
    name: 'Awaiting Customer',
    category: 'indeterminate',
    stage: 'build',
    unmapped: true,
    overridden: false,
  },
  {
    id: '10043',
    name: 'Blocked by an extremely long upstream dependency status name',
    category: 'indeterminate',
    stage: 'build',
    unmapped: true,
    overridden: false,
  },
];

export function settingsFixture(over: Partial<SettingsDTO> = {}): SettingsDTO {
  return {
    windowHours: 72,
    lossThreshold: 25,
    lookbackDays: 90,
    statusOverrides: { '10009': 'release' },
    issueTypes: ['Story', 'Task', 'Bug', 'Improvement'],
    agentAccountIds: ['5b10ac8d82e05b22cc7d4ef5'],
    extraLexicon: ['handoff note', 'blocked on'],
    sampleMode: false,
    version: 7,
    enabled: true,
    statuses: STATUS_ROWS.map((s) => ({ ...s })),
    estimatedStorageBytes: 1_572_864,
    ...over,
  };
}

export function manifestFixture(over: Partial<ManifestDTO> = {}): ManifestDTO {
  return {
    seq: FIXTURE_SEQ,
    computedAt: FIXTURE_COMPUTED_AT,
    source: 'live',
    coverage: { pct: 97.4, analyzed: 401, eligible: 412 },
    degraded: [],
    stale: false,
    ...over,
  };
}

export type RunKind =
  | 'completed'
  | 'completed_with_errors'
  | 'paused_rate_limit'
  | 'processing'
  | 'queued'
  | 'discovering'
  | 'finalizing'
  | 'failed';

export function runFixture(kind: RunKind, over: Partial<RunDTO> = {}): RunDTO {
  const base: RunDTO = {
    runId: 'run-0003',
    type: 'incremental',
    status: kind,
    startedAt: FIXTURE_COMPUTED_AT - 4 * 60_000,
    updatedAt: FIXTURE_COMPUTED_AT,
    issueTotal: 412,
    chunkTotal: 9,
    chunkDone: 9,
    chunkDead: 0,
    pointsUsed: 5210,
    pointBudget: 15_000,
    degraded: [],
    errors: [],
    finalSeq: FIXTURE_SEQ,
  };
  // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check -- `default` covers the in-flight statuses
  switch (kind) {
    case 'completed':
      return { ...base, ...over };
    case 'completed_with_errors':
      return {
        ...base,
        runId: 'run-0002',
        chunkDead: 1,
        chunkDone: 8,
        degraded: ['comments'],
        errors: [{ code: 'UPSTREAM', count: 3 }],
        ...over,
      };
    case 'paused_rate_limit': {
      const { finalSeq: _omit, ...rest } = base;
      return {
        ...rest,
        runId: 'run-0001',
        type: 'full',
        chunkDone: 4,
        pointsUsed: 15_000,
        resumeAt: FIXTURE_NOW + 42 * 60_000,
        updatedAt: FIXTURE_NOW - 5 * 60_000,
        ...over,
      };
    }
    case 'failed': {
      const { finalSeq: _omit, ...rest } = base;
      return {
        ...rest,
        chunkDone: 2,
        chunkDead: 7,
        errors: [{ code: 'INTERNAL', count: 7 }],
        ...over,
      };
    }
    default: {
      const { finalSeq: _omit, ...rest } = base;
      return {
        ...rest,
        runId: 'run-0004',
        startedAt: FIXTURE_NOW - 60_000,
        updatedAt: FIXTURE_NOW,
        chunkDone: 0,
        pointsUsed: 0,
        ...over,
      };
    }
  }
}

export function runHistoryFixture(): RunSummaryDTO[] {
  return [
    {
      runId: 'run-0003',
      status: 'completed',
      type: 'incremental',
      at: FIXTURE_COMPUTED_AT,
      durationMs: 214_000,
      coveragePct: 97.4,
      pointsUsed: 5210,
      errorCount: 0,
    },
    {
      runId: 'run-0002',
      status: 'completed_with_errors',
      type: 'incremental',
      at: FIXTURE_NOW - 27 * HOUR_MS,
      durationMs: 391_000,
      coveragePct: 91.2,
      pointsUsed: 9034,
      errorCount: 3,
    },
    {
      runId: 'run-0001',
      status: 'paused_rate_limit',
      type: 'full',
      at: FIXTURE_NOW - 51 * HOUR_MS,
      durationMs: null,
      coveragePct: null,
      pointsUsed: 15_000,
      errorCount: 0,
    },
  ];
}

export interface BootstrapOptions {
  admin?: boolean;
  enabled?: boolean;
  synced?: boolean;
  stale?: boolean;
  run?: RunDTO | null;
  rovo?: boolean;
  sampleMode?: boolean;
  settings?: SettingsDTO;
}

export function bootstrapFixture(projectKey: string, opts: BootstrapOptions = {}): BootstrapDTO {
  const enabled = opts.enabled ?? true;
  const synced = enabled && (opts.synced ?? true);
  return {
    projectKey,
    perms: { browse: true, admin: opts.admin ?? true },
    settings:
      opts.settings ??
      settingsFixture({
        enabled,
        ...(opts.sampleMode === undefined ? {} : { sampleMode: opts.sampleMode }),
      }),
    manifest: synced
      ? manifestFixture(opts.stale ? { stale: true, computedAt: FIXTURE_NOW - 52 * HOUR_MS } : {})
      : null,
    run: opts.run === undefined ? (synced ? runFixture('completed') : null) : opts.run,
    rovo: { available: opts.rovo ?? true },
  };
}
