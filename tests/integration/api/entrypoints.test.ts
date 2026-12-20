/** The thin Forge-bound exports (real composition root; these inputs never reach Jira or KVS except where noted). */
import { describe, expect, it } from 'vitest';
import * as entry from '@/handlers';
import { createDeps, e2eEnabled } from '@/handlers/deps';
import { OffsetClock } from '@/handlers/e2eClock';

describe('composition root', () => {
  it('createDeps wires every port; the dev-only offset clock exists only with E2E_TOKEN', () => {
    const plain = createDeps({});
    expect(Object.keys(plain).sort()).toEqual([
      'clock',
      'compressor',
      'crypto',
      'jira',
      'logger',
      'queue',
      'storage',
    ]);
    expect(plain.clock).not.toBeInstanceOf(OffsetClock);
    expect(e2eEnabled({})).toBe(false);
    expect(e2eEnabled({ E2E_TOKEN: '' })).toBe(false);
    expect(e2eEnabled({ E2E_TOKEN: 'x' })).toBe(true);
    expect(createDeps({ E2E_TOKEN: 'x' }).clock).toBeInstanceOf(OffsetClock);
  });
});

describe('Forge-bound entry points', () => {
  it('uiResolver: no principal ⇒ UNAUTHORIZED (no Jira / KVS call is made)', async () => {
    const out = await entry.uiResolver(
      { call: { functionKey: 'getSyncStatus', payload: { projectKey: 'PK' } }, context: {} },
      {},
    );
    expect(out).toMatchObject({ success: false, error: { code: 'UNAUTHORIZED' } });
  });

  it('rovoRouter: no principal ⇒ structured UNAUTHORIZED', async () => {
    expect(await entry.rovoRouter({ projectKey: 'PK' }, {})).toMatchObject({
      success: false,
      error: { code: 'UNAUTHORIZED' },
    });
  });

  it('syncConsumer: malformed event is dropped', async () => {
    expect(await entry.syncConsumer({ body: { type: 'nope' } })).toBeUndefined();
  });

  it('e2eWebtrigger: 404 when E2E_TOKEN is not set (production behaviour)', async () => {
    expect(process.env.E2E_TOKEN ?? '').toBe('');
    const r = await entry.e2eWebtrigger({
      method: 'POST',
      path: '/reset',
      body: '{"projectKey":"PK"}',
    });
    expect(r.statusCode).toBe(404);
  });

  it('scheduledSync / watchdog never throw even when storage is unreachable', async () => {
    await expect(entry.scheduledSync()).resolves.toBeUndefined();
    await expect(entry.watchdog()).resolves.toBeUndefined();
  });
});
