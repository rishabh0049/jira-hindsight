import { describe, expect, it } from 'vitest';
import { overviewFixture } from '../../../tests/mocks/fixtures';
import { OTHER_ID, compareEdges, computeLayout } from './layout';

const fixture = overviewFixture();
const label = (e: { rate: number; n: number }): string => `${Math.round(e.rate * 100)}% · n=${e.n}`;

describe('computeLayout', () => {
  it('orders stage columns by stage order, left to right, whatever the input order', () => {
    const shuffled = [...fixture.stages].reverse();
    const layout = computeLayout(shuffled, fixture.edges, label);
    expect(layout.nodes.map((n) => n.id)).toEqual([
      'define',
      'build',
      'review',
      'verify',
      'release',
      'done',
    ]);
    const xs = layout.nodes.map((n) => n.x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
  });

  it('draws one Bézier ribbon per non-low-volume edge and collapses low-volume edges into "Other"', () => {
    const layout = computeLayout(fixture.stages, fixture.edges, label);
    const lowVolume = fixture.edges.filter((e) => e.lowVolume).map((e) => e.id);
    expect(lowVolume).toEqual(['define>review']);
    expect(layout.ribbons.map((r) => r.id)).not.toContain('define>review');
    expect(layout.ribbons).toHaveLength(fixture.edges.length - 1);
    expect(layout.other?.edges.map((e) => e.id)).toEqual(['define>review']);
    for (const r of layout.ribbons) expect(r.d).toMatch(/^M[\d.,-]+C/);
  });

  it('puts agent edges in the lane beneath the stages', () => {
    const layout = computeLayout(fixture.stages, fixture.edges, label);
    const agent = layout.ribbons.filter((r) => r.lane === 'agent');
    expect(agent.map((r) => r.id)).toEqual(['build>agent']);
    expect(layout.agentLane).not.toBeNull();
    const lowestNode = Math.max(...layout.nodes.map((n) => n.y + n.h));
    expect(layout.agentLane?.y ?? 0).toBeGreaterThan(lowestNode);
    const noAgent = computeLayout(
      fixture.stages,
      fixture.edges.filter((e) => e.to !== 'agent'),
      label,
    );
    expect(noAgent.agentLane).toBeNull();
  });

  it('keyboard order: main edges by stage order, then agent edges, then Other', () => {
    const layout = computeLayout(fixture.stages, fixture.edges, label);
    expect(layout.order).toEqual([
      'define>build',
      'build>review',
      'review>verify',
      'verify>release',
      'build>agent',
      OTHER_ID,
    ]);
  });

  it('ribbon width follows a square-root scale of weekly volume', () => {
    const [a, b, c] = [
      { ...fixture.edges[0]!, id: 'define>build' as const, volumePerWeek: 16, lowVolume: false },
      { ...fixture.edges[0]!, id: 'build>review' as const, volumePerWeek: 4, lowVolume: false },
      { ...fixture.edges[0]!, id: 'review>verify' as const, volumePerWeek: 1, lowVolume: false },
    ];
    const layout = computeLayout(fixture.stages, [a, b, c], label);
    const width = (id: string): number => layout.ribbons.find((r) => r.id === id)?.width ?? 0;
    const min = 4;
    // (w - min) is proportional to sqrt(volume): 16 -> 1, 4 -> 1/2, 1 -> 1/4
    expect((width('build>review') - min) / (width('define>build') - min)).toBeCloseTo(0.5, 5);
    expect((width('review>verify') - min) / (width('define>build') - min)).toBeCloseTo(0.25, 5);
  });

  it('assigns the loss-ramp step from the rate and prints the label text', () => {
    const layout = computeLayout(fixture.stages, fixture.edges, label);
    const defineBuild = layout.ribbons.find((r) => r.id === 'define>build');
    expect(defineBuild?.step).toBe(5);
    expect(defineBuild?.label.text).toBe('52% · n=112');
    expect(layout.ribbons.find((r) => r.id === 'verify>release')?.step).toBe(2);
  });

  it('survives an empty edge list, a single stage and edges whose stage is not in the DTO', () => {
    expect(computeLayout(fixture.stages, [], label).ribbons).toEqual([]);
    expect(computeLayout(fixture.stages, [], label).other).toBeNull();
    const one = computeLayout(fixture.stages.slice(0, 1), [], label);
    expect(one.nodes).toHaveLength(1);
    const missing = computeLayout(
      fixture.stages.filter((s) => s.id !== 'verify'),
      fixture.edges,
      label,
    );
    expect(missing.ribbons.map((r) => r.id)).not.toContain('review>verify');
    expect(missing.order).not.toContain('review>verify');
  });

  it('compareEdges sorts by source then target stage with the agent lane last', () => {
    const sorted = [...fixture.edges].sort(compareEdges).map((e) => e.id);
    expect(sorted).toEqual([
      'define>build',
      'define>review',
      'build>review',
      'build>agent',
      'review>verify',
      'verify>release',
    ]);
  });
});
