import type { BriefCoreDTO, BriefItemDTO, EdgeDetailDTO, RiskTier } from '@shared/defs';
import { PROJECT_KEY_RE, STAGE_LABELS, edgeLabel, parseEdgeId } from '@shared/vocab';

/** A brief as the view renders it. `tier: null` ⇒ sample preview (no tier is invented). */
export type ViewBrief = Omit<BriefCoreDTO, 'tier'> & {
  tier: RiskTier | null;
  /** Edge sample size when already known (sample preview); otherwise fetched lazily. */
  edgeN?: number;
};

/** Manifest key of the `jira:projectPage` module (asserted against manifest.yml in tests/security). */
export const PROJECT_PAGE_MODULE_KEY = 'hindsight-project-page';

export interface ProjectPageLocation {
  target: 'module';
  moduleKey: string;
  projectKey: string;
}

/**
 * Where "Open Hindsight" goes: the app's own project page, expressed as a Forge router location so the HOST
 * performs the navigation (the sandboxed iframe never navigates the top frame itself; SEC-11). The only
 * interpolated value is the project key, validated against PROJECT_KEY_RE. Returns null for an invalid key.
 */
export function projectPageLocation(projectKey: string): ProjectPageLocation | null {
  if (!PROJECT_KEY_RE.test(projectKey)) return null;
  return { target: 'module', moduleKey: PROJECT_PAGE_MODULE_KEY, projectKey };
}

const itemRank = (i: BriefItemDTO): number =>
  i.present === false ? 0 : i.present === true ? 1 : 2;

/** Missing first, then present, then undetectable; stable within each group. */
export function orderItems(items: readonly BriefItemDTO[]): BriefItemDTO[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => itemRank(a.item) - itemRank(b.item) || a.index - b.index)
    .map((x) => x.item);
}

/** Wraps every occurrence of `tokens` in `text` into marked segments (for bolding numbers in translated text). */
export function splitEmphasis(
  text: string,
  tokens: readonly string[],
): { text: string; strong: boolean }[] {
  const wanted = tokens.filter((tok) => tok !== '');
  if (wanted.length === 0) return [{ text, strong: false }];
  const out: { text: string; strong: boolean }[] = [];
  let rest = text;
  while (rest !== '') {
    let best = -1;
    let bestTok = '';
    for (const tok of wanted) {
      const at = rest.indexOf(tok);
      if (at !== -1 && (best === -1 || at < best)) {
        best = at;
        bestTok = tok;
      }
    }
    if (best === -1) {
      out.push({ text: rest, strong: false });
      break;
    }
    if (best > 0) out.push({ text: rest.slice(0, best), strong: false });
    out.push({ text: bestTok, strong: true });
    rest = rest.slice(best + bestTok.length);
  }
  return out;
}

/**
 * Sample preview: a brief derived ONLY from the sample-mode edge detail the backend returned (no invented
 * numbers). The first learned/baseline item is shown as missing purely for illustration (the panel says so).
 */
export function sampleBriefFromEdge(detail: EdgeDetailDTO): ViewBrief {
  const parsed = parseEdgeId(detail.edgeId);
  const first = detail.learned[0];
  const items: BriefItemDTO[] = first
    ? detail.learned.map((l, i) => ({
        feature: l.feature,
        label: l.label,
        present: i === 0 ? false : true,
        evidence: l.evidence,
      }))
    : detail.baselineFeatures.map((f, i) => ({
        feature: f.feature,
        label: f.label,
        present: i === 0 ? false : null,
        evidence: '',
      }));
  const missing = items.filter((i) => i.present === false).map((i) => i.label);
  const signals = [...detail.signals].sort((a, b) => b.rate - a.rate).slice(0, 3);
  const note = [
    `Handoff: ${edgeLabel(detail.edgeId)}`,
    missing.length > 0 ? `Please add before handing over: ${missing.join(', ')}` : '',
  ]
    .filter((l) => l !== '')
    .join('\n');
  return {
    stage: parsed?.from ?? null,
    next: parsed?.to ?? null,
    edgeId: detail.edgeId,
    tier: null,
    baseline: first === undefined,
    partial: false,
    estimate: {
      missingRate: first?.rateMissing ?? null,
      nMissing: first?.nM ?? null,
      completeRate: detail.rateCompliant?.rate ?? null,
      nComplete: detail.rateCompliant?.n ?? null,
      edgeRate: detail.rate,
    },
    items,
    commonSignals: signals,
    exampleKeys: [],
    note,
    edgeN: detail.n,
  };
}

export function edgeTitle(brief: Pick<ViewBrief, 'stage' | 'next'>): string | null {
  if (brief.stage === null || brief.next === null) return null;
  return `${STAGE_LABELS[brief.stage]} → ${STAGE_LABELS[brief.next]}`;
}
