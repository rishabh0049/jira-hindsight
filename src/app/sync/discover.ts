/**
 * Issue discovery (plan/05 §3.1 step 4): JQL pages of ids only. Uses ONLY relative durations (`-90d`, `-5h`) so
 * timezone ambiguity cannot occur (EC-29); incremental discovery overlaps by 1 h to tolerate search eventual
 * consistency (EC-28).
 */
import { CONSTANTS, HOUR_MS } from '../../shared/vocab';
import { fail, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { JiraFailure } from '../ports/jira';
import type { AppDeps } from '../context';
import { callJira } from './retry';
import type { RetryContext } from './retry';
import { SYNC } from './env';

/** Quote a JQL string literal (escape backslash and double quote). */
export function jqlQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export interface DiscoverQuery {
  projectKey: string;
  issueTypes: readonly string[];
  type: 'full' | 'incremental';
  lookbackDays: number;
  /** Hours since the last snapshot (incremental only). */
  ageHours?: number;
}

export function buildDiscoverJql(q: DiscoverQuery): string {
  const parts = [`project = ${jqlQuote(q.projectKey)}`];
  if (q.issueTypes.length > 0) {
    parts.push(`issuetype in (${q.issueTypes.map(jqlQuote).join(', ')})`);
  }
  if (q.type === 'incremental' && q.ageHours !== undefined) {
    parts.push(`updated >= -${Math.max(1, Math.ceil(q.ageHours)) + 1}h`);
  } else {
    parts.push(`updated >= -${q.lookbackDays}d`);
  }
  // Most recently updated first: when the project exceeds MAX_ISSUES_PER_PROJECT the cap keeps the freshest issues
  // (PLAN §3). Paging a DESC-by-updated list can only produce duplicates (an issue updated mid-scan jumps to the
  // front and shifts the rest down), never a gap — and duplicates are collapsed below.
  return `${parts.join(' AND ')} ORDER BY updated DESC`;
}

/** Hours elapsed since `computedAt`, rounded up. */
export function ageHoursSince(now: number, computedAt: number): number {
  return Math.max(1, Math.ceil((now - computedAt) / HOUR_MS));
}

export interface Discovered {
  /**
   * Ascending numeric order (the chunk plan is positional), deduplicated, capped to MAX_ISSUES_PER_PROJECT keeping the
   * MOST RECENTLY UPDATED issues (the JQL is `ORDER BY updated DESC`). `capped` is also set when the page safety valve
   * stopped the scan with more results pending — an incomplete scan is never reported as complete.
   */
  ids: string[];
  capped: boolean;
}

export async function discoverIssueIds(
  deps: Pick<AppDeps, 'jira'>,
  retry: RetryContext,
  jql: string,
): Promise<Result<Discovered, JiraFailure>> {
  const cap = CONSTANTS.MAX_ISSUES_PER_PROJECT;
  // Insertion order = recency order (first occurrence wins), so `slice(0, cap)` keeps the freshest issues.
  const seen = new Set<string>();
  let cursor: string | undefined;
  let complete = false;
  for (let page = 0; page < SYNC.MAX_DISCOVERY_PAGES; page++) {
    const r = await callJira(
      () =>
        deps.jira.searchIssueIds(
          {
            jql,
            maxResults: SYNC.DISCOVERY_PAGE_SIZE,
            ...(cursor === undefined ? {} : { pageToken: cursor }),
          },
          { as: 'app', timeoutMs: SYNC.JIRA_TIMEOUT_MS },
        ),
      retry,
    );
    if (!r.success) return fail(r.error);
    for (const id of r.data.data.ids) if (/^\d{1,18}$/.test(id)) seen.add(id);
    cursor = r.data.data.nextPageToken;
    if (cursor === undefined) {
      complete = true;
      break;
    }
    // Already over the cap: the rest is older, no need to page (or hold) it.
    if (seen.size > cap) break;
  }
  const byRecency = [...seen];
  // Not complete ⇒ more results exist than we scanned (over the cap, or the page safety valve tripped).
  const capped = !complete || byRecency.length > cap;
  const kept = byRecency.length > cap ? byRecency.slice(0, cap) : byRecency;
  kept.sort((a, b) => Number(a) - Number(b));
  return ok({ ids: kept, capped });
}
