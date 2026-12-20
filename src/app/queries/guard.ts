/**
 * Guard (issue panel) use-cases. Jira budget of `getGuardBrief` ≤ 3 calls: permissions (asUser), ONE asUser `getIssue`
 * for the current fields, and an optional `resolveKeys` for examples. Everything else comes from storage:
 * the guard digest (`gd:`), the per-run catalogue (`cat:`: statuses + field ids) and settings.
 */
import { featureMasksNow, normalizeIssue } from '../../core/changelog';
import { buildBrief } from '../../core/guard';
import type { RawIssue } from '../../core/raw';
import { buildStageMapper } from '../../core/stages';
import type { NormalizeContext, StatusInfo } from '../../core/types';
import { asActorTok } from '../../core/types';
import type { BriefCoreDTO, BriefDTO } from '../../shared/defs';
import { failWith, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { GuardBriefArgSchema, MarkGuardSeenArgSchema } from '../../shared/schemas';
import { CONSTANTS, PROJECT_KEY_RE, edgeId } from '../../shared/vocab';
import type { RealStageId } from '../../shared/vocab';
import { recordGuardExposure } from '../data/guardSeen';
import { loadSnapshot } from '../publish/manifest';
import { loadSettings } from '../settings/service';
import { toFieldMap } from '../sync/convert';
import { loadCatalog } from '../sync/catalog';
import { toCategory } from '../sync/catalog';
import { authorize, guarded, parseArgs, projectKeyOfIssue } from './common';
import type { Caller, QueryDeps } from './common';
import { keysFor, resolveKeyMap } from './snapshot';

const BASE_GUARD_FIELDS = [
  'issuetype',
  'status',
  'project',
  'created',
  'resolution',
  'assignee',
  'description',
  'components',
  'fixVersions',
  'labels',
  'issuelinks',
  'attachment',
  'parent',
] as const;

/** When Jira returns a project key, it must match the key prefix we authorised. Missing project is tolerated. */
function issueProjectMismatch(issue: RawIssue, projectKey: string): boolean {
  const key = issue.fields.project?.key;
  if (typeof key !== 'string' || key === '' || !PROJECT_KEY_RE.test(key)) return false;
  return key !== projectKey;
}

function currentStatus(
  raw: RawIssue,
): { id: string; name: string; category: StatusInfo['category'] } | null {
  const s = raw.fields.status;
  if (s === null || s === undefined || typeof s.id !== 'string' || s.id === '') return null;
  const cat = (s as { statusCategory?: { key?: string | null } | null }).statusCategory;
  return {
    id: s.id,
    name: typeof s.name === 'string' ? s.name : '',
    category: toCategory({ id: s.id, name: s.name ?? '', statusCategory: cat ?? null }),
  };
}

export async function getGuardBrief(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<BriefDTO>> {
  const fn = 'getGuardBrief';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOfIssue(raw), 'browse');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, GuardBriefArgSchema, raw);
    if (!args.success) return args;
    const { projectKey } = access.data;
    const { issueKey } = args.data;

    // ── storage side: settings, snapshot digest, catalogue (no Jira) ──
    const settingsR = await loadSettings(deps, projectKey);
    if (!settingsR.success) return settingsR;
    const settings = settingsR.data;
    const snap = await loadSnapshot(deps, projectKey, { guard: true });
    let digest = null;
    let snapshot: BriefDTO['snapshot'] = null;
    let partial = false;
    let catalogStatuses: StatusInfo[] = [];
    let fieldMap = toFieldMap({ estimateFieldIds: [] });
    if (snap.success && snap.data?.guard !== undefined) {
      digest = snap.data.guard;
      const m = snap.data.manifest;
      snapshot = { seq: m.seq, computedAt: m.computedAt, source: 'live' };
      const cat = await loadCatalog(deps, m.runId);
      if (cat.success && cat.data !== undefined) {
        catalogStatuses = cat.data.statuses;
        fieldMap = toFieldMap(cat.data.fieldMap);
      } else partial = true;
      catalogStatuses = [
        ...catalogStatuses,
        ...m.unmappedStatuses.map((s) => ({
          id: s.id,
          name: s.name,
          category: 'indeterminate' as const,
        })),
      ];
    } else {
      // Digest missing/unreadable ⇒ baseline brief (never an error — plan/04 §8).
      partial = true;
      if (!snap.success) {
        deps.logger.warn(`[queries.${fn}] guard digest unavailable`, { code: snap.error.code });
      }
    }

    // ── Jira call 2: the current issue (asUser) ──
    const fields = [
      ...BASE_GUARD_FIELDS,
      ...(fieldMap.acFieldId === undefined ? [] : [fieldMap.acFieldId]),
      ...fieldMap.estimateFieldIds,
    ];
    const issueR = await deps.jira.getIssue(issueKey, fields, { as: 'user', timeoutMs: 6_000 });
    let issue: RawIssue | null = null;
    if (issueR.success) {
      if (issueR.data.data === null) return failWith('NOT_FOUND', 'Work item not found.');
      issue = issueR.data.data;
      if (issueProjectMismatch(issue, projectKey)) {
        return failWith('FORBIDDEN', 'You do not have access to this work item.');
      }
    } else if (
      issueR.error.kind === 'PERMANENT_ITEM' ||
      issueR.error.kind === 'PROJECT_INACCESSIBLE'
    ) {
      return failWith('FORBIDDEN', 'You do not have access to this work item.');
    } else {
      partial = true;
      deps.logger.warn(`[queries.${fn}] issue read failed; partial brief`, {
        kind: issueR.error.kind,
      });
    }

    // ── map current state → stage + feature masks ──
    let stage: RealStageId | null = null;
    let present = 0;
    let detect = 0;
    if (issue !== null) {
      const cur = currentStatus(issue);
      const statuses = cur === null ? catalogStatuses : [...catalogStatuses, cur];
      const mapper = buildStageMapper(statuses, { statusOverrides: settings.statusOverrides });
      stage = cur === null ? null : mapper.resolve(cur.id);
      const ctx: NormalizeContext = {
        fields: fieldMap,
        agentAccountIds: new Set(settings.agentAccountIds),
        tokenize: () => asActorTok('guard'),
        extraLexicon: [],
        projectKey,
      };
      const masks = featureMasksNow(normalizeIssue(issue, [], undefined, ctx));
      present = masks.present;
      detect = masks.detect;
    }

    // ── briefs ──
    const agentOn =
      settings.agentAccountIds.length > 0 ||
      (stage !== null && (digest?.edges[edgeId(stage, 'agent')]?.n ?? 0) >= CONSTANTS.MIN_SUPPORT);
    const base = { currentStage: stage, present, detect, digest, agentEdgeEnabled: agentOn };
    const next = buildBrief(base);
    const agent = agentOn && stage !== null ? buildBrief({ ...base, target: 'agent' }) : undefined;

    // ── Jira call 3 (optional): example keys, permission-filtered ──
    const ids = [...next.exampleIssueIds, ...(agent?.exampleIssueIds ?? [])];
    const keyMap = issue === null ? new Map<string, string>() : await resolveKeyMap(deps, fn, ids);
    const finish = (b: { brief: BriefCoreDTO; exampleIssueIds: string[] }): BriefCoreDTO => ({
      ...b.brief,
      partial: b.brief.partial || partial,
      exampleKeys: keysFor(keyMap, b.exampleIssueIds, CONSTANTS.MAX_EXAMPLES_SHOWN),
    });
    const dto: BriefDTO = {
      ...finish(next),
      issueKey,
      ...(agent === undefined ? {} : { agentEdge: finish(agent) }),
      snapshot,
    };
    return ok(dto);
  });
}

