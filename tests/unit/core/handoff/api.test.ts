import { describe, expect, it } from 'vitest';
import * as codec from '@/core/codec';
import * as handoff from '@/core/handoff';
import * as bulk from '@/core/handoff/bulk';
import * as detect from '@/core/handoff/detect';
import * as score from '@/core/handoff/score';
import * as window from '@/core/handoff/window';

/** Contract guard: the signatures other slices code against (lead's pinned API). */
describe('pinned public API', () => {
  it('handoff modules export the agreed functions', () => {
    expect(typeof handoff.computeInstances).toBe('function');
    expect(handoff.computeInstances.length).toBe(2);
    expect(typeof detect.detectHandoffs).toBe('function');
    expect(detect.detectHandoffs.length).toBe(2);
    expect(window.nextHandoffAt.length).toBe(2);
    expect(window.windowEnd.length).toBe(3);
    expect(window.isClosed.length).toBe(2);
    expect(window.closePending.length).toBe(3);
    expect(score.scoreInstance.length).toBe(1);
    expect(bulk.countBulkTokens.length).toBe(1);
    expect(bulk.mergeBulkCounts.length).toBe(1);
    expect(bulk.applyBulkTokens.length).toBe(3);
  });

  it('the handoff index re-exports the same functions', () => {
    expect(handoff.detectHandoffs).toBe(detect.detectHandoffs);
    expect(handoff.scoreInstance).toBe(score.scoreInstance);
    expect(handoff.closePending).toBe(window.closePending);
    expect(handoff.applyBulkTokens).toBe(bulk.applyBulkTokens);
  });

  it('codec exports the agreed functions with the agreed defaults', () => {
    for (const fn of [codec.encodeBlock, codec.decodeBlock, codec.encodeBlob, codec.decodeBlob]) {
      expect(typeof fn).toBe('function');
      expect(fn.length).toBe(2);
    }
    expect(typeof codec.shardOf).toBe('function');
    expect(typeof codec.crc32).toBe('function');
    expect(codec.DEFAULT_MAX_BYTES).toBe(200 * 1024);
  });
});
