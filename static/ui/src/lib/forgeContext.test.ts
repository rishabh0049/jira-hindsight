import { describe, expect, it } from 'vitest';
import { ensureHindsightMock } from '../../tests/mocks/bridge';
import { getForgeContext, resetForgeContextCache } from './forgeContext';

describe('getForgeContext', () => {
  it('caches a success', async () => {
    const a = await getForgeContext();
    const b = await getForgeContext();
    expect(a).toBe(b);
    expect(a?.surface).toBe('project');
  });
  it('resolves null on failure and is not cached', async () => {
    const mock = ensureHindsightMock();
    mock.setContext({ failContext: true });
    expect(await getForgeContext()).toBeNull();
    mock.setContext({ failContext: false });
    expect((await getForgeContext())?.projectKey).toBe('PROJ');
    resetForgeContextCache();
  });
});
