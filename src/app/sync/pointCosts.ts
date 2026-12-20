/**
 * Estimated Jira rate-limit points per call (https://developer.atlassian.com/cloud/jira/platform/rate-limiting/):
 * "1 base + 1 per returned object" for issue-bearing reads.
 *
 * SPIKE S8 (UNVERIFIED): the real cost of `search/jql`, `changelog/bulkfetch` and the comment endpoints has not been
 * measured against a live site. These constants are ESTIMATES used only by the app's PointMeter to pause politely
 * before the hourly quota is hit; calibrate them from `X-RateLimit-*` headers during S8 and change ONLY this table.
 */
export interface PointCost {
  /** Cost of the request itself. */
  base: number;
  /** Cost per returned object (issue / change-log entry / comment). */
  perObject: number;
}

export const POINT_COSTS = {
  /** POST /rest/api/3/search/jql — SPIKE S8 */
  search: { base: 1, perObject: 1 },
  /** POST /rest/api/3/changelog/bulkfetch (per page; object = issue entry) — SPIKE S8 */
  changelogBulk: { base: 1, perObject: 1 },
  /** GET /rest/api/3/issue/{id}/comment (per page; object = comment) — SPIKE S8 */
  comments: { base: 1, perObject: 1 },
  /** GET /rest/api/3/issue/{key} — documented: 1 base + 1 for the issue object. */
  issue: { base: 1, perObject: 1 },
  /** GET /status, /field, /project/{key}/statuses, /mypermissions — metadata, base cost only (SPIKE S8). */
  metadata: { base: 1, perObject: 0 },
} as const satisfies Record<string, PointCost>;

export function estimatePoints(cost: PointCost, objects: number): number {
  return cost.base + cost.perObject * Math.max(0, objects);
}
