/**
 * Per-project settings with optimistic concurrency (ADR-0010).
 *
 * KVS transactions have no conditional write, so the version check is a real compare-and-swap built on
 * `setIfAbsent` claim keys (`cfg:v:{PK}:{n}`, TTL 60 s): exactly one writer can claim version n+1. A crash between
 * claim and write only blocks that one version for ≤ 60 s. All reads are zod-validated.
 */
import type { z } from 'zod';
import {
  CONSTANTS,
  DEFAULT_EXCLUDED_RESOLUTIONS,
  DEFAULT_ISSUE_TYPES,
  PROJECT_KEY_RE,
} from '../../shared/vocab';
import { appError, fail, failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { SettingsInputSchema } from '../../shared/schemas';
import type { SettingsInput } from '../../shared/schemas';
import type { ProjectSettings } from '../../core/types';
import type { AppDeps } from '../context';
import { canonicalJson } from '../util/canonicalJson';
import { tryClaim } from '../claims';
import { CFG_CLAIM_GENERATIONS, Keys, TTL } from '../keys';
import { CfgIndexSchema, ProjectSettingsRecordSchema } from '../records';
import type { CfgIndex } from '../records';
import { readValidated } from '../store';

type SettingsDeps = Pick<AppDeps, 'storage' | 'clock' | 'crypto' | 'logger'>;

export function defaultSettings(): ProjectSettings {
  return {
    version: 0,
    enabled: false,
    statusOverrides: {},
    windowHours: CONSTANTS.WINDOW_HOURS,
    lossThreshold: CONSTANTS.LOSS_THRESHOLD,
    lookbackDays: CONSTANTS.LOOKBACK_DAYS,
    issueTypes: [...DEFAULT_ISSUE_TYPES],
    agentAccountIds: [],
    extraLexicon: [],
    excludedResolutions: [...DEFAULT_EXCLUDED_RESOLUTIONS],
    sampleMode: false,
  };
}

/** Plain mutable copy for persistence (zod record shape) — also used to PIN settings inside a Run. */
export function toSettingsRecord(s: ProjectSettings): z.infer<typeof ProjectSettingsRecordSchema> {
  return {
    version: s.version,
    enabled: s.enabled,
    statusOverrides: { ...s.statusOverrides },
    windowHours: s.windowHours,
    lossThreshold: s.lossThreshold,
    lookbackDays: s.lookbackDays,
    issueTypes: [...s.issueTypes],
    agentAccountIds: [...s.agentAccountIds],
    extraLexicon: [...s.extraLexicon],
    excludedResolutions: [...s.excludedResolutions],
    sampleMode: s.sampleMode,
  };
}

export function toSettingsInput(s: ProjectSettings): SettingsInput {
  return {
    windowHours: s.windowHours,
    lossThreshold: s.lossThreshold,
    lookbackDays: s.lookbackDays,
    statusOverrides: { ...s.statusOverrides },
    issueTypes: [...s.issueTypes],
    agentAccountIds: [...s.agentAccountIds],
    extraLexicon: [...s.extraLexicon],
    sampleMode: s.sampleMode,
  };
}

/** Applies validated user input on top of the current settings (server-controlled fields are preserved). */
export function applySettingsInput(prev: ProjectSettings, input: SettingsInput): ProjectSettings {
  return {
    ...prev,
    version: prev.version + 1,
    windowHours: input.windowHours,
    lossThreshold: input.lossThreshold,
    lookbackDays: input.lookbackDays,
    statusOverrides: { ...input.statusOverrides },
    issueTypes: [...new Set(input.issueTypes)],
    agentAccountIds: [...new Set(input.agentAccountIds)],
    extraLexicon: [...new Set(input.extraLexicon.map((t) => t.toLowerCase()))],
    sampleMode: input.sampleMode,
  };
}

/**
 * Hash of the settings that change what the analysis MEANS (⇒ a snapshot computed under a different hash must be
 * recomputed with a full sync). Excludes `version`, `enabled` and `sampleMode`.
 */
export function settingsHash(s: ProjectSettings, deps: Pick<AppDeps, 'crypto'>): string {
  const relevant = {
    statusOverrides: s.statusOverrides,
    windowHours: s.windowHours,
    lossThreshold: s.lossThreshold,
    lookbackDays: s.lookbackDays,
    issueTypes: [...s.issueTypes].sort(),
    agentAccountIds: [...s.agentAccountIds].sort(),
    extraLexicon: [...s.extraLexicon].sort(),
    excludedResolutions: [...s.excludedResolutions].map((r) => r.toLowerCase()).sort(),
  };
  return deps.crypto.sha256Hex(canonicalJson(relevant)).slice(0, 32);
}

export async function loadSettings(
  deps: Pick<AppDeps, 'storage'>,
  projectKey: string,
): Promise<Result<ProjectSettings>> {
  const stored = await readValidated(
    deps.storage,
    Keys.cfg(projectKey),
    ProjectSettingsRecordSchema,
  );
  if (!stored.success) return stored;
  return ok(stored.data === undefined ? defaultSettings() : (stored.data as ProjectSettings));
}

export async function loadEnabledProjects(
  deps: Pick<AppDeps, 'storage'>,
): Promise<Result<string[]>> {
  const idx = await readValidated(deps.storage, Keys.cfgIndex, CfgIndexSchema);
  if (!idx.success) return idx;
  return ok(idx.data?.projects ?? []);
}

/** Idempotently adds/removes a project in the enabled-projects index (write-then-verify, ≤ 3 attempts). */
export async function setProjectIndexed(
  deps: Pick<AppDeps, 'storage'>,
  projectKey: string,
  present: boolean,
): Promise<Result<void>> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readValidated(deps.storage, Keys.cfgIndex, CfgIndexSchema);
    if (!current.success) return current;
    const projects = new Set(current.data?.projects ?? []);
    if (present === projects.has(projectKey)) return ok(undefined);
    if (present) {
      if (projects.size >= CONSTANTS.MAX_ENABLED_PROJECTS) {
        return failWith(
          'VALIDATION',
          `At most ${CONSTANTS.MAX_ENABLED_PROJECTS} projects can be enabled per site.`,
        );
      }
      projects.add(projectKey);
    } else {
      projects.delete(projectKey);
    }
    const next: CfgIndex = { projects: [...projects].sort() };
    const written = await deps.storage.set(Keys.cfgIndex, next);
    if (!written.success) return written;
    // verify (a concurrent writer may have overwritten us)
    const verify = await readValidated(deps.storage, Keys.cfgIndex, CfgIndexSchema);
    if (!verify.success) return verify;
    if ((verify.data?.projects.includes(projectKey) ?? false) === present) return ok(undefined);
  }
  return failWith('CONFLICT', 'Could not update the enabled-projects index; please retry.', {
    retryable: true,
  });
}

