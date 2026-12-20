/**
 * zod schemas for every untrusted input boundary (UI resolver args, Rovo action inputs, settings).
 * Server-side validation is ALWAYS performed even when the UI validated too (house rule).
 * Strings are trimmed before length checks so empty/whitespace-only values cannot pass.
 */
import { z } from 'zod';
import {
  ACCOUNT_ID_RE,
  CONSTANTS,
  ISSUE_KEY_RE,
  PROJECT_KEY_RE,
  REAL_STAGE_IDS,
  STATUS_ID_RE,
  isEdgeId,
} from './vocab';

const [WIN_MIN, WIN_MAX] = CONSTANTS.WINDOW_HOURS_RANGE;
const [THR_MIN, THR_MAX] = CONSTANTS.LOSS_THRESHOLD_RANGE;
const [LB_MIN, LB_MAX] = CONSTANTS.LOOKBACK_DAYS_RANGE;

export const ProjectKeySchema = z.string().trim().regex(PROJECT_KEY_RE, 'Invalid project key');
export const IssueKeySchema = z.string().trim().regex(ISSUE_KEY_RE, 'Invalid issue key');
export const EdgeIdSchema = z
  .string()
  .trim()
  .refine((v) => isEdgeId(v), 'Unknown handoff edge');
export const ModeSchema = z.enum(['live', 'sample']);

/** Free-text lexicon terms: letters/digits/space/apostrophe/hyphen only → safe to embed in a regex after escaping. */
const LEXICON_TERM_RE = /^[\p{L}\p{N} '’-]{2,40}$/u;

export const SettingsInputSchema = z
  .object({
    windowHours: z.number().int().min(WIN_MIN).max(WIN_MAX),
    lossThreshold: z.number().int().min(THR_MIN).max(THR_MAX),
    lookbackDays: z.number().int().min(LB_MIN).max(LB_MAX),
    statusOverrides: z
      .record(z.string().regex(STATUS_ID_RE), z.enum(REAL_STAGE_IDS))
      .refine((o) => Object.keys(o).length <= 200, 'Too many status overrides (max 200)'),
    issueTypes: z.array(z.string().trim().min(1).max(60)).max(30),
    agentAccountIds: z.array(z.string().trim().regex(ACCOUNT_ID_RE)).max(20),
    extraLexicon: z.array(z.string().trim().regex(LEXICON_TERM_RE)).max(30),
    sampleMode: z.boolean(),
  })
  .strict();

export type SettingsInput = z.infer<typeof SettingsInputSchema>;

// ───────────── Resolver / Rovo argument schemas ─────────────

export const ProjectArgSchema = z.object({ projectKey: ProjectKeySchema }).strict();
export const OverviewArgSchema = z
  .object({
    projectKey: ProjectKeySchema,
    ifSeq: z.number().int().nonnegative().optional(),
    mode: ModeSchema,
  })
  .strict();
export const EdgeDetailArgSchema = z
  .object({ projectKey: ProjectKeySchema, edgeId: EdgeIdSchema, mode: ModeSchema })
  .strict();
export const TrendsArgSchema = z
  .object({
    projectKey: ProjectKeySchema,
    mode: ModeSchema,
    edgeId: EdgeIdSchema.optional(),
    weeks: z.number().int().min(4).max(CONSTANTS.MAX_TREND_WEEKS).optional(),
  })
  .strict();
export const ReplayArgSchema = z
  .object({
    projectKey: ProjectKeySchema,
    mode: ModeSchema,
    days: z.number().int().min(7).max(90).optional(),
  })
  .strict();
export const GuardBriefArgSchema = z.object({ issueKey: IssueKeySchema }).strict();
export const MarkGuardSeenArgSchema = z
  .object({ issueKey: IssueKeySchema, edgeId: EdgeIdSchema })
  .strict();
export const SaveSettingsArgSchema = z
  .object({
    projectKey: ProjectKeySchema,
    expectedVersion: z.number().int().nonnegative(),
    settings: SettingsInputSchema,
  })
  .strict();
export const PurgeArgSchema = z
  .object({ projectKey: ProjectKeySchema, confirm: z.literal('DELETE') })
  .strict();

// Rovo action inputs arrive as loosely-typed JSON authored by an LLM — treat as hostile.
export const RovoBriefInputSchema = z.object({ issueKey: IssueKeySchema });
export const RovoLeakyInputSchema = z.object({
  projectKey: ProjectKeySchema,
  limit: z.coerce.number().int().min(1).max(10).optional(),
});
export const RovoEdgeInputSchema = z.object({ projectKey: ProjectKeySchema, edgeId: EdgeIdSchema });
export const RovoTrendInputSchema = z.object({
  projectKey: ProjectKeySchema,
  edgeId: EdgeIdSchema.optional(),
  weeks: z.coerce.number().int().min(4).max(CONSTANTS.MAX_TREND_WEEKS).optional(),
});
