/**
 * Status → stage mapping (plan/04 §2, EC-03, EC-12).
 *
 * Precedence for a status:
 *   1. admin override by status ID        (`settings.statusOverrides[id]`)
 *   2. default name rules, first match    (`DEFAULT_STAGE_RULES`, order matters)
 *   3. category fallback                  (new → define, indeterminate → build, done → done) ⇒ flagged `unmapped`
 * An ID that is not in the catalogue and has no override resolves to `null` (nothing to map: no name, no category).
 */
import type { StatusCategory, StatusInfo, StageResolver, ProjectSettings } from '../types';
import { isRealStage } from '../../shared/vocab';
import type { RealStageId } from '../../shared/vocab';
import { DEFAULT_STAGE_RULES } from './defaultRules';

export interface StatusMapping {
  status: StatusInfo;
  stage: RealStageId;
  /** Neither an override nor a name rule matched: the stage came from the status category. */
  unmapped: boolean;
  /** An admin override decided the stage. */
  overridden: boolean;
}

/** trim + NFKC (full-width → ASCII, nbsp → space) + lower-case. */
export function normalizeStatusName(name: string): string {
  return typeof name === 'string' ? name.normalize('NFKC').trim().toLowerCase() : '';
}

const APOSTROPHES = /[\u2018\u2019\u201B\u02BC\u2032\u0060\u00B4]/g;

/** Normalisation used for rule matching: also folds typographic apostrophes and collapses whitespace runs. */
function foldForRules(name: string): string {
  return normalizeStatusName(name).replace(APOSTROPHES, "'").replace(/\s+/g, ' ');
}

export function mapStatusByName(name: string): RealStageId | null {
  const folded = foldForRules(name);
  if (folded === '') return null;
  for (const rule of DEFAULT_STAGE_RULES) {
    if (rule.pattern.test(folded)) return rule.stage;
  }
  return null;
}

const CATEGORY_STAGE: Readonly<Record<StatusCategory, RealStageId>> = {
  new: 'define',
  indeterminate: 'build',
  done: 'done',
};

function stageForCategory(category: StatusCategory): RealStageId {
  // Defensive default for junk categories at runtime: Jira's neutral "in progress" bucket.
  return Object.hasOwn(CATEGORY_STAGE, category) ? CATEGORY_STAGE[category] : 'build';
}

function overrideFor(
  overrides: Readonly<Record<string, RealStageId>> | undefined,
  id: string,
): RealStageId | undefined {
  if (overrides === undefined || !Object.hasOwn(overrides, id)) return undefined;
  const stage = overrides[id];
  return isRealStage(stage) ? stage : undefined;
}

export function buildStageMapper(
  statuses: readonly StatusInfo[],
  settings: Pick<ProjectSettings, 'statusOverrides'>,
): { resolve: StageResolver; mappings: StatusMapping[]; unmapped: StatusInfo[] } {
  const overrides = settings.statusOverrides;
  const mappings: StatusMapping[] = [];
  const byId = new Map<string, RealStageId>();

  for (const status of statuses) {
    if (byId.has(status.id)) continue; // duplicate catalogue entry: first wins
    const override = overrideFor(overrides, status.id);
    let stage: RealStageId;
    let unmapped = false;
    if (override !== undefined) {
      stage = override;
    } else {
      const byName = mapStatusByName(status.name);
      if (byName !== null) {
        stage = byName;
      } else {
        stage = stageForCategory(status.category);
        unmapped = true;
      }
    }
    byId.set(status.id, stage);
    mappings.push({ status, stage, unmapped, overridden: override !== undefined });
  }

  const resolve: StageResolver = (statusId) => {
    const known = byId.get(statusId);
    if (known !== undefined) return known;
    // Not in the catalogue (deleted/merged status still present in old changelogs): an explicit override still applies.
    return overrideFor(overrides, statusId) ?? null;
  };

  return { resolve, mappings, unmapped: mappings.filter((m) => m.unmapped).map((m) => m.status) };
}

/** Lower-cases/normalises resolution names so configured and observed values compare equal (EC-12). */
export function normalizeResolution(name: string): string {
  return foldForRules(name);
}

export function buildExcludedResolutionSet(names: readonly string[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const n of names) {
    const v = normalizeResolution(n);
    if (v !== '') out.add(v);
  }
  return out;
}

export function isExcludedResolution(
  resolution: string | null | undefined,
  excludedLower: ReadonlySet<string>,
): boolean {
  if (typeof resolution !== 'string') return false;
  const trimmed = resolution.trim();
  if (trimmed === '') return false;
  return (
    excludedLower.has(normalizeResolution(trimmed)) || excludedLower.has(trimmed.toLowerCase())
  );
}
