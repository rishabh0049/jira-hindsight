/**
 * zod schemas for the Jira Cloud REST v3 payloads we consume. Shapes follow the official OpenAPI
 * (swagger-v3, fetched 2026-12-17) and `src/core/raw.ts`. Tolerance policy:
 *  - `z.looseObject` everywhere: unknown keys pass through (custom fields, `self`, `expand`, …);
 *  - everything core treats as optional is `exactOptional().nullable()` (Jira omits/nulls freely), so the parsed value
 *    is directly assignable to the `Raw*` types under `exactOptionalPropertyTypes`;
 *  - only identity/time fields are required (`id`, `key`, `created`, `items`).
 *
 * GOTCHA (see core/raw.ts): `ChangeDetails.toString` is a real JSON key. zod reads `input[key]`, which for an ABSENT
 * `toString` is `Object.prototype.toString` (a function) and fails validation, so change items are pre-normalised to
 * always carry an own `toString` (null when absent).
 */
import { z } from 'zod';

const optNullStr = z.string().nullable().exactOptional();

/**
 * Changelog `created` is documented as a date-time string, but live `POST /changelog/bulkfetch`
 * returns epoch seconds or milliseconds (JRACLOUD-97800). Core expects a string, so epoch values
 * are normalised to ISO-8601 UTC. Values below 1e12 are treated as seconds.
 */
const EPOCH_MS_THRESHOLD = 1_000_000_000_000;

