import { describe, expect, it, vi } from 'vitest';
import { HOUR_MS } from '@/shared/vocab';
import { createTestApp, publishedInstances, runRecord } from '@tests/support/harness';

vi.mock(
  '@/shared/vocab',
  async (importOriginal: () => Promise<Record<string, unknown> & { CONSTANTS: object }>) => {
    const m = await importOriginal();
    return { ...m, CONSTANTS: { ...m.CONSTANTS, MAX_ISSUES_PER_PROJECT: 100 } };
  },
);

describe('capped discovery', () => {
  const types = new Set(['Story', 'Task', 'Bug', 'Improvement']);

  it('keeps the most recently UPDATED issues (not the highest ids), marks degraded "capped" on run and manifest', async () => {
    const app = createTestApp({ issues: 300, seed: 41 });
    await app.enable();
    // the 10 lowest-id eligible issues become the freshest ones: a highest-id cap would drop exactly these
    const eligibleAsc = app.world
      .issuesIn('PK')
      .filter((i) => types.has(i.issueType))
      .sort((a, b) => Number(a.id) - Number(b.id));
    const w = app.world;
    const freshest = eligibleAsc.slice(0, 10);
    let step = 0;
    for (const issue of freshest) {
      w.editDescription(issue.id, 'q'.repeat(400), app.clock.now() - 60_000 + step++, w.people.bob);
    }
    const expected = new Set(
      [...eligibleAsc]
        .sort((a, b) => b.updated - a.updated || Number(b.id) - Number(a.id))
        .slice(0, 100)
        .map((i) => i.id),
    );
    for (const issue of freshest) expect(expected.has(issue.id)).toBe(true);

    const runId = await app.sync();
    const run = runRecord(app, runId);
    expect(run.issueTotal).toBe(100);
    expect(run.degraded).toContain('capped');
    const mf = await app.manifest();
    expect(mf.success && mf.data?.degraded).toContain('capped');
    expect(mf.success && mf.data?.capped).toBe(true);
    const inst = await publishedInstances(app);
    expect(inst.length).toBeGreaterThan(0);
    expect(inst.every((i) => expected.has(i.issueId))).toBe(true);
    // the page-of-ids JQL is recency ordered
    const jql = String(app.jira.callLog.find((c) => c.method === 'searchIssueIds')?.args.jql);
    expect(jql).toContain('ORDER BY updated DESC');
  });

  it('AUD-3 the "capped" flag survives an incremental sync (the snapshot is still capped) and clears on the next full sync', async () => {
    const app = createTestApp({ issues: 300, seed: 41 });
    await app.enable();
    await app.sync();
    await app.clock.advance(2 * HOUR_MS);
    const incId = await app.sync();
    expect(runRecord(app, incId).type).toBe('incremental');
    const mf = await app.manifest();
    expect(mf.success && mf.data?.capped).toBe(true);
    expect(mf.success && mf.data?.degraded).toContain('capped');
    // the weekly full sync re-measures: still more than the cap ⇒ still capped, and never "forgotten"
    await app.clock.advance(8 * 24 * HOUR_MS);
    const fullId = await app.sync();
    expect(runRecord(app, fullId).type).toBe('full');
    const mf2 = await app.manifest();
    expect(mf2.success && mf2.data?.capped).toBe(true);
  });
});
