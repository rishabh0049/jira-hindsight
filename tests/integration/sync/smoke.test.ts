import { describe, expect, it } from 'vitest';
import { Keys } from '@/app/keys';
import { RunSchema } from '@/app/records';
import { createTestApp } from '@tests/support/harness';
import { JiraWorld } from '@tests/support/fakes';

describe('sync smoke', () => {
  it('determinism: same inputs + FakeCrypto seed => identical storage dump', async () => {
    const run = async (): Promise<string> => {
      const app = createTestApp({ issues: 200, seed: 5, cryptoSeed: 'det' });
      await app.enable();
      await app.sync();
      await app.sync();
      return JSON.stringify(app.dump());
    };
    const [a, b] = [await run(), await run()];
    expect(a.length).toBeGreaterThan(1000);
    expect(a).toBe(b);
  });

  it('EC-01: a project with zero issues publishes an empty snapshot', async () => {
    const app = createTestApp({ world: new JiraWorld() });
    await app.enable();
    await app.sync();
    const mf = await app.manifest();
    expect(mf.success && mf.data?.seq).toBe(1);
    expect(mf.success && mf.data?.coverage).toEqual({ analyzed: 0, eligible: 0, pct: 100 });
    const snap = await app.snapshot();
    expect(snap.success && snap.data?.agg?.edges).toEqual([]);
    expect(app.storage.has('lease:PK')).toBe(false);
  });

  it('persists the run as queued before discovery starts', async () => {
    const app = createTestApp({ issues: 40, seed: 3 });
    await app.enable();
    const statuses: string[] = [];
    const inner = app.storage.transact.bind(app.storage);
    app.storage.transact = async (ops) => {
      for (const op of ops) {
        if (op.type === 'set' && op.key.startsWith('run:PK:')) {
          const parsed = RunSchema.safeParse(op.value);
          if (parsed.success) statuses.push(parsed.data.status);
        }
      }
      return inner(ops);
    };
    const started = await app.start();
    expect(started.success).toBe(true);
    expect(statuses[0]).toBe('queued');
    expect(statuses).toContain('discovering');
    if (started.success) {
      const run = RunSchema.parse(app.dump()[Keys.run('PK', started.data.runId)]);
      expect(['processing', 'finalizing', 'completed', 'completed_with_errors']).toContain(
        run.status,
      );
    }
  });

  it('EC-13: default issue types exclude Epics and sub-tasks from coverage', async () => {
    const world = new JiraWorld();
    world.createIssue({ type: 'Story' });
    world.createIssue({ type: 'Epic' });
    world.createIssue({ type: 'Sub-task' });
    const app = createTestApp({ world });
    await app.enable();
    await app.sync();
    const mf = await app.manifest();
    expect(mf.success && mf.data?.coverage.eligible).toBe(1);
  });
});