export async function markGuardSeen(
  deps: QueryDeps,
  caller: Caller,
  raw: unknown,
): Promise<Result<{ ok: true }>> {
  const fn = 'markGuardSeen';
  return guarded(deps, fn, async () => {
    const access = await authorize(deps, fn, caller, projectKeyOfIssue(raw), 'browse');
    if (!access.success) return access;
    const args = parseArgs(deps, fn, MarkGuardSeenArgSchema, raw);
    if (!args.success) return args;
    // The exposure key is the NUMERIC issue id; read it asUser (also proves the viewer can see the issue).
    const issue = await deps.jira.getIssue(args.data.issueKey, ['project'], {
      as: 'user',
      timeoutMs: 6_000,
    });
    if (!issue.success || issue.data.data === null) {
      deps.logger.warn(`[queries.${fn}] could not resolve issue id; exposure not recorded`, {
        project: access.data.projectKey,
      });
      return ok({ ok: true as const });
    }
    if (issueProjectMismatch(issue.data.data, access.data.projectKey)) {
      deps.logger.warn(`[queries.${fn}] issue project mismatch; exposure not recorded`, {
        project: access.data.projectKey,
      });
      return ok({ ok: true as const });
    }
    await recordGuardExposure(deps, {
      projectKey: access.data.projectKey,
      issueId: issue.data.data.id,
      edgeId: args.data.edgeId,
    });
    return ok({ ok: true as const });
  });
}
