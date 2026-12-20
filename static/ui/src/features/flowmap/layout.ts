import { linkHorizontal, linkVertical } from 'd3-shape';
import { scaleSqrt } from 'd3-scale';
import type { EdgeSummaryDTO, OverviewDTO } from '@shared/defs';
import { STAGE_ORDER } from '@shared/vocab';
import type { EdgeId, RealStageId, StageId } from '@shared/vocab';
import { lossStep } from '@ui/lib/lossRamp';
import type { LossStep } from '@ui/lib/lossRamp';

export const MAP_WIDTH = 960;
const MARGIN_X = 72;
const NODE_W = 14;
const SLOT_GAP = 6;
const MIN_RIBBON = 4;
const MAX_RIBBON = 34;
const MIN_NODE_H = 40;
// Room for the legend row (y 0-40) above the stage headings, which sit 14 px above the nodes.
const TOP = 84;
const LANE_H = 30;
const LANE_OFFSET = 78;
const OTHER_H = 28;
const LABEL_H = 20;

export const OTHER_ID = '__other';

export interface NodeBox {
  id: RealStageId;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Ribbon {
  id: EdgeId;
  edge: EdgeSummaryDTO;
  /** SVG path data of the Bézier centre line (drawn with `stroke-width = width`). */
  d: string;
  width: number;
  step: LossStep;
  lane: 'main' | 'agent';
  label: { x: number; y: number; w: number; h: number; text: string };
}

export interface MapLayout {
  width: number;
  height: number;
  nodes: NodeBox[];
  ribbons: Ribbon[];
  agentLane: { x: number; y: number; w: number; h: number } | null;
  other: { edges: EdgeSummaryDTO[]; x: number; y: number; w: number; h: number } | null;
  /** Keyboard / reading order: main edges by stage order, then agent edges, then the "Other" group. */
  order: string[];
}

export type LabelFormatter = (edge: EdgeSummaryDTO) => string;

const stageOrder = (id: StageId): number => (id === 'agent' ? 1000 : STAGE_ORDER[id]);

export function compareEdges(a: EdgeSummaryDTO, b: EdgeSummaryDTO): number {
  return stageOrder(a.from) - stageOrder(b.from) || stageOrder(a.to) - stageOrder(b.to);
}

function textWidth(text: string): number {
  return Math.round(text.length * 6.6 + 14);
}

function append(map: Map<string, EdgeSummaryDTO[]>, key: string, edge: EdgeSummaryDTO): void {
  const list = map.get(key);
  if (list) list.push(edge);
  else map.set(key, [edge]);
}

interface Link {
  source: [number, number];
  target: [number, number];
}
const horizontal = linkHorizontal<Link, [number, number]>()
  .source((l) => l.source)
  .target((l) => l.target);
const vertical = linkVertical<Link, [number, number]>()
  .source((l) => l.source)
  .target((l) => l.target);

/**
 * Pure layout of the flow map: stages are ordered columns, edges are Bézier ribbons whose width follows a
 * square-root scale of weekly volume, the agent lane sits underneath, low-volume edges collapse to "Other".
 */
export function computeLayout(
  stages: OverviewDTO['stages'],
  edges: readonly EdgeSummaryDTO[],
  labelOf: LabelFormatter,
): MapLayout {
  const columns = stages
    .filter((s): s is typeof s & { id: RealStageId } => s.id !== 'agent')
    .sort((a, b) => a.order - b.order);
  const visible = edges.filter((e) => !e.lowVolume).sort(compareEdges);
  const collapsed = edges.filter((e) => e.lowVolume).sort(compareEdges);

  const maxVolume = Math.max(1e-9, ...visible.map((e) => e.volumePerWeek));
  const scale = scaleSqrt().domain([0, maxVolume]).range([MIN_RIBBON, MAX_RIBBON]).clamp(true);
  const widthOf = (e: EdgeSummaryDTO): number => Math.max(MIN_RIBBON, scale(e.volumePerWeek));

  const colStep =
    columns.length > 1 ? (MAP_WIDTH - 2 * MARGIN_X - NODE_W) / (columns.length - 1) : 0;
  const mainEdges = visible.filter((e) => e.to !== 'agent');
  const agentEdges = visible.filter((e) => e.to === 'agent');

  const sumFor = (list: EdgeSummaryDTO[]): number =>
    list.reduce((s, e) => s + widthOf(e), 0) + SLOT_GAP * Math.max(0, list.length - 1);

  const outOf = new Map<string, EdgeSummaryDTO[]>();
  const into = new Map<string, EdgeSummaryDTO[]>();
  for (const e of mainEdges) {
    append(outOf, e.from, e);
    append(into, e.to, e);
  }
  for (const list of into.values()) list.sort((a, b) => stageOrder(a.from) - stageOrder(b.from));
  for (const list of outOf.values()) list.sort((a, b) => stageOrder(a.to) - stageOrder(b.to));

  const heights = columns.map((c) =>
    Math.max(MIN_NODE_H, sumFor(outOf.get(c.id) ?? []), sumFor(into.get(c.id) ?? [])),
  );
  const plotH = Math.max(MIN_NODE_H, ...heights);
  const nodes: NodeBox[] = columns.map((c, i) => {
    const h = heights[i] ?? MIN_NODE_H;
    return {
      id: c.id,
      label: c.label,
      x: MARGIN_X + i * colStep,
      y: TOP + (plotH - h) / 2,
      w: NODE_W,
      h,
    };
  });
  const nodeById = new Map(nodes.map((n) => [n.id, n] as const));

  const ribbons: Ribbon[] = [];
  const slot = (
    map: Map<string, EdgeSummaryDTO[]>,
    nodeId: string,
    edge: EdgeSummaryDTO,
  ): number => {
    const node = nodeById.get(nodeId as RealStageId);
    const list = map.get(nodeId) ?? [];
    if (!node) return TOP;
    let y = node.y + (node.h - sumFor(list)) / 2;
    for (const e of list) {
      const w = widthOf(e);
      if (e.id === edge.id) return y + w / 2;
      y += w + SLOT_GAP;
    }
    return node.y + node.h / 2;
  };

  const pushRibbon = (
    edge: EdgeSummaryDTO,
    d: string | null,
    lane: 'main' | 'agent',
    mid: [number, number],
  ): void => {
    const text = labelOf(edge);
    const w = textWidth(text);
    ribbons.push({
      id: edge.id,
      edge,
      d: d ?? '',
      width: widthOf(edge),
      step: lossStep(edge.rate),
      lane,
      label: { x: mid[0], y: mid[1], w, h: LABEL_H, text },
    });
  };

  for (const e of mainEdges) {
    const from = nodeById.get(e.from);
    const to = nodeById.get(e.to as RealStageId);
    if (!from || !to) continue; // unknown stage in the DTO: still listed in the table
    const sy = slot(outOf, e.from, e);
    const ty = slot(into, e.to, e);
    const source: [number, number] = [from.x + from.w, sy];
    const target: [number, number] = [to.x, ty];
    pushRibbon(e, horizontal({ source, target }), 'main', [
      (source[0] + target[0]) / 2,
      (source[1] + target[1]) / 2,
    ]);
  }

  const laneY = TOP + plotH + LANE_OFFSET;
  const laneVisible = agentEdges.some((e) => nodeById.has(e.from));
  for (const e of agentEdges) {
    const from = nodeById.get(e.from);
    if (!from) continue;
    const source: [number, number] = [from.x + from.w / 2, from.y + from.h];
    const target: [number, number] = [from.x + from.w / 2 + Math.min(40, colStep / 4), laneY];
    pushRibbon(e, vertical({ source, target }), 'agent', [
      (source[0] + target[0]) / 2,
      (source[1] + target[1]) / 2,
    ]);
  }

  const agentLane = laneVisible
    ? { x: MARGIN_X - 24, y: laneY, w: MAP_WIDTH - 2 * MARGIN_X + 48, h: LANE_H }
    : null;
  const afterPlot = agentLane ? laneY + LANE_H : TOP + plotH;
  const other =
    collapsed.length > 0
      ? {
          edges: collapsed,
          x: MARGIN_X - 24,
          y: afterPlot + 20,
          w: 300,
          h: OTHER_H,
        }
      : null;
  const height = (other ? other.y + other.h : afterPlot) + 16;

  const order: string[] = [
    ...ribbons.filter((r) => r.lane === 'main').map((r) => r.id),
    ...ribbons.filter((r) => r.lane === 'agent').map((r) => r.id),
    ...(other ? [OTHER_ID] : []),
  ];
  return { width: MAP_WIDTH, height, nodes, ribbons, agentLane, other, order };
}
