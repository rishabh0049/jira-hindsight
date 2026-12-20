/**
 * Sample mode (plan/06 §1): `generateSample(seed=1337, now)` → the SAME aggregators as live data → the SAME DTOs.
 */
import { computeAggregates } from '../aggregate';
import type { AggregateSnapshot, GuardDigest, ReplayDigest } from '../aggregate';
import type { Instance, Ms } from '../types';
import {
  generateSample,
  SAMPLE_LOOKBACK_DAYS,
  SAMPLE_LOSS_THRESHOLD,
  SAMPLE_WINDOW_MS,
} from './generator';
import type { SampleMeta, SampleOptions } from './generator';

export { mulberry32 } from './prng';
export { sampleScore } from './score';
export {
  generateSample,
  SAMPLE_HANDOFFS,
  SAMPLE_LOOKBACK_DAYS,
  SAMPLE_LOSS_THRESHOLD,
  SAMPLE_WEEKS,
  SAMPLE_WINDOW_MS,
} from './generator';
export type { PlantedEffect, SampleMeta, SampleOptions } from './generator';

export function sampleSnapshot(
  seed: number,
  now: Ms,
  opts?: SampleOptions,
): { agg: AggregateSnapshot; guard: GuardDigest; replay: ReplayDigest; meta: SampleMeta } {
  const { instances, meta } = generateSample(seed, now, opts);
  const out = computeAggregates(instances satisfies readonly Instance[], {
    now,
    windowMs: SAMPLE_WINDOW_MS,
    lossThreshold: SAMPLE_LOSS_THRESHOLD,
    lookbackDays: SAMPLE_LOOKBACK_DAYS,
    installAt: meta.installAt,
  });
  return { ...out, meta };
}
