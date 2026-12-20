import { describe, expect, it } from 'vitest';
import { getBootstrap, getOverview } from '@/app/queries';
import { makeEnv } from './support';

describe('real pipeline → queries smoke', () => {
  it('a synced project is readable through the use-cases', async () => {
    const env = makeEnv({ issues: 150 });
    await env.sync();
    const caller = env.as(env.world.people.bob);
    const o = await getOverview(env.deps, caller, { projectKey: 'PK', mode: 'live' });
    expect(o.success).toBe(true);
    const b = await getBootstrap(env.deps, caller, { projectKey: 'PK' });
    expect(b).toMatchObject({
      success: true,
      data: { manifest: { seq: 1 }, run: { status: 'completed' } },
    });
  });
});
