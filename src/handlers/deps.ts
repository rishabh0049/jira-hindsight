/**
 * Composition root: builds the real `AppDeps` ONCE per cold start (cached promise). The only file (with the Forge-bound
 * handler exports) that touches concrete adapters. When the dev-only `E2E_TOKEN` is set, the clock is wrapped in an
 * offset clock whose offset is refreshed from storage at the start of every invocation (webtrigger `POST /clock`).
 */
import { createAdapters } from '../adapters';
import type { AppDeps } from '../app/context';
import { OffsetClock } from './e2eClock';

let cached: Promise<AppDeps> | undefined;
let offsetClock: OffsetClock | undefined;

export function e2eEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (env.E2E_TOKEN ?? '') !== '';
}

export function getOffsetClock(): OffsetClock | undefined {
  return offsetClock;
}

export function createDeps(
  env: Readonly<Record<string, string | undefined>> = process.env,
): AppDeps {
  const a = createAdapters({ env });
  const clock = e2eEnabled(env) ? (offsetClock = new OffsetClock(a.clock, a.storage)) : a.clock;
  return {
    storage: a.storage,
    queue: a.queue,
    jira: a.jira,
    clock,
    logger: a.logger,
    crypto: a.crypto,
    compressor: a.compressor,
  };
}

/** Cached per cold start. Cheap on the hot path; refreshes the dev-only clock offset when enabled. */
export async function getDeps(): Promise<AppDeps> {
  cached ??= Promise.resolve(createDeps());
  const deps = await cached;
  await offsetClock?.load();
  return deps;
}
