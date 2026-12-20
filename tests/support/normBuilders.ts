/**
 * Fluent builders for `NormIssue` / `Instance` / `DetectContext` used by core tests.
 *
 *   const i = issue('10001').moveTo(T0 + H, S.build).comment(T0 + 2 * H, 'bob', { questions: 2 }).build();
 *   computeInstances(i, detectCtx());
 *
 * Conventions
 *  - Status ids are the single digits in `S` (define '1' … done '6'); `testStageOf` also knows a second status for
 *    some stages (`S2`) to exercise intra-stage moves, and returns `null` for `S.unknown`.
 *  - History ids (`hid`) auto-increment in call order unless given explicitly; `at` ties are broken by `hid`.
 *  - Builders never mutate previously built values; `build()` returns a fresh copy each time.
 */
import { HOUR_MS, STAGE_ORDER, DEFAULT_EXCLUDED_RESOLUTIONS } from '@/core/constants';
import type {
  ActorTok,
  CommentSig,
  DetectContext,
  FeatureId,
  FeatureTimeline,
  Instance,
  Ms,
  NormIssue,
  RealStageId,
  StageResolver,
} from '@/core/types';
import { asActorTok, asIssueId } from '@/core/types';

export const H = HOUR_MS;
export const MIN = 60_000;
/** A fixed, human-readable epoch for tests (2026-01-05T10:00:00Z). */
export const T0 = Date.UTC(2026, 0, 5, 10, 0, 0);

/** Primary status id per stage. */
export const S = {
  define: '1',
  build: '2',
  review: '3',
  verify: '4',
  release: '5',
  done: '6',
  /** An id the resolver cannot classify. */
  unknown: '999',
} as const;

/** Second status per stage (intra-stage moves, e.g. "In Progress" ↔ "Blocked-in-dev"). */
export const S2 = {
  define: '11',
  build: '22',
  review: '33',
  verify: '44',
  release: '55',
  done: '66',
} as const;

const STATUS_STAGE: Readonly<Record<string, RealStageId>> = {
  [S.define]: 'define',
  [S.build]: 'build',
  [S.review]: 'review',
  [S.verify]: 'verify',
  [S.release]: 'release',
  [S.done]: 'done',
  [S2.define]: 'define',
  [S2.build]: 'build',
  [S2.review]: 'review',
  [S2.verify]: 'verify',
  [S2.release]: 'release',
  [S2.done]: 'done',
};

export const testStageOf: StageResolver = (id) => STATUS_STAGE[id] ?? null;

/** Resolver from an explicit table (anything else ⇒ null). */
export function stageResolver(table: Readonly<Record<string, RealStageId>>): StageResolver {
  return (id) => table[id] ?? null;
}

/** Primary status id for a stage (inverse of `testStageOf` for the `S` ids). */
export const statusOf = (stage: RealStageId): string => S[stage];

export const tok = (name: string): ActorTok => asActorTok(`tok:${name}`);

// ───────────────────────── NormIssue builder ─────────────────────────

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface MoveOpts {
  /** Explicit source status id (default: the status the previous `moveTo` ended in, else `initial`). */
  from?: string;
  hid?: number;
  actor?: string;
  /** Resolution in effect after the transition. */
  resolution?: string | null;
}

export interface CommentOpts {
  type?: CommentSig['authorType'];
  questions?: number;
  agent?: boolean;
}

export class IssueBuilder {
  private readonly v: Mutable<NormIssue>;
  private hidCounter = 1;
  private lastStatus: string;

  constructor(id = '10001') {
    this.v = {
      id: asIssueId(id),
      key: `TST-${id}`,
      typeName: 'Story',
      createdAt: T0,
      moved: false,
      truncated: false,
      statusEvents: [],
      assigneeEvents: [],
      scopeEvents: [],
      flagEvents: [],
      comments: [],
      features: {},
      currentStatusId: S.define,
      initialStatusId: S.define,
    };
    this.lastStatus = S.define;
  }

  private nextHid(explicit?: number): number {
    return explicit ?? this.hidCounter++;
  }

  key(key: string): this {
    this.v.key = key;
    return this;
  }

  type(typeName: string): this {
    this.v.typeName = typeName;
    return this;
  }

  createdAt(at: Ms): this {
    this.v.createdAt = at;
    return this;
  }

  /** Status the issue was created in. */
  initial(statusId: string): this {
    this.v.initialStatusId = statusId;
    this.v.currentStatusId = statusId;
    this.lastStatus = statusId;
    return this;
  }

  /** Overrides the issue's current status (default: where the last move ended). */
  current(statusId: string): this {
    this.v.currentStatusId = statusId;
    return this;
  }

