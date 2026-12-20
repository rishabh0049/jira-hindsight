/** Settings record → `SettingsDTO` (adds the status → stage mapping table for the project). */
import { buildStageMapper } from '../../core/stages';
import type { ProjectSettings, StatusInfo } from '../../core/types';
import type { SettingsDTO, StatusMappingDTO } from '../../shared/defs';
import { toSettingsInput } from '../settings/service';
import { toCategory } from '../sync/catalog';
import type { QueryDeps } from './common';

/**
 * Project statuses are read `asUser` (viewer already holds Browse). A Jira failure degrades to an empty table
 * (non-blocking: the numeric settings are still useful) and is logged.
 */
export async function buildSettingsDto(
  deps: QueryDeps,
  projectKey: string,
  settings: ProjectSettings,
  storageBytes?: number,
): Promise<SettingsDTO> {
  let statuses: StatusInfo[] = [];
  const r = await deps.jira.getProjectStatuses(projectKey, { as: 'user', timeoutMs: 10_000 });
  if (r.success) {
    statuses = r.data.data.map((s) => ({ id: s.id, name: s.name, category: toCategory(s) }));
  } else {
    deps.logger.warn('[queries.settings] project statuses unavailable', {
      project: projectKey,
      kind: r.error.kind,
    });
  }
  statuses.sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id));
  const mapped = buildStageMapper(statuses, { statusOverrides: settings.statusOverrides });
  const table: StatusMappingDTO[] = mapped.mappings.map((m) => ({
    id: m.status.id,
    name: m.status.name,
    category: m.status.category,
    stage: m.stage,
    unmapped: m.unmapped,
    overridden: m.overridden,
  }));
  return {
    ...toSettingsInput(settings),
    version: settings.version,
    enabled: settings.enabled,
    statuses: table,
    estimatedStorageBytes: storageBytes ?? null,
  };
}
