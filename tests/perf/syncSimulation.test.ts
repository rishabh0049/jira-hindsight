/**
 * Sync under Jira rate limits / latency (plan/08 §7): the whole pipeline (start → chunks → finalize) runs on the fake
 * clock against FakeJira. Asserts the run COMPLETES with a BOUNDED number of Jira calls (no retry storms) and bounded
 * fake-clock wall time. All numbers are deterministic (seeded world, virtual time).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { SIM_BUDGETS, simulateSync } from '../../scripts/lib/bench';
import type { SimResult } from '../../scripts/lib/bench';
import { limitFor, readBaseline } from '../../scripts/lib/benchRun';

const baseline = readBaseline();
const HOUR = 3_600_000;

describe('sync simulation: bounded calls and wall time', () => {
  const r = {} as Record<'clean' | 'latency' | 'burst429' | 'outage429', SimResult>;

  beforeAll(async () => {
    r.clean = await simulateSync('clean');
    r.latency = await simulateSync('latency');
    r.burst429 = await simulateSync('burst429');
    r.outage429 = await simulateSync('outage429');
  }, 120_000);

  it('every scenario completes', () => {
    for (const s of Object.values(r)) expect(s.status, s.scenario).toBe('completed');
  });

  it('latency adds fake-clock time but never extra calls', () => {
    expect(r.latency.calls).toBe(r.clean.calls);
    expect(r.latency.virtualMs).toBeGreaterThan(r.clean.virtualMs);
    expect(r.latency.virtualMs - r.clean.virtualMs).toBeLessThan(r.clean.calls * 1_500 + 1);
  });

  it('a 25-call 429 burst (Retry-After 2 s) costs a bounded number of retries', () => {
    expect(r.burst429.rateLimited).toBe(25);
    expect(r.burst429.calls).toBeLessThanOrEqual(
      r.clean.calls * SIM_BUDGETS.callRatio + SIM_BUDGETS.callSlack,
    );
    // Every limited call is retried at most a handful of times: no storm beyond the injected failures.
    expect(r.burst429.calls - r.clean.calls).toBeLessThanOrEqual(r.burst429.rateLimited * 2);
    expect(r.burst429.virtualMs).toBeLessThanOrEqual(r.clean.virtualMs + SIM_BUDGETS.timeSlackMs);
  });

  it('a 10-minute tenant-quota outage pauses the run instead of hammering Jira', () => {
    expect(r.outage429.rateLimited).toBeLessThanOrEqual(5);
    expect(r.outage429.calls).toBeLessThanOrEqual(
      r.clean.calls * SIM_BUDGETS.callRatio + SIM_BUDGETS.callSlack,
    );
    expect(r.outage429.virtualMs).toBeGreaterThanOrEqual(r.outage429.outageMs);
    expect(r.outage429.virtualMs).toBeLessThanOrEqual(2 * HOUR);
  });

  it('regression gate: calls and fake-clock time ≤ 2x baseline', () => {
    expect(
      baseline,
      'tests/perf/baseline.json missing (npx tsx scripts/bench.ts --write-baseline)',
    ).toBeDefined();
    expect(r.burst429.calls).toBeLessThanOrEqual(
      limitFor('simBurstCalls', baseline?.metrics.simBurstCalls),
    );
    expect(r.burst429.virtualMs).toBeLessThanOrEqual(
      limitFor('simBurstVirtualMs', baseline?.metrics.simBurstVirtualMs),
    );
    expect(r.outage429.calls).toBeLessThanOrEqual(
      limitFor('simOutageCalls', baseline?.metrics.simOutageCalls),
    );
    expect(r.outage429.virtualMs).toBeLessThanOrEqual(
      limitFor('simOutageVirtualMs', baseline?.metrics.simOutageVirtualMs),
    );
  });
});
