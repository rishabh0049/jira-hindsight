/** Pure builders for the Trends export (CSV rows / JSON document). FR-20: snapshot version + settings included. */
import type { SettingsInput, TrendsDTO, WeeklyPointDTO } from '@shared/defs';
import { CONSTANTS } from '@shared/vocab';
import type { CsvCell } from '@ui/lib/download';
import { wilson } from '../trends/trendsModel';

export type ExportSettings = Pick<SettingsInput, 'windowHours' | 'lossThreshold' | 'lookbackDays'> &
  Partial<Pick<SettingsInput, 'issueTypes' | 'statusOverrides'>>;

export interface ExportMeta {
  projectKey: string;
  source: TrendsDTO['source'];
  seq: number;
  computedAt: number;
  weeks: number;
  settings: ExportSettings | null;
  settingsHash: string;
}

/** FNV-1a (32-bit) over canonical JSON of the analysis-relevant settings. Not cryptographic; a fingerprint. */
export function settingsHash(settings: ExportSettings | null): string {
  if (settings === null) return 'unknown';
  const canonical = JSON.stringify([
    settings.windowHours,
    settings.lossThreshold,
    settings.lookbackDays,
    [...(settings.issueTypes ?? [])].sort(),
    Object.entries(settings.statusOverrides ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    CONSTANTS.MIN_SUPPORT,
  ]);
  let h = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function exportMeta(
  projectKey: string,
  data: TrendsDTO,
  settings: ExportSettings | null,
): ExportMeta {
  return {
    projectKey,
    source: data.source,
    seq: data.seq,
    computedAt: data.computedAt,
    weeks: data.weeks,
    settings,
    settingsHash: settingsHash(settings),
  };
}

export const CSV_HEADER = [
  'project',
  'series',
  'edge_id',
  'label',
  'week_start_utc',
  'n',
  'k',
  'rate',
  'ci_low',
  'ci_high',
  'partial',
  'snapshot_seq',
  'snapshot_source',
  'computed_at_utc',
  'settings_hash',
  'window_hours',
  'loss_threshold',
  'lookback_days',
] as const;

const iso = (ms: number): string => new Date(ms).toISOString();
const r4 = (v: number): number => Math.round(v * 10_000) / 10_000;

function row(
  meta: ExportMeta,
  series: 'overall' | 'edge',
  edgeId: string,
  label: string,
  p: WeeklyPointDTO,
): CsvCell[] {
  const [lo, hi] = wilson(p.k, p.n);
  return [
    meta.projectKey,
    series,
    edgeId,
    label,
    iso(p.weekStart),
    p.n,
    p.k,
    r4(p.rate),
    r4(lo),
    r4(hi),
    p.partial,
    meta.seq,
    meta.source,
    iso(meta.computedAt),
    meta.settingsHash,
    meta.settings?.windowHours ?? null,
    meta.settings?.lossThreshold ?? null,
    meta.settings?.lookbackDays ?? null,
  ];
}

/** Rectangular table: one row per (series, week). Pass to `toCsv` / `downloadCsv`. */
export function trendsCsvRows(data: TrendsDTO, meta: ExportMeta): CsvCell[][] {
  const rows: CsvCell[][] = [[...CSV_HEADER]];
  for (const p of data.overall) rows.push(row(meta, 'overall', '', 'All handoffs', p));
  for (const e of data.byEdge)
    for (const p of e.points) rows.push(row(meta, 'edge', e.edgeId, e.label, p));
  return rows;
}

/** JSON document: meta + the same points + edge totals + the proof block when present. */
export function trendsJson(data: TrendsDTO, meta: ExportMeta): Record<string, unknown> {
  const totals = (points: readonly WeeklyPointDTO[]): { n: number; k: number } =>
    points.reduce((s, p) => ({ n: s.n + p.n, k: s.k + p.k }), { n: 0, k: 0 });
  return {
    meta: {
      project: meta.projectKey,
      snapshot: { seq: meta.seq, source: meta.source, computedAt: iso(meta.computedAt) },
      weeks: meta.weeks,
      settings: meta.settings,
      settingsHash: meta.settingsHash,
      minSupport: CONSTANTS.MIN_SUPPORT,
    },
    overall: data.overall.map((p) => ({ ...p, weekStart: iso(p.weekStart) })),
    edges: data.byEdge.map((e) => ({
      edgeId: e.edgeId,
      label: e.label,
      totals: totals(e.points),
      points: e.points.map((p) => ({ ...p, weekStart: iso(p.weekStart) })),
    })),
    proof: data.proof,
  };
}
