import { ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import type { QueueEvent } from '../ports/queue';
import { Keys, TTL } from '../keys';
import { SYNC } from './env';

export function pushEvents(
  deps: Pick<AppDeps, 'queue'>,
  events: readonly QueueEvent[],
): Promise<Result<void>> {
  if (events.length === 0) return Promise.resolve(ok(undefined));
  return deps.queue.push(events);
}

/** Per-project bulkhead: at most N concurrent chunk consumers (keeps Jira burst limits and other projects safe). */
export function concurrencyFor(projectKey: string): { key: string; limit: number } {
  return { key: `sync:${projectKey}`, limit: SYNC.QUEUE_CONCURRENCY_LIMIT };
}

/**
 * Pushes chunk events in WAVES so the 500 events/min/install push limit is never exceeded (EC-52). Delaying an event
 * (`delayInSeconds`) does NOT reduce the push rate, so the overflow is fed later: the first wave goes out now together
 * with `extra` events and a delayed `resume` event; a `feed:{runId}` cursor remembers where the next wave starts, and
 * the resume handler (`feedNextWave`) pushes it. `events` must be ascending by chunk number.
 */
export async function fanOut(
  deps: Pick<AppDeps, 'storage' | 'queue' | 'logger'>,
  run: { runId: string; project: string },
  events: readonly QueueEvent[],
  extra: readonly QueueEvent[] = [],
): Promise<Result<void>> {
  const reserved = extra.length + 1; // + the resume event
  const waveSize = Math.max(1, SYNC.PUSH_EVENTS_PER_MINUTE - reserved);
  const head = events.slice(0, waveSize);
  const rest = events.slice(waveSize);
  const out: QueueEvent[] = [...head];
  const next = rest[0]?.body;
  if (next?.type === 'chunk') {
    const cursor = await deps.storage.set(
      Keys.feed(run.runId),
      { next: next.n },
      { ttlSeconds: TTL.feed },
    );
    if (!cursor.success) return cursor;
    out.push({
      body: { type: 'resume', runId: run.runId, projectKey: run.project },
      delayInSeconds: SYNC.PUSH_WAVE_SECONDS,
    });
  }
  return pushEvents(deps, [...out, ...extra]);
}
