import { describe, expect, it } from 'vitest';
import { processChunk } from '@/app/sync/chunk';
import { createTestApp } from '@tests/support/harness';

describe('chunk handler: unexpected exceptions', () => {
  it('a thrown error (programmer error / SDK crash) is contained: retry, then dead chunk; no message text is logged', async () => {
    const app = createTestApp({ issues: 400, seed: 21 });
    await app.enable();
    const r = await app.start();
    if (!r.success) throw new Error('start');
    const body = app.queue.pushedBodies('chunk')[0];
    if (body === undefined) throw new Error('chunk');
    const jira = new Proxy(app.deps.jira, {
      get(t, p, rc) {
        if (p === 'searchIssues') {
          return () => {
            throw new Error('ticket text: secret roadmap');
          };
        }
        return Reflect.get(t, p, rc) as unknown;
      },
    });
    const deps = { ...app.deps, jira };
    expect((await processChunk(deps, body, 0)).status).toBe('retry');
    expect(await processChunk(deps, body, 3)).toEqual({ status: 'ok' });
    expect(JSON.stringify(app.logger.entries)).not.toContain('secret roadmap');
    expect(app.logger.entries.some((e) => e.message.includes('unexpected error'))).toBe(true);
  });
});
