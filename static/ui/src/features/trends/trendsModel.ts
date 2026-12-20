/** Pure chart / comparison maths for the Trends tab (no React, no DOM): unit-testable. */
import { area, line } from 'd3-shape';
import { scaleLinear } from 'd3-scale';
import type { WeeklyPointDTO } from '@shared/defs';

const Z = 1.96;

/** Wilson 95% interval (same formula as the backend). n = 0 -> the vacuous [0, 1]. */
export function wilson(k: number, n: number): [number, number] {
  if (!(n > 0)) return [0, 1];
  const p = Math.min(1, Math.max(0, k / n));
  const denom = 1 + (Z * Z) / n;
  const centre = (p + (Z * Z) / (2 * n)) / denom;
  const half = (Z * Math.sqrt((p * (1 - p)) / n + (Z * Z) / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

export interface WeekComparison {
  latest: WeeklyPointDTO;
  prior: WeeklyPointDTO;
  /** Percentage points, latest - prior. */
  deltaPts: number;
}

/** Compares the two most recent COMPLETE weeks that have handoffs. Partial weeks never take part. */
export function compareLatestWeeks(points: readonly WeeklyPointDTO[]): WeekComparison | null {
  const complete = points.filter((p) => !p.partial && p.n > 0);
  const latest = complete[complete.length - 1];
  const prior = complete[complete.length - 2];
  if (!latest || !prior) return null;
  return { latest, prior, deltaPts: (latest.rate - prior.rate) * 100 };
}

/** Top `limit` edges by total handoffs (stable: ties broken by edge id). */
export function topEdges<T extends { edgeId: string; points: readonly WeeklyPointDTO[] }>(
  edges: readonly T[],
  limit = 6,
): T[] {
  const total = (e: T): number => e.points.reduce((s, p) => s + p.n, 0);
  return [...edges]
    .sort((a, b) => total(b) - total(a) || a.edgeId.localeCompare(b.edgeId))
    .slice(0, limit);
}

export interface ChartDot {
  x: number;
  y: number;
  partial: boolean;
  lowN: boolean;
  point: WeeklyPointDTO;
}

export interface ChartGeometry {
  width: number;
  height: number;
  linePath: string;
  bandPath: string;
  /** Dashed connector from the last complete week into the partial week. */
  partialPath: string;
  dots: ChartDot[];
  hatch: { x: number; width: number; y: number; height: number } | null;
  yTicks: { y: number; value: number }[];
  xTicks: { x: number; at: number }[];
  plot: { left: number; right: number; top: number; bottom: number };
}

export const CHART_SIZE = { width: 240, height: 132 } as const;
const PAD = { left: 34, right: 10, top: 8, bottom: 22 } as const;

export function chartGeometry(
  points: readonly WeeklyPointDTO[],
  minSupport: number,
  size: { width: number; height: number } = CHART_SIZE,
): ChartGeometry {
  const { width, height } = size;
  const left = PAD.left;
  const right = width - PAD.right;
  const top = PAD.top;
  const bottom = height - PAD.bottom;
  const last = Math.max(1, points.length - 1);
  const x = scaleLinear().domain([0, last]).range([left, right]);
  const cis = points.map((p) => wilson(p.k, p.n));
  const maxHi = points.reduce((m, p, i) => (p.n > 0 ? Math.max(m, cis[i]?.[1] ?? 0) : m), 0);
  const yMax = Math.min(1, Math.max(0.2, Math.ceil(maxHi * 10) / 10));
  const y = scaleLinear().domain([0, yMax]).range([bottom, top]);
  const indexed = points.map((p, i) => ({ p, i, ci: cis[i] ?? ([0, 1] as [number, number]) }));
  const complete = indexed.filter((d) => !d.p.partial && d.p.n > 0);

  const linePath =
    line<(typeof indexed)[number]>()
      .x((d) => x(d.i))
      .y((d) => y(d.p.rate))(complete) ?? '';
  const bandPath =
    area<(typeof indexed)[number]>()
      .x((d) => x(d.i))
      .y0((d) => y(d.ci[0]))
      .y1((d) => y(d.ci[1]))(complete) ?? '';

  const partialPoint = indexed.find((d) => d.p.partial && d.p.n > 0);
  const lastComplete = complete[complete.length - 1];
  const partialPath =
    partialPoint && lastComplete
      ? `M${x(lastComplete.i).toFixed(2)},${y(lastComplete.p.rate).toFixed(2)}L${x(partialPoint.i).toFixed(2)},${y(partialPoint.p.rate).toFixed(2)}`
      : '';

  const dots: ChartDot[] = indexed
    .filter((d) => d.p.n > 0)
    .map((d) => ({
      x: x(d.i),
      y: y(d.p.rate),
      partial: d.p.partial,
      lowN: d.p.n < minSupport,
      point: d.p,
    }));

  const colW = points.length > 1 ? (right - left) / last : 0;
  const partialIdx = indexed.findIndex((d) => d.p.partial);
  const hatch =
    partialIdx === -1
      ? null
      : {
          x: Math.max(left, x(partialIdx) - Math.max(colW, 8) / 2),
          width: Math.max(colW, 8),
          y: top,
          height: bottom - top,
        };

  const yTicks = [0, yMax / 2, yMax].map((value) => ({ y: y(value), value }));
  const firstWeek = points[0];
  const lastWeek = points[points.length - 1];
  const xTicks =
    firstWeek && lastWeek
      ? points.length > 1
        ? [
            { x: x(0), at: firstWeek.weekStart },
            { x: x(last), at: lastWeek.weekStart },
          ]
        : [{ x: x(0), at: firstWeek.weekStart }]
      : [];

  return {
    width,
    height,
    linePath,
    bandPath,
    partialPath,
    dots,
    hatch,
    yTicks,
    xTicks,
    plot: { left, right, top, bottom },
  };
}
