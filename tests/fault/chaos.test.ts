/**
 * Seeded chaos property: whatever the platform and Jira throw at one sync (duplicate / lost / reordered / delayed
 * events, crashes after the write, KVS failures before AND after the commit, Jira 5xx / 429s), then
 *   1. every run reaches a terminal state once the watchdog has had its sweeps (no state that never terminates),
 *   2. no lease is leaked,
 *   3. whatever manifest exists references only keys that exist and decode (readers never see a partial snapshot),
 *   4. after the chaos stops, one clean full sync converges to the truth (equal to a fresh run on the same world).
 */
import { describe, expect, it } from 'vitest';
import { Keys } from '@/app/keys';
import { RunSchema, TERMINAL_RUN_STATUSES } from '@/app/records';
import { runWatchdog } from '@/app/sync/watchdog';
import { HOUR_MS } from '@/shared/vocab';
import { Rng } from '@tests/support/fakes';
import { createTestApp, publishedInstances } from '@tests/support/harness';

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

describe('chaos: one sync under random platform faults (seeded)', () => {
  it.each(SEEDS)(
    'seed %i: terminates, leaks nothing, never exposes a partial snapshot, converges',
    async (seed) => {
      const app = createTestApp({
        issues: 160,
        seed: 70,
        queue: { seed },
        cryptoSeed: `c${String(seed)}`,
      });
      await app.enable();
      const rng = new Rng(seed * 7919);

      // ── chaos ──
      app.queue.duplicate({ probability: 0.2, copies: 1 });
      app.queue.reorder(seed);
      app.queue.delay(0, 4_000);
      app.queue.dropBeforeConsume(2, { redeliver: true, redeliverAfterMs: 120_000 });
      app.queue.dropBeforeConsume(rng.int(0, 3));
      app.queue.crashAfterConsume(
        rng.int(0, 3),
        (e) => e.type === 'chunk' || e.type === 'finalize',
      );
      app.storage.failWhen(() => rng.chance(0.02), undefined, { afterCommit: false });
      app.storage.failWhen(() => rng.chance(0.015), undefined, { afterCommit: true });
      const jiraFaults = [
        app.jira.failWhen(() => rng.chance(0.08), { kind: 'TRANSIENT', message: 'x', status: 503 }),
        app.jira.failWhen(() => rng.chance(0.03), {
          kind: 'RATE_LIMIT_BURST',
          message: 'x',
          retryAfterSec: 1,
        }),
        app.jira.failWhen(() => rng.chance(0.01), {
          kind: 'RATE_LIMIT_QUOTA',
          message: 'x',
          retryAfterSec: 60,
        }),
      ];

      for (let round = 0; round < 6; round++) {
        if (round === 0 || round === 3) await app.start(); // an admin retries; ALREADY_RUNNING/failures are fine
        await app.drain({ untilMs: app.clock.now() + 20 * 60_000, guard: 50_000 });
        await app.clock.advance(31 * 60_000);
        await runWatchdog(app.deps);
      }

      // ── the chaos stops; the system must settle on its own ──
      app.queue.clearChaos();
      app.storage.clearFaults();
      for (const f of jiraFaults) f.cancel();
      const runs = (): { runId: string; status: string }[] =>
        app.storage.keys('run:PK:').map((k) => RunSchema.parse(app.storage.dump()[k]));
      let settled = false;
      for (let i = 0; i < 10 && !settled; i++) {
        await app.drain({ untilMs: app.clock.now() + 30 * 60_000, guard: 50_000 });
        settled = runs().every((r) => TERMINAL_RUN_STATUSES.has(r.status as never));
        if (!settled) {
          await app.clock.advance(HOUR_MS + 60_000);
          await runWatchdog(app.deps);
        }
      }
      expect(runs().filter((r) => !TERMINAL_RUN_STATUSES.has(r.status as never))).toEqual([]);
      await runWatchdog(app.deps); // frees a lease still held by a terminal run
      expect(app.storage.has(Keys.lease('PK'))).toBe(false);

      // a manifest, if any, is a complete snapshot
      const mf = await app.manifest();
      if (mf.success && mf.data !== undefined) {
        const snap = await app.snapshot();
        expect(snap.success && snap.data?.agg !== undefined).toBe(true);
        await expect(publishedInstances(app)).resolves.toBeDefined();
      }

      // ── convergence ──
      const finalId = await app.sync({ forceFull: true });
      const final = RunSchema.parse(app.storage.dump()[Keys.run('PK', finalId)]);
      expect(final.status).toBe('completed');
      const fresh = createTestApp({
        world: app.world.clone(),
        clockStart: final.watermarkAt,
        cryptoSeed: 'reference',
      });
      await fresh.enable();
      await fresh.sync();
      expect(await publishedInstances(app)).toEqual(await publishedInstances(fresh));
    },
    120_000,
  );
});