/** Mutating services re-validate their own inputs (callers validate too; neither may rely on the other). */
function invalidProjectKey(projectKey: string): Result<never> | undefined {
  return PROJECT_KEY_RE.test(projectKey)
    ? undefined
    : failWith('VALIDATION', 'Invalid project key.', { details: { field: 'projectKey' } });
}

export async function enableProject(
  deps: SettingsDeps,
  projectKey: string,
): Promise<Result<ProjectSettings>> {
  const badKey = invalidProjectKey(projectKey);
  if (badKey !== undefined) return badKey;
  const current = await loadSettings(deps, projectKey);
  if (!current.success) return current;
  const idx = await setProjectIndexed(deps, projectKey, true);
  if (!idx.success) return idx;
  if (current.data.enabled) return ok(current.data);
  return writeVersioned(deps, projectKey, current.data, {
    ...current.data,
    version: current.data.version + 1,
    enabled: true,
  });
}

export async function saveSettings(
  deps: SettingsDeps,
  projectKey: string,
  expectedVersion: number,
  input: SettingsInput,
): Promise<Result<ProjectSettings>> {
  const badKey = invalidProjectKey(projectKey);
  if (badKey !== undefined) return badKey;
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
    return failWith('VALIDATION', 'Invalid settings version.', {
      details: { field: 'expectedVersion' },
    });
  }
  const checked = SettingsInputSchema.safeParse(input);
  if (!checked.success) {
    deps.logger.warn('[settings.save] invalid settings input', {
      project: projectKey,
      issues: checked.error.issues.length,
    });
    return failWith('VALIDATION', 'The settings are invalid.');
  }
  const current = await loadSettings(deps, projectKey);
  if (!current.success) return current;
  if (current.data.version !== expectedVersion) return conflict(current.data.version);
  const next = applySettingsInput(current.data, checked.data);
  const written = await writeVersioned(deps, projectKey, current.data, next);
  if (!written.success) return written;
  if (written.data.enabled) {
    // self-heal the scheduler index (non-blocking)
    const idx = await setProjectIndexed(deps, projectKey, true);
    if (!idx.success) {
      deps.logger.warn('[settings.save] could not refresh enabled-projects index', {
        project: projectKey,
        code: idx.error.code,
      });
    }
  }
  return written;
}

async function writeVersioned(
  deps: SettingsDeps,
  projectKey: string,
  prev: ProjectSettings,
  next: ProjectSettings,
): Promise<Result<ProjectSettings>> {
  const claimed = await claimVersion(deps, projectKey, next.version);
  if (!claimed.success) return claimed;
  if (!claimed.data.won) return conflict(prev.version);
  if (claimed.data.gen > 0) {
    // We superseded a stale claim (a writer crashed between claim and write): make sure nobody wrote meanwhile.
    const again = await loadSettings(deps, projectKey);
    if (!again.success) return again;
    if (again.data.version !== prev.version) return conflict(again.data.version);
  }
  const written = await deps.storage.set(Keys.cfg(projectKey), next);
  if (!written.success) return written;
  deps.logger.info('[settings.write] settings saved', {
    project: projectKey,
    version: next.version,
    enabled: next.enabled,
  });
  return ok(next);
}

/**
 * Claims settings version `version` (exactly one writer wins). A claim past its LOGICAL expiry — or one that blocks
 * while invisible (lazily swept expired key) — is stale: the next generation key is claimed instead, so a crashed
 * writer can never block a version for the platform's sweep delay (~48 h), and no key is ever deleted racily.
 */
async function claimVersion(
  deps: SettingsDeps,
  projectKey: string,
  version: number,
): Promise<Result<{ won: boolean; gen: number }>> {
  const now = deps.clock.now();
  for (let gen = 0; gen < CFG_CLAIM_GENERATIONS; gen++) {
    const outcome = await tryClaim(
      deps.storage,
      Keys.cfgClaim(projectKey, version, gen),
      { at: now, expiresAt: now + TTL.cfgClaim * 1000 },
      TTL.cfgClaim,
      now,
    );
    if (!outcome.success) return outcome;
    if (outcome.data.won) return ok({ won: true, gen });
    if (!outcome.data.stale) return ok({ won: false, gen });
  }
  return ok({ won: false, gen: CFG_CLAIM_GENERATIONS });
}

function conflict(currentVersion: number): Result<never> {
  return fail(
    appError('CONFLICT', 'Settings were changed by someone else. Reload and try again.', {
      retryable: false,
      details: { currentVersion },
    }),
  );
}
