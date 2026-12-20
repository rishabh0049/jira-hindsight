/**
 * Dead chunk records: a chunk that could not be processed (poison, corrupt, never completed) is closed with a
 * tombstone so the run can still complete (`completed_with_errors`); its issues keep their previous instances.
 * Shared by the chunk handler (poison after repeated failures) and the watchdog (chunk never reported after the
 * re-push budget). Only issue ids, chunk numbers and an error code are stored — never ticket text.
 */
import { encodeBlob } from '../../core/codec';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import { Keys, TTL } from '../keys';
import type { ChunkRecord } from '../records';

/** Encoded chunk records stay well below the 240 KiB KVS value limit. */
export const CHUNK_MAX_BYTES = 150 * 1024;

export function buildDeadRecord(input: {
  runId: string;
  n: number;
  part: number;
  ids: readonly string[];
  code: string;
}): ChunkRecord {
  return {
    v: 1,
    runId: input.runId,
    n: input.n,
    part: input.part,
    processedIds: [],
    unavailableIds: [],
    remaining: [],
    instances: [],
    bulkTokens: [],
    errors: [{ code: `CHUNK_${input.code}`.slice(0, 64), count: input.ids.length }],
    degraded: [],
    pointsEst: 0,
    dead: { code: input.code.slice(0, 64), ids: [...input.ids] },
  };
}

/** Atomically writes the dead record and its completion marker (`c:false`). */
export async function persistDeadChunk(
  deps: Pick<AppDeps, 'storage' | 'compressor'>,
  record: ChunkRecord,
): Promise<Result<void>> {
  const encoded = encodeBlob(record, { compressor: deps.compressor, maxBytes: CHUNK_MAX_BYTES });
  if (!encoded.success) return encoded;
  return deps.storage.transact([
    {
      type: 'set',
      key: Keys.chunk(record.runId, record.n, record.part),
      value: encoded.data,
      ttlSeconds: TTL.chunk,
    },
    {
      type: 'set',
      key: Keys.chunkDone(record.runId, record.n, record.part),
      value: { c: false },
      ttlSeconds: TTL.chunk,
    },
  ]);
}
