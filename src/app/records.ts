/**
 * Persisted record schemas (zod). EVERY read of a stored record is parsed through these (STRIDE: tampering /
 * schema drift) — a record that fails validation is treated as CORRUPT, never trusted.
 */
import { z } from 'zod';
import { CONSTANTS, PROJECT_KEY_RE } from '../shared/vocab';

const nonNegInt = z.number().int().nonnegative();
const epochMs = z.number().int().nonnegative();

export const SCHEMA_VERSION = 1 as const;

export const UnmappedStatusSchema = z.object({ id: z.string(), name: z.string() }).strict();

export const SnapshotManifestSchema = z
  .object({
    schemaV: z.literal(SCHEMA_VERSION),
    /** Per-project monotonically increasing snapshot sequence. */
    seq: nonNegInt,
    computedAt: epochMs,
    /**
     * Discovery watermark (`run.watermarkAt`) of the run that produced this snapshot. The next incremental window is
     * anchored here, NOT on `computedAt`: a run that publishes hours after it discovered (rate-limit pause, huge
     * project) would otherwise leave a gap of never-reprocessed changes. Absent on snapshots published before this
     * field existed (readers fall back to `computedAt`).
     */
    watermarkAt: epochMs.optional(),
    /**
     * Stored size (bytes, as KVS counts a value: JSON text) of every key this snapshot references — blocks plus the
     * three digests. Transient per-run keys (chunks, plan, …) expire within days and are not counted. Absent on older
     * snapshots; source of the Settings "estimated storage" figure.
     */
    storageBytes: nonNegInt.optional(),
    /** When the last FULL sync completed (drives the weekly full-resync rule). */
    lastFullAt: epochMs,
    source: z.literal('live'),
    /** Hash of the analysis-relevant settings the snapshot was computed with. */
    settingsHash: z.string().min(8),
    windowHours: nonNegInt,
    lossThreshold: nonNegInt,
    lookbackDays: nonNegInt,
    coverage: z
      .object({ analyzed: nonNegInt, eligible: nonNegInt, pct: z.number().min(0).max(100) })
      .strict(),
    degraded: z.array(z.string()).max(20),
    /** shard index (as string key) → block version currently published. */
    shardVer: z.record(z.string(), nonNegInt),
    keys: z.object({ agg: z.string(), gd: z.string(), rp: z.string() }).strict(),
    runId: z.string(),
    unmappedStatuses: z.array(UnmappedStatusSchema).max(100),
    /** Instances were dropped because blocks would overflow (capacity guard) — never silently. */
    capped: z.boolean().default(false),
  })
  .strict();
export type SnapshotManifest = z.infer<typeof SnapshotManifestSchema>;

export const RUN_STATUSES = [
  'queued',
  'discovering',
  'processing',
  'paused_rate_limit',
  'finalizing',
  'completed',
  'completed_with_errors',
  'failed',
] as const;
export type RunStatusValue = (typeof RUN_STATUSES)[number];
export const TERMINAL_RUN_STATUSES: ReadonlySet<RunStatusValue> = new Set([
  'completed',
  'completed_with_errors',
  'failed',
]);
export const ACTIVE_RUN_STATUSES: ReadonlySet<RunStatusValue> = new Set([
  'queued',
  'discovering',
  'processing',
  'paused_rate_limit',
  'finalizing',
]);

export const RunErrorSchema = z
  .object({ code: z.string().max(64), count: nonNegInt, sample: z.string().max(120).optional() })
  .strict();

