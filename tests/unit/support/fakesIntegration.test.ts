import { describe, expect, it } from 'vitest';
import {
  FakeClock,
  FakeJira,
  InMemoryQueue,
  InMemoryStorage,
  JiraWorld,
} from '@tests/support/fakes';

describe('fakes together', () => {
  it('a generated world is searchable and a queue+storage pair converges', async () => {
    const clock = new FakeClock({ autoAdvance: true });
    const world = new JiraWorld();
    const s = world.generate({ seed: 3, issues: 60 });
    const jira = new FakeJira(world, { clock });
    const r = await jira.searchIssueIds({ jql: 'project = "PK"' }, { as: 'app', timeoutMs: 1000 });
    expect(r.success && r.data.data.ids.length).toBe(s.issues);

    const storage = new InMemoryStorage({ clock });
    const queue = new InMemoryQueue({ clock });
    queue.duplicate({ probability: 1, copies: 2 });
    await queue.push([{ body: { type: 'finalize', runId: 'r', projectKey: 'PK', attempt: 0 } }]);
    await queue.drain(async (_e, meta) => {
      await storage.setIfAbsent('done:r', { by: meta.eventId });
    });
    expect(queue.delivered).toHaveLength(3);
    expect(storage.keys()).toEqual(['done:r']);
  });
});
