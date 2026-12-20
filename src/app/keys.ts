/**
 * Storage key schema (plan/05 §1). Forge isolates storage per installation, so keys carry no tenant prefix.
 * All published artefacts (`agg|gd|rp|blk`) use seq-/ver-qualified keys and are IMMUTABLE once published.
 * Keys must stay ≤ 500 chars (project keys are validated ≤ 10 chars).
 */
export const Keys = {
  /** Reserved (plan/05 §1): never written — `mf.schemaV` carries the version. Kept for the key-grammar contract test. */
  schema: 'schema',
  salt: 'salt',
  cfgIndex: 'cfg:index',
  cfg: (pk: string): string => `cfg:p:${pk}`,
  /** Settings version claim (TTL'd `setIfAbsent` ⇒ compare-and-swap for optimistic concurrency). */
  cfgClaim: (pk: string, version: number, gen = 0): string =>
    gen === 0 ? `cfg:v:${pk}:${version}` : `cfg:v:${pk}:${version}:g${gen}`,
  manifest: (pk: string): string => `mf:${pk}`,
  /** Publish claim for snapshot seq (TTL'd `setIfAbsent`; value = runId). Defeats double-finalize. */
  publishClaim: (pk: string, seq: number): string => `pub:${pk}:${seq}`,
  agg: (pk: string, seq: number): string => `agg:${pk}:${seq}`,
  guardDigest: (pk: string, seq: number): string => `gd:${pk}:${seq}`,
  replayDigest: (pk: string, seq: number): string => `rp:${pk}:${seq}`,
  block: (pk: string, shard: number, ver: number): string => `blk:${pk}:${shard}:${ver}`,
  run: (pk: string, runId: string): string => `run:${pk}:${runId}`,
  runs: (pk: string): string => `runs:${pk}`,
  /** Immutable chunk result (gz+b64 blob). `part` > 0 are deadline continuations. */
  chunk: (runId: string, n: number, part: number): string => `chunk:${runId}:${n}:${part}`,
  /** Tiny completion marker written atomically with the chunk record (cheap existence probes). */
  chunkDone: (runId: string, n: number, part: number): string => `cd:${runId}:${n}:${part}`,
  /** Delta-encoded issue-id plan of a run (needed to re-push chunks after a pause/crash). */
  plan: (runId: string): string => `plan:${runId}`,
  /** Per-run catalogue (project statuses + field map), so chunk handlers never re-fetch /status and /field. */
  catalog: (runId: string): string => `cat:${runId}`,
  /** Best-effort progress counters (single writer class: chunk handlers; never read-modify-write the run record). */
  progress: (runId: string): string => `prog:${runId}`,
  /** Feed cursor: index of the next chunk not yet pushed when a run is fanned out in waves (≤ 500 pushes/min). */
  feed: (runId: string): string => `feed:${runId}`,
  /**
   * Hop claim of the self-requeueing finalize poll chain: exactly one delivery of hop N schedules hop N+1, so
   * at-least-once duplicates cannot multiply the chain (each hop costs a full marker scan).
   */
  finalizeHop: (runId: string, chain: string, attempt: number): string =>
    `fh:${runId}:${chain}:${attempt}`,
  lease: (pk: string): string => `lease:${pk}`,
  /** Guard exposure per issue (issue id + timestamp, no user). */
  exposure: (issueId: string): string => `exp:${issueId}`,
  /** First time the Guard was ever shown in a project (proof baseline). */
  guardInstall: (pk: string): string => `gi:${pk}`,
  inventory: (pk: string): string => `inv:${pk}`,
} as const;

/** Generations of one settings-version claim (a stale claim is superseded by the next generation, never deleted). */
export const CFG_CLAIM_GENERATIONS = 3;

export const TTL = {
  run: 30 * 24 * 3600,
  chunk: 7 * 24 * 3600,
  plan: 7 * 24 * 3600,
  progress: 7 * 24 * 3600,
  catalog: 35 * 24 * 3600,
  feed: 7 * 24 * 3600,
  lease: 20 * 60,
  finalizeHop: 15 * 60,
  exposure: 120 * 24 * 3600,
  cfgClaim: 60,
  publishClaim: 3600,
} as const;
