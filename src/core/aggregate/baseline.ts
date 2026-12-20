/**
 * Static baseline checklist (plan/04 §8): shown, clearly labelled "Baseline (not learned yet)", when an edge has
 * too little data to learn from. Keyed by the TARGET stage of the edge.
 */
import type { FeatureId, StageId } from '../types';

const BASELINE_BY_TARGET: Readonly<Partial<Record<StageId, readonly FeatureId[]>>> = {
  build: ['acceptance_criteria', 'description_ok', 'estimate', 'parent_link'],
  review: ['description_ok', 'issue_links'],
  verify: ['acceptance_criteria', 'description_ok', 'attachment'],
  release: ['issue_links', 'fix_version'],
  agent: ['description_ok', 'acceptance_criteria', 'issue_links', 'attachment'],
};

const BASELINE_DEFAULT: readonly FeatureId[] = ['description_ok'];

/** Baseline features for a handoff into `to` (`*>build`, `*>review`, …; anything else ⇒ `description_ok`). */
export function baselineFeaturesFor(to: StageId): FeatureId[] {
  return [...(BASELINE_BY_TARGET[to] ?? BASELINE_DEFAULT)];
}