export const RunSchema = z
  .object({
    runId: z.string(),
    project: z.string().regex(PROJECT_KEY_RE),
    type: z.enum(['full', 'incremental']),
    status: z.enum(RUN_STATUSES),
    startedAt: epochMs,
    updatedAt: epochMs,
    settingsHash: z.string(),
    /** Settings are PINNED for the whole run (FT-16): a settings change mid-run does not affect it. */
    settings: z.lazy(() => ProjectSettingsRecordSchema),
    lookbackDays: nonNegInt,
    /** `now` at discovery time — the clock all window/closed computations in this run use. */
    watermarkAt: epochMs,
    issueTotal: nonNegInt,
    chunkTotal: nonNegInt,
    chunkDone: nonNegInt,
    chunkDead: nonNegInt,
    errors: z.array(RunErrorSchema).max(CONSTANTS.MAX_RUN_ERRORS),
    pointsUsed: nonNegInt,
    pointBudget: nonNegInt,
    resumeAt: epochMs.optional(),
    degraded: z.array(z.string()).max(20),
    finalSeq: nonNegInt.optional(),
    /** Ids of every chunk n that exists (for re-push / GC); chunks are 0..chunkTotal-1. */
    attempts: z
      .object({ watchdog: nonNegInt, finalize: nonNegInt })
      .strict()
      .default({ watchdog: 0, finalize: 0 }),
    failureCode: z.string().max(64).optional(),
    /**
     * Chunk numbers (never ticket data) that ended without a usable result: dead/corrupt/never-completed chunks.
     * Capped to `MAX_DEAD_CHUNKS_LISTED`; `chunkDead` always carries the exact count.
     */
    deadChunks: z.array(nonNegInt).max(100).optional(),
  })
  .strict();
export type Run = z.infer<typeof RunSchema>;
export const MAX_DEAD_CHUNKS_LISTED = 100;

export const RunsRingSchema = z
  .array(
    z
      .object({
        runId: z.string(),
        status: z.enum(RUN_STATUSES),
        type: z.enum(['full', 'incremental']),
        at: epochMs,
        durationMs: nonNegInt.nullable(),
        coveragePct: z.number().min(0).max(100).nullable(),
        pointsUsed: nonNegInt,
        errorCount: nonNegInt,
        failureCode: z.string().max(64).optional(),
      })
      .strict(),
  )
  .max(10);
export type RunsRing = z.infer<typeof RunsRingSchema>;

export const LeaseSchema = z
  .object({ runId: z.string(), expiresAt: epochMs, token: z.string().min(8) })
  .strict();
export type Lease = z.infer<typeof LeaseSchema>;

export const ExposureSchema = z.object({ firstSeen: epochMs, edge: z.string() }).strict();
export type Exposure = z.infer<typeof ExposureSchema>;

export const CfgIndexSchema = z
  .object({
    projects: z.array(z.string().regex(PROJECT_KEY_RE)).max(CONSTANTS.MAX_ENABLED_PROJECTS),
  })
  .strict();
export type CfgIndex = z.infer<typeof CfgIndexSchema>;

export const InventorySchema = z.object({ keys: z.array(z.string()).max(2000) }).strict();
export type Inventory = z.infer<typeof InventorySchema>;

export const ProjectSettingsRecordSchema = z
  .object({
    version: nonNegInt,
    enabled: z.boolean(),
    statusOverrides: z.record(
      z.string(),
      z.enum(['define', 'build', 'review', 'verify', 'release', 'done']),
    ),
    windowHours: nonNegInt,
    lossThreshold: nonNegInt,
    lookbackDays: nonNegInt,
    issueTypes: z.array(z.string()).max(30),
    agentAccountIds: z.array(z.string()).max(20),
    extraLexicon: z.array(z.string()).max(30),
    excludedResolutions: z.array(z.string()).max(30),
    sampleMode: z.boolean(),
  })
  .strict();

// ───────────────────────── Sync pipeline records ─────────────────────────

const STAGE_ENUM = z.enum(['define', 'build', 'review', 'verify', 'release', 'done']);
const TARGET_ENUM = z.enum(['define', 'build', 'review', 'verify', 'release', 'done', 'agent']);
const SIGNAL_ENUM = z.enum(['bounce', 'reopen', 'clarify', 'scope', 'reassign', 'blocked']);

