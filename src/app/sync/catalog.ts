/**
 * Per-run catalogue: the statuses and field ids the pure core needs. Built once by the orchestrator (2–3 Jira calls),
 * then read by every chunk handler — chunks never re-fetch `/status` or `/field`.
 */
import { buildFieldMap } from '../../core/changelog';
import type { RawStatus } from '../../core/raw';
import type { StatusCategory } from '../../core/types';
import { fail, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppDeps } from '../context';
import { Keys, TTL } from '../keys';
import type { JiraFailure } from '../ports/jira';
import { CatalogSchema } from '../records';
import type { Catalog } from '../records';
import { readValidated } from '../store';
import { SYNC } from './env';
import { callJira } from './retry';
import type { RetryContext } from './retry';

export function toCategory(s: RawStatus): StatusCategory {
  const key = s.statusCategory?.key;
  return key === 'new' || key === 'done' ? key : 'indeterminate';
}

export async function buildCatalog(
  deps: Pick<AppDeps, 'jira'>,
  retry: RetryContext,
  projectKey: string,
): Promise<Result<Catalog, JiraFailure>> {
  const o = { as: 'app', timeoutMs: SYNC.JIRA_TIMEOUT_MS } as const;
  const projectStatuses = await callJira(() => deps.jira.getProjectStatuses(projectKey, o), retry);
  if (!projectStatuses.success) return fail(projectStatuses.error);
  const allStatuses = await callJira(() => deps.jira.getStatuses(o), retry);
  if (!allStatuses.success) return fail(allStatuses.error);
  const fields = await callJira(() => deps.jira.getFields(o), retry);
  if (!fields.success) return fail(fields.error);

  const byId = new Map<string, { id: string; name: string; category: StatusCategory }>();
  for (const s of [...allStatuses.data.data, ...projectStatuses.data.data]) {
    byId.set(s.id, { id: s.id, name: s.name, category: toCategory(s) });
  }
  const statuses = [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id)).slice(0, 500);
  const projectStatusIds = [...new Set(projectStatuses.data.data.map((s) => s.id))].slice(0, 500);
  const fm = buildFieldMap(fields.data.data);
  return ok({
    statuses,
    projectStatusIds,
    fieldMap: {
      ...(fm.acFieldId === undefined ? {} : { acFieldId: fm.acFieldId }),
      estimateFieldIds: [...fm.estimateFieldIds].slice(0, 10),
      ...(fm.flaggedFieldId === undefined ? {} : { flaggedFieldId: fm.flaggedFieldId }),
      ...(fm.epicLinkFieldId === undefined ? {} : { epicLinkFieldId: fm.epicLinkFieldId }),
    },
  });
}

export async function saveCatalog(
  deps: Pick<AppDeps, 'storage'>,
  runId: string,
  catalog: Catalog,
): Promise<Result<void>> {
  return deps.storage.set(Keys.catalog(runId), catalog, { ttlSeconds: TTL.catalog });
}

export async function loadCatalog(
  deps: Pick<AppDeps, 'storage'>,
  runId: string,
): Promise<Result<Catalog | undefined>> {
  return readValidated(deps.storage, Keys.catalog(runId), CatalogSchema);
}
