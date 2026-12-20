/** Bootstrap, sync status/commands, settings commands and purge. Admin commands: auth → Browse+Admin → validation → rules. */
import type {
  BootstrapDTO,
  ManifestDTO,
  RunDTO,
  RunSummaryDTO,
  SettingsDTO,
} from '../../shared/defs';
import { ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { ProjectArgSchema, PurgeArgSchema, SaveSettingsArgSchema } from '../../shared/schemas';
import { purgeProject } from '../data/purge';
import { readManifest } from '../publish/manifest';
import {
  enableProject as enableProjectSetting,
  loadSettings,
  saveSettings as saveSettingsRecord,
} from '../settings/service';
import { startSync } from '../sync/orchestrator';
import { loadRunsRing } from '../sync/run';
import { authorize, guarded, parseArgs, projectKeyOf, STALE_MS } from './common';
import type { Caller, QueryDeps } from './common';
import { loadLatestRunDto, summaryDto } from './runs';
import { buildSettingsDto } from './settingsDto';

export async function getBootstrap(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<BootstrapDTO>> {
  const fn = 'getBootstrap';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOf(raw), 'browse');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, ProjectArgSchema, raw);
    if (!args.success) return args;
    const { projectKey, perms } = access.data;

    const settings = await loadSettings(deps, projectKey);
    if (!settings.success) return settings;
    const mf = await readManifest(deps, projectKey);
    let manifest: ManifestDTO | null = null;
    if (mf.success && mf.data !== undefined) {
      manifest = {
        seq: mf.data.seq,
        computedAt: mf.data.computedAt,
        source: 'live',
        coverage: { ...mf.data.coverage },
        degraded: [...mf.data.degraded],
        stale: deps.clock.now() - mf.data.computedAt > STALE_MS,
      };
    } else if (!mf.success && mf.error.code !== 'NOT_SYNCED') {
      return mf;
    }
    const run = await loadLatestRunDto(deps, projectKey);
    if (!run.success) return run;
    const settingsDto = await buildSettingsDto(
      deps,
      projectKey,
      settings.data,
      mf.success ? mf.data?.storageBytes : undefined,
    );
    return ok({
      projectKey,
      perms: { browse: perms.browse, admin: perms.admin },
      // Agent account IDs are admin-only configuration. Browse users still receive the rest of the settings
      // (sample-mode default, status mapping) but never the identifier list.
      settings: perms.admin ? settingsDto : { ...settingsDto, agentAccountIds: [] },
      manifest,
      run: run.data,
      // No Forge API reports whether Rovo is enabled on this site. `available` means this app ships a Rovo
      // agent + MCP tools; the UI copy tells the user to use Rovo "if it is enabled on this site" (EC-67).
      rovo: { available: true },
    });
  });
}

export async function getSyncStatus(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<RunDTO | null>> {
  const fn = 'getSyncStatus';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOf(raw), 'browse');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, ProjectArgSchema, raw);
    if (!args.success) return args;
    return loadLatestRunDto(deps, access.data.projectKey);
  });
}

export async function getRunHistory(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<RunSummaryDTO[]>> {
  const fn = 'getRunHistory';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOf(raw), 'browse');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, ProjectArgSchema, raw);
    if (!args.success) return args;
    const ring = await loadRunsRing(deps, access.data.projectKey);
    if (!ring.success) return ring;
    return ok(ring.data.map(summaryDto));
  });
}

export async function getSettingsDTO(
  deps: QueryDeps,
  projectKey: string,
): Promise<Result<SettingsDTO>> {
  const settings = await loadSettings(deps, projectKey);
  if (!settings.success) return settings;
  return ok(await buildSettingsDto(deps, projectKey, settings.data));
}

export async function saveSettings(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<SettingsDTO>> {
  const fn = 'saveSettings';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOf(raw), 'admin');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, SaveSettingsArgSchema, raw);
    if (!args.success) return args;
    const saved = await saveSettingsRecord(
      deps,
      access.data.projectKey,
      args.data.expectedVersion,
      args.data.settings,
    );
    if (!saved.success) {
      deps.logger.warn(`[queries.${fn}] not saved`, {
        project: access.data.projectKey,
        code: saved.error.code,
      });
      return saved;
    }
    deps.logger.info(`[queries.${fn}] settings saved`, {
      project: access.data.projectKey,
      version: saved.data.version,
    });
    return ok(await buildSettingsDto(deps, access.data.projectKey, saved.data));
  });
}

export async function enableProject(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<SettingsDTO>> {
  const fn = 'enableProject';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOf(raw), 'admin');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, ProjectArgSchema, raw);
    if (!args.success) return args;
    const enabled = await enableProjectSetting(deps, access.data.projectKey);
    if (!enabled.success) return enabled;
    deps.logger.info(`[queries.${fn}] project enabled`, { project: access.data.projectKey });
    return ok(await buildSettingsDto(deps, access.data.projectKey, enabled.data));
  });
}

export async function startSyncCommand(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<{ runId: string }>> {
  const fn = 'startSync';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOf(raw), 'admin');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, ProjectArgSchema, raw);
    if (!args.success) return args;
    return startSync(deps, { projectKey: access.data.projectKey, trigger: 'manual' });
  });
}

export async function purgeData(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<{ deleted: number }>> {
  const fn = 'purgeData';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOf(raw), 'admin');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, PurgeArgSchema, raw);
    if (!args.success) return args;
    deps.logger.info(`[queries.${fn}] purge requested`, { project: access.data.projectKey });
    return purgeProject(deps, access.data.projectKey);
  });
}