function epochToIsoUtc(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const ms = value < EPOCH_MS_THRESHOLD ? value * 1000 : value;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export const jiraTimestampSchema = z.union([z.string(), z.number()]).transform((value, ctx) => {
  if (typeof value === 'string') return value;
  const iso = epochToIsoUtc(value);
  if (iso === null) {
    ctx.addIssue({ code: 'custom', message: 'created must be a timestamp string or epoch number' });
    return z.NEVER;
  }
  return iso;
});

/** Issue ids are numeric strings; tolerate a JSON number and normalise. Digits only (they are re-used in JQL). */
export const issueIdSchema = z
  .union([z.string(), z.number().int().nonnegative()])
  .transform((v) => String(v))
  .pipe(z.string().regex(/^\d{1,19}$/));

export const rawUserSchema = z.looseObject({
  accountId: optNullStr,
  accountType: optNullStr,
});

const changeItemShape = z.looseObject({
  field: optNullStr,
  fieldId: optNullStr,
  fieldtype: optNullStr,
  from: optNullStr,
  fromString: optNullStr,
  to: optNullStr,
  // `toString` handled via the preprocessor below (see GOTCHA).
});

function withOwnToString(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return Object.hasOwn(value, 'toString') ? value : { ...value, toString: null };
}

export const rawChangeItemSchema = z.preprocess(
  withOwnToString,
  changeItemShape.extend({ toString: optNullStr }),
);

export const rawHistorySchema = z.looseObject({
  id: z.string(),
  created: jiraTimestampSchema,
  author: rawUserSchema.nullable().exactOptional(),
  items: z.array(rawChangeItemSchema),
});

export const rawCommentSchema = z.looseObject({
  id: z.string().exactOptional(),
  created: z.string(),
  author: rawUserSchema.nullable().exactOptional(),
  body: z.unknown().exactOptional(),
});

const nameOnly = z.looseObject({ name: optNullStr });

export const rawIssueFieldsSchema = z.looseObject({
  issuetype: nameOnly.nullable().exactOptional(),
  status: z.looseObject({ id: optNullStr, name: optNullStr }).nullable().exactOptional(),
  project: z.looseObject({ key: optNullStr }).nullable().exactOptional(),
  created: optNullStr,
  resolution: nameOnly.nullable().exactOptional(),
  assignee: rawUserSchema.nullable().exactOptional(),
  summary: optNullStr,
  labels: z.array(z.string()).nullable().exactOptional(),
  components: z.array(z.unknown()).nullable().exactOptional(),
  fixVersions: z.array(z.unknown()).nullable().exactOptional(),
  issuelinks: z.array(z.unknown()).nullable().exactOptional(),
  attachment: z.array(z.unknown()).nullable().exactOptional(),
  comment: z
    .looseObject({
      comments: z.array(rawCommentSchema).nullable().exactOptional(),
      total: z.number().nullable().exactOptional(),
    })
    .nullable()
    .exactOptional(),
});

/** Issue bean. `fields` may be absent when only `id` was requested; normalised to `{}` by the client. */
export const rawIssueSchema = z.looseObject({
  id: issueIdSchema,
  key: z.string().min(1),
  fields: rawIssueFieldsSchema.exactOptional(),
});

/** Id-only search result: `key`/`fields` are not required. */
export const idOnlyIssueSchema = z.looseObject({ id: issueIdSchema });

/** Pagination envelope shared by `search/jql` (`isLast`, `nextPageToken`). */
const searchEnvelope = {
  nextPageToken: z.string().nullish(),
  isLast: z.boolean().nullish(),
};

export const searchIdsResponseSchema = z.looseObject({
  issues: z.array(idOnlyIssueSchema),
  ...searchEnvelope,
});

export const searchIssuesResponseSchema = z.looseObject({
  issues: z.array(rawIssueSchema),
  ...searchEnvelope,
});

/** Resolve-keys needs `key`, which Jira is expected to return with every issue bean (SPIKE S2). */
export const resolveKeysResponseSchema = z.looseObject({
  issues: z.array(z.looseObject({ id: issueIdSchema, key: z.string().min(1) })),
  ...searchEnvelope,
});

export const changelogBulkResponseSchema = z.looseObject({
  issueChangeLogs: z.array(
    z.looseObject({
      issueId: issueIdSchema,
      changeHistories: z.array(rawHistorySchema).nullish(),
    }),
  ),
  nextPageToken: z.string().nullish(),
});

/**
 * GET /issue/{id}/comment. The live REST example uses `comments[]`; the published OpenAPI component
 * `PageBeanComment` names the same array `values[]`. Accept either so a schema drift cannot drop clarify signals.
 */
export const commentsPageSchema = z
  .looseObject({
    comments: z.array(rawCommentSchema).nullish(),
    values: z.array(rawCommentSchema).nullish(),
    total: z.number().nullish(),
    startAt: z.number().nullish(),
    maxResults: z.number().nullish(),
  })
  .transform((page, ctx) => {
    const comments = page.comments ?? page.values;
    if (comments === undefined || comments === null) {
      ctx.addIssue({ code: 'custom', message: 'comments page must include comments or values' });
      return z.NEVER;
    }
    return {
      comments,
      total: page.total,
      startAt: page.startAt,
      maxResults: page.maxResults,
    };
  });

export const statusListSchema = z.array(
  z.looseObject({
    id: z.string(),
    name: z.string(),
    statusCategory: z.looseObject({ key: optNullStr }).nullable().exactOptional(),
  }),
);

export const fieldListSchema = z.array(
  z.looseObject({
    id: z.string(),
    name: z.string(),
    custom: z.boolean().exactOptional(),
    schema: z
      .looseObject({ type: z.string().exactOptional(), custom: z.string().exactOptional() })
      .nullable()
      .exactOptional(),
  }),
);

export const projectStatusesSchema = z.array(
  z.looseObject({
    statuses: z.array(
      z.looseObject({
        id: z.string(),
        name: z.string(),
        statusCategory: z.looseObject({ key: optNullStr }).nullable().exactOptional(),
      }),
    ),
  }),
);

export const myPermissionsSchema = z.looseObject({
  permissions: z.record(z.string(), z.looseObject({ havePermission: z.boolean().nullish() })),
});

export type ChangelogBulkResponse = z.infer<typeof changelogBulkResponseSchema>;