  moved(flag = true): this {
    this.v.moved = flag;
    return this;
  }

  truncated(flag = true): this {
    this.v.truncated = flag;
    return this;
  }

  /** Status transition `from → toId` at `at` (from defaults to the previous target). */
  moveTo(at: Ms, toId: string, opts: MoveOpts = {}): this {
    const fromId = opts.from ?? this.lastStatus;
    this.v.statusEvents.push({
      at,
      hid: this.nextHid(opts.hid),
      actor: tok(opts.actor ?? 'alice'),
      fromId,
      toId,
      ...(opts.resolution === undefined ? {} : { resolutionAfter: opts.resolution }),
    });
    this.lastStatus = toId;
    this.v.currentStatusId = toId;
    return this;
  }

  /** Assignee change. `to = null` ⇒ unassigned. `agent` marks the new assignee as an AI agent. */
  assign(
    at: Ms,
    to: string | null,
    opts: { agent?: boolean; hid?: number; actor?: string } = {},
  ): this {
    this.v.assigneeEvents.push({
      at,
      hid: this.nextHid(opts.hid),
      actor: tok(opts.actor ?? 'alice'),
      toId: to === null ? null : tok(to),
      toIsAgent: opts.agent ?? false,
    });
    return this;
  }

  assignAgent(at: Ms, agent = 'agent-1', opts: { hid?: number; actor?: string } = {}): this {
    return this.assign(at, agent, { ...opts, agent: true });
  }

  scope(
    at: Ms,
    kind: 'description' | 'ac' | 'summary',
    fromLen: number,
    toLen: number,
    hid?: number,
  ): this {
    this.v.scopeEvents.push({ at, hid: this.nextHid(hid), kind, fromLen, toLen });
    return this;
  }

  flag(at: Ms, set: boolean, hid?: number): this {
    this.v.flagEvents.push({ at, hid: this.nextHid(hid), set });
    return this;
  }

  comment(at: Ms, author: string, opts: CommentOpts = {}): this {
    this.v.comments.push({
      at,
      author: tok(author),
      authorType: opts.type ?? 'atlassian',
      questions: opts.questions ?? 0,
      isAgentAuthor: opts.agent ?? false,
    });
    return this;
  }

  feature(id: FeatureId, timeline: FeatureTimeline): this {
    this.v.features = { ...this.v.features, [id]: timeline };
    return this;
  }

  build(): NormIssue {
    return {
      ...this.v,
      statusEvents: [...this.v.statusEvents],
      assigneeEvents: [...this.v.assigneeEvents],
      scopeEvents: [...this.v.scopeEvents],
      flagEvents: [...this.v.flagEvents],
      comments: [...this.v.comments],
      features: { ...this.v.features },
    };
  }
}

export const issue = (id?: string): IssueBuilder => new IssueBuilder(id);

/**
 * An issue that walks the given stages at `startAt + k·stepMs` (first entry = creation stage, not a move).
 * `walk('1', ['define','build','review'])` creates in define, then moves to build and review.
 */
export function walkIssue(
  id: string,
  stages: readonly RealStageId[],
  startAt: Ms = T0,
  stepMs: Ms = H,
): NormIssue {
  const [first, ...rest] = stages;
  const b = issue(id).initial(S[first ?? 'define']);
  rest.forEach((st, k) => b.moveTo(startAt + (k + 1) * stepMs, S[st]));
  return b.build();
}

// ───────────────────────── Instance builder ─────────────────────────

export function instance(over: Partial<Instance> = {}): Instance {
  return {
    issueId: asIssueId('10001'),
    at: T0,
    from: 'define',
    to: 'build',
    closed: true,
    bulk: false,
    exposed: false,
    signals: [],
    questions: 0,
    reassignCount: 0,
    score: 0,
    present: 0,
    detect: 0,
    ...over,
  };
}

// ───────────────────────── DetectContext ─────────────────────────

/** Default context: 72 h window, `now` far in the future (everything closed), no feature detection. */
export function detectCtx(over: Partial<DetectContext> = {}): DetectContext {
  return {
    stageOf: testStageOf,
    excludedResolutions: new Set(DEFAULT_EXCLUDED_RESOLUTIONS.map((r) => r.toLowerCase())),
    windowMs: 72 * H,
    now: T0 + 365 * 24 * H,
    bulkToken: (actor, at) => `${actor}@${Math.floor(at / MIN)}`,
    lookbackStart: 0,
    masksAt: () => ({ present: 0, detect: 0 }),
    ...over,
  };
}

/** `order(stage)` convenience for assertions. */
export const orderOf = (stage: RealStageId): number => STAGE_ORDER[stage];
