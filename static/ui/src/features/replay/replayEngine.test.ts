import { describe, expect, it } from 'vitest';
import { DAY_MS, HOUR_MS } from '@shared/vocab';
import type { ReplayEventDTO } from '@shared/defs';
import { replayFixture } from '../../../tests/mocks/fixtures';
import {
  MAX_RENDERED_EVENTS,
  buildLayout,
  createDotBuffer,
  createReplayEngine,
  dailySummary,
} from './replayEngine';

const EDGES = ['define>build', 'build>review', 'build>agent', 'review>verify'] as const;
const FROM = 1_000_000_000_000;
const TO = FROM + 30 * DAY_MS;

function synthetic(n: number): ReplayEventDTO[] {
  let s = 7;
  const rand = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  return Array.from({ length: n }, () => ({
    at: FROM + Math.floor(rand() * (TO - FROM)),
    edgeId: EDGES[Math.floor(rand() * EDGES.length)] ?? 'define>build',
    score: Math.floor(rand() * 101),
  })).sort((a, b) => a.at - b.at);
}

describe('buildLayout', () => {
  it('orders stage columns (agent last), one lane per distinct edge, ignores illegal edges', () => {
    const l = buildLayout([...EDGES, 'build>agent', 'verify>define', 'nonsense']);
    expect(l.stages.map((s) => s.id)).toEqual(['define', 'build', 'review', 'verify', 'agent']);
    expect(l.lanes.map((x) => x.edgeId)).toEqual([
      'define>build',
      'build>review',
      'build>agent',
      'review>verify',
    ]);
    const xs = l.stages.map((s) => s.x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    for (const lane of l.lanes) expect(lane.x0).not.toBe(lane.x1);
    expect(new Set(l.lanes.map((x) => x.y)).size).toBe(l.lanes.length);
    expect(l.height).toBeGreaterThan(l.lanes.at(-1)?.y ?? 0);
  });
  it('handles no edges', () => {
    const l = buildLayout([]);
    expect(l.stages).toEqual([]);
    expect(l.lanes).toEqual([]);
    expect(l.height).toBeGreaterThan(0);
  });
});

describe('engine', () => {
  const layout = buildLayout(EDGES);
  const events = synthetic(2000);
  const engine = createReplayEngine(events, layout, { from: FROM, to: TO });

  it('is deterministic and independent of input order', () => {
    const shuffled = [...events].reverse();
    const other = createReplayEngine(shuffled, layout, { from: FROM, to: TO });
    const a = createDotBuffer(2000);
    const b = createDotBuffer(2000);
    const t = FROM + 12 * DAY_MS;
    engine.visibleAt(t, a);
    other.visibleAt(t, b);
    expect(a.count).toBe(b.count);
    expect(Array.from(a.x.slice(0, a.count))).toEqual(Array.from(b.x.slice(0, b.count)));
    expect(engine.size).toBe(2000);
  });

  it('dots move along their lane, fade, and vanish after travelMs', () => {
    const e: ReplayEventDTO = { at: FROM + DAY_MS, edgeId: 'define>build', score: 80 };
    const eng = createReplayEngine([e], layout, { from: FROM, to: TO });
    const lane = layout.lanes.find((l) => l.edgeId === 'define>build');
    const out = createDotBuffer(1);
    expect(eng.visibleAt(e.at - 1, out)).toBe(0);
    expect(eng.visibleAt(e.at, out)).toBe(1);
    expect(out.x[0]).toBeCloseTo(lane?.x0 ?? NaN, 3);
    expect(out.opacity[0]).toBeCloseTo(1, 5);
    expect(out.step[0]).toBe(5);
    eng.visibleAt(e.at + eng.travelMs / 2, out);
    expect(out.x[0]).toBeCloseTo(((lane?.x0 ?? 0) + (lane?.x1 ?? 0)) / 2, 3);
    expect(out.opacity[0]).toBeGreaterThan(0);
    expect(out.opacity[0]).toBeLessThan(1);
    expect(eng.visibleAt(e.at + eng.travelMs, out)).toBe(0);
  });

  it('counts events through a time and ignores unknown edges / caps at MAX_RENDERED_EVENTS', () => {
    expect(engine.countThrough(FROM - 1)).toBe(0);
    expect(engine.countThrough(TO)).toBe(2000);
    const many = synthetic(2500);
    const capped = createReplayEngine(
      [...many, { at: FROM, edgeId: 'zzz' as ReplayEventDTO['edgeId'], score: 1 }],
      layout,
      {
        from: FROM,
        to: TO,
      },
    );
    expect(capped.size).toBeLessThanOrEqual(MAX_RENDERED_EVENTS);
  });

  it('visibleAt never exceeds the buffer capacity', () => {
    const small = createDotBuffer(3);
    expect(engine.visibleAt(FROM + 15 * DAY_MS + 5 * HOUR_MS, small)).toBeLessThanOrEqual(3);
  });

  it('step mode places every event of a day mid-lane, fully opaque', () => {
    const out = createDotBuffer(2000);
    let total = 0;
    for (let d = 0; d < 30; d++)
      total += engine.dayDots(FROM + d * DAY_MS, FROM + (d + 1) * DAY_MS, out);
    expect(total).toBe(2000);
    engine.dayDots(FROM, FROM + DAY_MS, out);
    expect(out.opacity[0]).toBe(1);
  });

  it('coarse timing sanity: 1,000 frames over 2,000 events stay well inside a frame budget (no allocation)', () => {
    const out = createDotBuffer(2000);
    const start = performance.now();
    for (let f = 0; f < 1000; f++) engine.visibleAt(FROM + (f / 1000) * (TO - FROM), out);
    const perFrameMs = (performance.now() - start) / 1000;
    // Generous bound (CI noise): a frame must cost far less than the 16 ms budget.
    expect(perFrameMs).toBeLessThan(2);
  });

  it('works with the fixture replay', () => {
    const r = replayFixture({ mode: 'live' });
    const lay = buildLayout(r.events.map((e) => e.edgeId));
    const eng = createReplayEngine(r.events, lay, { from: r.from, to: r.to });
    expect(eng.size).toBe(r.events.length);
  });
});

describe('dailySummary', () => {
  it('buckets by 24 h from the start, counts losses at the threshold, clamps the end', () => {
    const ev: ReplayEventDTO[] = [
      { at: FROM, edgeId: 'define>build', score: 25 },
      { at: FROM + 1, edgeId: 'define>build', score: 24 },
      { at: FROM + DAY_MS + 5, edgeId: 'define>build', score: 90 },
      { at: TO, edgeId: 'define>build', score: 10 },
      { at: TO + 1, edgeId: 'define>build', score: 10 },
    ];
    const d = dailySummary(ev, FROM, TO, 25);
    expect(d).toHaveLength(30);
    expect(d[0]).toMatchObject({ n: 2, losses: 1, meanScore: 24.5 });
    expect(d[1]).toMatchObject({ n: 1, losses: 1, meanScore: 90 });
    expect(d[29]?.n).toBe(1);
    expect(d[2]?.meanScore).toBeNull();
    expect(d.reduce((s, x) => s + x.n, 0)).toBe(4);
  });
});
