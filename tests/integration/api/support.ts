/**
 * Test environment for the read side (queries, Rovo router, handlers): the REAL sync pipeline over a generated
 * `JiraWorld` (startSync + drain the in-memory queue with `handleSyncEvent`), then use-cases run against the result.
 */
import type { AppDeps } from '@/app/context';
import type { GuardDigest } from '@/core/aggregate/types';
import { decodeBlob, encodeBlob } from '@/core/codec';
import type { SnapshotManifest } from '@/app/records';
import { Keys } from '@/app/keys';
import { enableProject } from '@/app/settings/service';
import { handleSyncEvent } from '@/app/sync/consumer';
import { startSync } from '@/app/sync/orchestrator';
import type { Caller } from '@/app/queries';
import {
  CapturingLogger,
  FakeClock,
  FakeCrypto,
  FakeJira,
  InMemoryQueue,
  InMemoryStorage,
  JiraWorld,
  realCompressor,
} from '@tests/support/fakes';
import type { Actor, GenerateOptions } from '@tests/support/fakes';
import { saveSettings } from '@/app/settings/service';
import { DEFAULT_NOW } from '@tests/support/fakes';
import { toSettingsInput, loadSettings } from '@/app/settings/service';

export interface ApiEnv {
  clock: FakeClock;
  storage: InMemoryStorage;
  queue: InMemoryQueue;
  world: JiraWorld;
  jira: FakeJira;
  logger: CapturingLogger;
  crypto: FakeCrypto;
  deps: AppDeps;
  /** Switch the acting Jira user (permissions are enforced by FakeJira for `asUser` calls) and return the caller. */
  as(actor: Actor): Caller;
  /** Enable the project, run a full sync and drain the queue. */
  sync(projectKey?: string): Promise<void>;
  drain(): Promise<void>;
}

export interface ApiEnvOptions {
  seed?: number;
  issues?: number;
  /** Do not generate issues (empty world). */
  empty?: boolean;
  spanDays?: number;
  world?: JiraWorld;
  /** Extra `JiraWorld.generate` options (e.g. `agentShare: 0`). */
  generate?: Partial<GenerateOptions>;
}

export function makeEnv(options: ApiEnvOptions = {}): ApiEnv {
  const clock = new FakeClock({ autoAdvance: true, start: DEFAULT_NOW });
  const world = options.world ?? new JiraWorld({ now: clock.now() });
  if (options.world === undefined && options.empty !== true) {
    world.generate({
      seed: options.seed ?? 7,
      issues: options.issues ?? 400,
      spanDays: options.spanDays ?? 70,
      ...options.generate,
    });
  }
  const storage = new InMemoryStorage({ clock });
  const queue = new InMemoryQueue({ clock });
  const jira = new FakeJira(world, { clock });
  const logger = new CapturingLogger();
  const crypto = new FakeCrypto();
  const deps: AppDeps = { storage, queue, jira, clock, logger, crypto, compressor: realCompressor };

  const drain = async (): Promise<void> => {
    await queue.drain((event, meta) =>
      handleSyncEvent(deps, event, { retryCount: meta.retryCount }),
    );
  };
  return {
    clock,
    storage,
    queue,
    world,
    jira,
    logger,
    crypto,
    deps,
    drain,
    as(actor) {
      jira.setUser(actor);
      return { accountId: actor.accountId };
    },
    async sync(projectKey = 'PK') {
      const en = await enableProject(deps, projectKey);
      if (!en.success) throw new Error(`enable failed: ${en.error.code}`);
      const s = await startSync(deps, { projectKey, trigger: 'manual' });
      if (!s.success) throw new Error(`startSync failed: ${s.error.code}`);
      await drain();
    },
  };
}

export { Keys, saveSettings, toSettingsInput, loadSettings };

/** Rewrites the published guard digest in place (test seam to craft learned checklists with exact numbers). */
export async function rewriteGuardDigest(
  env: ApiEnv,
  projectKey: string,
  mutate: (d: GuardDigest) => void,
): Promise<void> {
  const mf = await env.storage.get<SnapshotManifest>(Keys.manifest(projectKey));
  if (!mf.success || mf.data === undefined) throw new Error('no manifest');
  const raw = await env.storage.get<string>(mf.data.keys.gd);
  if (!raw.success || raw.data === undefined) throw new Error('no digest');
  const dec = decodeBlob<GuardDigest>(raw.data, { compressor: env.deps.compressor });
  if (!dec.success) throw new Error('decode');
  mutate(dec.data);
  const enc = encodeBlob(dec.data, { compressor: env.deps.compressor });
  if (!enc.success) throw new Error('encode');
  await env.storage.set(mf.data.keys.gd, enc.data);
}
