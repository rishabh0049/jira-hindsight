/**
 * Jira points accounting (plan/05 §4 "Point accounting"). Costs of search/bulkfetch are UNVERIFIED (spike S8):
 * the model below is the documented per-object rule (1 base + 1 per issue object) and is easy to recalibrate.
 */
import { CONSTANTS } from '../../shared/vocab';
import { POINT_COSTS, estimatePoints } from './pointCosts';

/** Conservative estimate for processing one chunk of `n` issues (search + changelog [+ per-issue comment fallback]). */
export function estimateChunkPoints(n: number, commentFallbackIssues = 0): number {
  return (
    estimatePoints(POINT_COSTS.search, n) +
    estimatePoints(POINT_COSTS.changelogBulk, n) +
    commentFallbackIssues * POINT_COSTS.comments.base
  );
}

export class PointMeter {
  private usedPoints: number;
  private near = false;
  private exhausted = false;

  constructor(
    readonly budget: number = CONSTANTS.SYNC_POINT_BUDGET,
    used = 0,
  ) {
    this.usedPoints = used;
  }

  get used(): number {
    return this.usedPoints;
  }

  get remaining(): number {
    return Math.max(0, this.budget - this.usedPoints);
  }

  get nearLimit(): boolean {
    return this.near;
  }

  get quotaExhausted(): boolean {
    return this.exhausted;
  }

  add(points: number): void {
    if (Number.isFinite(points) && points > 0) this.usedPoints += points;
  }

  canAfford(estimate: number): boolean {
    return !this.exhausted && this.usedPoints + estimate <= this.budget;
  }

  markNearLimit(): void {
    this.near = true;
  }

  markQuotaExhausted(): void {
    this.exhausted = true;
  }
}