/** Validates decoded instances (chunk records are read back by the finalizer; never trust blindly). */
export const InstanceSchema = z
  .object({
    issueId: z.string().regex(/^\d{1,18}$/),
    at: epochMs,
    from: STAGE_ENUM,
    to: TARGET_ENUM,
    closed: z.boolean(),
    bulk: z.boolean(),
    exposed: z.boolean(),
    signals: z.array(SIGNAL_ENUM).max(6),
    questions: nonNegInt.max(CONSTANTS.MAX_QUESTIONS),
    reassignCount: nonNegInt,
    score: nonNegInt.max(100),
    present: nonNegInt.max(0xffff),
    detect: nonNegInt.max(0xffff),
    bk: z.string().max(64).optional(),
  })
  .strict();

export const ChunkRecordSchema = z
  .object({
    v: z.literal(1),
    runId: z.string(),
    n: nonNegInt,
    part: nonNegInt,
    /** Issues fully analysed in this part (incl. those with zero handoffs and those absent/unavailable). */
    processedIds: z.array(z.string()),
    /** Issues that were not visible/available to the app (counted as errors; their old instances are dropped). */
    unavailableIds: z.array(z.string()),
    /** Deadline hit: these ids continue in part+1. */
    remaining: z.array(z.string()),
    instances: z.array(InstanceSchema),
    /** [bulkToken, count] pairs (tokens are pseudonymous and chunk-only). */
    bulkTokens: z.array(z.tuple([z.string(), nonNegInt])),
    errors: z.array(RunErrorSchema).max(CONSTANTS.MAX_RUN_ERRORS),
    degraded: z.array(z.string()).max(20),
    pointsEst: nonNegInt,
    /** Poison chunk: gave up after repeated failures. Its issues keep their previous instances. */
    dead: z
      .object({ code: z.string(), ids: z.array(z.string()) })
      .strict()
      .optional(),
  })
  .strict();
export type ChunkRecord = z.infer<typeof ChunkRecordSchema>;

/** `c` = continues (a later part exists / is pending). */
export const ChunkMarkerSchema = z.object({ c: z.boolean() }).strict();
export type ChunkMarker = z.infer<typeof ChunkMarkerSchema>;

/** Delta-encoded ascending numeric issue ids; chunk n = ids[n*chunkSize ..< (n+1)*chunkSize]. */
export const PlanSchema = z
  .object({ chunkSize: z.number().int().positive(), deltas: z.array(nonNegInt) })
  .strict();
export type Plan = z.infer<typeof PlanSchema>;

export const FeedSchema = z.object({ next: nonNegInt }).strict();
export type Feed = z.infer<typeof FeedSchema>;

export const ProgressSchema = z
  .object({ chunksDone: nonNegInt, pointsUsed: nonNegInt, at: epochMs })
  .strict();
export type Progress = z.infer<typeof ProgressSchema>;

/** Minimal envelope check for decoded blobs whose structure we produced ourselves (crc32 guards integrity). */
export const BlobEnvelopeSchema = z.object({ v: z.literal(1), computedAt: epochMs }).loose();

export const CatalogSchema = z
  .object({
    statuses: z
      .array(
        z
          .object({
            id: z.string(),
            name: z.string(),
            category: z.enum(['new', 'indeterminate', 'done']),
          })
          .strict(),
      )
      .max(500),
    /** Ids of the statuses that belong to the analysed project (for the "unmapped statuses" report). */
    projectStatusIds: z.array(z.string()).max(500),
    fieldMap: z
      .object({
        acFieldId: z.string().optional(),
        estimateFieldIds: z.array(z.string()).max(10),
        flaggedFieldId: z.string().optional(),
        epicLinkFieldId: z.string().optional(),
      })
      .strict(),
  })
  .strict();
export type Catalog = z.infer<typeof CatalogSchema>;
