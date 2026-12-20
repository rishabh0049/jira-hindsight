# 05 — Storage Design & Sync Pipeline (LLD)

Forge isolates storage per installation, so keys carry no tenant prefix. Only `kvs.get/set/delete/transact` are used for correctness. **No `kvs.query` on correctness paths.**

## 1. Key schema

| Key | Value (JSON) | Size target | TTL | Writer |
|-----|--------------|-------------|-----|--------|
| `schema` | `{ v: 1 }` | tiny | — | bootstrap |
| `cfg:index` | `{ projects: string[] }` enabled project keys (≤50) | <2 KB | — | settings svc |
| `cfg:p:{PK}` | `ProjectSettings` (+`version`) | <8 KB | — | settings svc (`transact` w/ version check) |
| `mf:{PK}` | **Manifest** `{ seq, computedAt, source:'live', settingsHash, coverage:{analyzed,eligible,pct}, degraded:string[], shardVer:{[0..31]:number}, keys:{agg,gd,rp}, runId, schemaV }` | <3 KB | — | finalizer via `transact` |
| `agg:{PK}:{seq}` | gz+b64 aggregate (edges, trends, checklists, hotspots, proof) | ≤120 KB | GC | finalizer |
| `gd:{PK}:{seq}` | gz+b64 **guard digest** (per-edge learned items, rates, examples, stage rules hash) | ≤12 KB | GC | finalizer |
| `rp:{PK}:{seq}` | gz+b64 **replay digest** (≤2,000 most recent non-bulk handoffs: time, edge, score) | ≤60 KB | GC | finalizer |
| `blk:{PK}:{shard}:{ver}` | gz+b64 instance block | ≤200 KB | GC | finalizer |
| `run:{PK}:{runId}` | Run record (below) | <8 KB | 30 d | orchestrator |
| `runs:{PK}` | ring of last 10 `{runId,status,at}` | <2 KB | — | orchestrator (transact with run) |
| `chunk:{runId}:{n}` | gz+b64 `ChunkResult` (instances + bulk tokens + errors) | ≤150 KB | **7 d** | chunk processor |
| `lease:{PK}` | `{ runId, expiresAt, token }` | tiny | 20 min | orchestrator |
| `exp:{issueId}` | `{ firstSeen:Ms, edge:string }` | <100 B | 120 d | guard `markSeen` |
| `salt` | 16-byte random hex (HMAC salt for transient actor tokens) | tiny | — | bootstrap |
| `inv:{PK}` | list of all current keys for the project (for purge/GC) | <20 KB | — | finalizer |

`seq` is a per-project monotonically increasing integer. Writes of `agg|gd|rp|blk` use **seq-/ver-qualified keys** (immutable once published).

## 2. Run record

```ts
interface Run { runId:string; project:string; type:'full'|'incremental'; status:'queued'|'discovering'|'processing'|'paused_rate_limit'|'finalizing'|'completed'|'completed_with_errors'|'failed';
  startedAt:Ms; updatedAt:Ms; settingsHash:string; lookbackDays:number; watermarkAt:Ms;
  issueTotal:number; chunkTotal:number; chunkDone:number; chunkDead:number; errors:{code,count,sample?:string}[]; /* ≤200 */
  pointsUsed:number; pointBudget:number; resumeAt?:Ms; degraded:string[]; finalSeq?:number; writtenKeys:string[]; }
```
`chunkDone` is **derived** by probing `chunk:{run}:{n}` existence (strong `get`) — never incremented by concurrent workers. The Run record is written only by orchestrator/finalizer/watchdog (single writer per transition).

## 3. Algorithms

### 3.1 Start (`startSync(project, type)`)
Guards in order: auth (user context or scheduler) → permission (project admin for manual start; scheduler exempt) → validation (project key regex `^[A-Z][A-Z0-9_]{1,9}$`, enabled) → business rules (no active lease; else `ALREADY_RUNNING{runId}`).
1. Read settings; compute `settingsHash = sha256(canonicalJSON(settings relevant fields))`.
2. Decide type: `full` if no manifest, settings hash changed, `lookbackDays` increased, or last full > 7 days; else `incremental`.
3. Acquire lease (S4 decides CAS vs write-verify). Write `run` (`queued`).
4. Discover: JQL
   - full: `project = "PK" AND issuetype in ("…") AND updated >= -{lookbackDays}d ORDER BY id ASC`
   - incremental: `… AND updated >= -{ageHours+1}h` where `ageHours = ceil((now - mf.computedAt)/1h)` (relative durations avoid timezone ambiguity; 1 h overlap tolerates search eventual consistency).
   Request `fields=id` only, page via `nextPageToken` with max page size; stop at `MAX_ISSUES_PER_PROJECT` (keep highest ids/most recently updated) and set `degraded:['capped']`.
5. Chunk ids into `CHUNK_SIZE`; push events `{runId, n, project, ids}` in batches of ≤50 events/request (≤200 KB), `concurrency:{key:'sync:'+PK, limit:3}`; respect 500 events/min (insert `delayInSeconds` stagger if more). Persist `chunkTotal`. If zero issues → finalize directly (publishes empty snapshot).
6. Return `{runId}`; UI polls `getSyncStatus` every 3 s (backoff to 10 s).

### 3.2 Chunk processor (`syncConsumer`, `timeoutSeconds: 300`, deadline = start+240 s)
```
idempotency: if get(chunk:run:n) exists → ack & maybe trigger finalize check; return
budget check: if run.pointsUsed+estimate > pointBudget → pause (set paused_rate_limit, resumeAt=next hour top) ; schedule resume; return
fetch (asApp), each call: AbortSignal 20s, retry policy §4:
  1. issues:  POST search/jql  {jql:'id in (…)', fields:[…], maxResults:50}
  2. changelog: POST changelog/bulkfetch {issueIdsOrKeys, fieldIds?:null} (paginate nextPageToken)
  3. comments: only for issues having ≥1 forward handoff whose window overlaps lookback AND (settings.clarify enabled);
       prefer fields=comment from (1); fallback per-issue GET comments with concurrency 5
normalize (pure) → detect → signals → instances (bk tokens)
write chunk:{run}:{n} (gz+b64, TTL 7d)  — blocking failure ⇒ return InvocationError(retry)
update run (pointsUsed via transact w/ previous value check; if conflict re-read once; non-blocking: log)
if deadline hit mid-chunk → split remaining ids into n' = chunkTotal++ ... (requeue remainder as new chunk events; chunkTotal updated by orchestrator via transact)
after write: if all chunk keys 0..chunkTotal-1 exist → push `finalize` event {runId} (idempotent)
```
Deterministic output: same ids ⇒ same bytes (sorted by issue id; canonical JSON) so duplicate deliveries are harmless.
**Poison:** on 3rd failed delivery (`retryContext.retryCount ≥ 3`) → write `chunk:{run}:{n}` = `{dead:true, error:code, ids}` (counts in `chunkDead`) and continue.

### 3.3 Finalizer (`finalize` event; idempotent)
1. Load run; verify `status ∈ {processing, finalizing}`; set `finalizing`.
2. Read all `chunk:{run}:{n}` (n<chunkTotal) by `get` (parallel ≤10); verify none missing (else re-push missing chunks & exit).
3. **Bulk marking:** sum bulk-token counts across chunks; mark instances where count ≥ `BULK_MOVE_N`; drop tokens.
4. **Merge into blocks:** for each shard touched (or all shards if full): `get` current block version from `mf.shardVer[shard]` (full → start empty); remove all existing instances of re-processed issue ids; insert new; carry sticky flags (`bulk`, `exposed`) from old instances matching `(issueId, at, from, to)`; drop instances older than lookback; assert capacity (≤200 KB encoded) else `STORAGE_LIMIT`.
5. Set `exposed`: for new instances' issue ids, batch `get exp:{id}` (≤100/ batch) — non-blocking.
6. Compute aggregate/trends/checklists/proof/guard digest/replay digest from *all* instances (decode all shards, full recompute; ≤25k issues ⇒ ~0.5 s).
7. Write new `blk:{PK}:{shard}:{seq}` for touched shards, `agg/gd/rp:{PK}:{seq}`.
8. **Atomic publish:** `kvs.transact()` { `set mf:{PK}` (seq+1, shardVer map, keys, coverage, degraded), `set run:{PK}:{id}` (completed|completed_with_errors, `finalSeq`), `set runs:{PK}`, `set inv:{PK}` , `delete lease:{PK}` }. Precondition: re-`get mf:{PK}` immediately before; if `mf.seq ≠ seqRead` → abort run as `failed(CONCURRENT_PUBLISH)`; retry once by re-queuing.
9. Post-publish GC (non-blocking): delete superseded `blk/agg/gd/rp` keys of seq−2 and older (keep previous snapshot for in-flight readers).
10. If any chunks were dead → status `completed_with_errors`, `coverage.pct = analyzedIssues/eligible`.

### 3.4 Scheduled daily sync (`scheduledSync`, interval `day`, `timeoutSeconds: 120`)
Read `cfg:index`; for each enabled project (stagger by `delayInSeconds = i*20`) push a `start` event (the *consumer* performs `startSync`, so scheduling invocation stays short). Skip if last success < 20 h ago or lease held. Idempotent under duplicate scheduler deliveries (lease/ALREADY_RUNNING).

### 3.5 Watchdog (`watchdog` function, scheduled trigger `hourly-watchdog`, interval `hour`)
Runs stuck > 30 min in `discovering|processing|finalizing` without `updatedAt` change → re-push missing chunks (≤2 attempts) else mark `failed(STUCK)` and release lease. `paused_rate_limit` runs resume when `resumeAt ≤ now` (re-push unprocessed chunk ids).

## 4. Retry / rate-limit policy (`app/sync/retry.ts`)

| Class | Detection | Action |
|-------|-----------|--------|
| `RATE_LIMIT_QUOTA` | 429 with `RateLimit-Reason: jira-quota-*` | stop all calls in run; `status=paused_rate_limit`; `resumeAt = max(Retry-After, next top-of-hour UTC)`; schedule resume (queue `delayInSeconds ≤900` chained until resumeAt) |
| `RATE_LIMIT_BURST` | 429 `jira-burst-based` | wait `max(Retry-After, backoff)`; backoff 2 s·2^k ×jitter∈[0.7,1.3], cap 30 s; ≤4 tries in-process, then `InvocationError(retryAfter)` (platform retry ≤4) |
| `TRANSIENT` | 5xx, network, abort timeout | same backoff, ≤4 tries |
| `PERMANENT_ITEM` | 400/403/404 for a single issue | record error `{code,count}`, skip item, continue |
| `PROJECT_INACCESSIBLE` | 403/404 on discover | fail run with actionable message ("add Hindsight app user to project role") |
| `STORAGE_LIMIT` / `TOO_MANY_REQUESTS` (KVS) | kvs error | backoff; limit ⇒ fail with message |
| `CORRUPT_BLOCK` | decode/checksum fail | mark full resync required; keep serving previous manifest |

Idempotent retry only. **Circuit breaker:** ≥5 consecutive failures ⇒ open 60 s ⇒ pause run. **Point accounting:** `PointMeter` adds `1+N` estimate per search/changelog page (S8-calibrated) and reads `X-RateLimit-NearLimit`; near-limit ⇒ slow down (concurrency 1).

## 5. Read paths

- `getManifest(PK)` → `get mf:{PK}`; if absent → `NOT_SYNCED` state (UI offers Sync/Sample).
- UI sends `ifSeq`; if equal → `{notModified:true}` (≈1 KB read).
- Reader consistency: read `mf` once, then read the keys it names; if a referenced key is missing (GC race) → re-read `mf` once → else `STALE_SNAPSHOT_RETRY` error (UI retries).
- Guard: `mf` + `gd` only (≈9 KB). Replay: `mf` + `rp`. Examples: `asUser` search by keys.

## 6. Cost model (assumptions; enforce with `UsageMeter` logging estimated bytes per invocation)

| Operation | Writes | Reads |
|-----------|--------|-------|
| Full sync, 5k issues, ~100 chunks | chunks ≈0.5 MB + blocks ≈0.5 MB + agg/gd/rp ≈0.1 MB + runs ≈0.05 MB → **≈1.2 MB** | chunks 0.5 MB + blocks ≈0.5 MB at finalize |
| Incremental daily, ~100 changed issues | 2 chunks + ≤32 touched blocks (≈0.5 MB) + digests ≈0.1 MB → **≈0.7 MB/day** | ≈1.1 MB/day |
| UI overview load | — | ≈60 KB (manifest+agg), cached by `ifSeq` |
| Guard view | ≈0.1 KB (`exp`) | ≈9 KB |
| **Monthly (1 project, demo scale)** | **≈20–25 MB** (free: 100 MB) | **≈60–80 MB worst case** (free: 100 MB) → keep UI caching and `ifSeq` short-circuit; Settings shows "Estimated storage use" |
Compute: 100 chunks × ~20 s × 0.5 GB ≈ 1,000 GB-s per full sync ≪ 200,000 GB-s free. If projected reads exceed 70% of free tier in a month (self-metered), Hindsight switches replay/trends to on-demand and shows a notice.

## 7. Failure matrix (each row has a fault-injection test in `tests/fault/`, ID `FT-*`)

| ID | Fault | Expected outcome |
|----|-------|------------------|
| FT-01 | Duplicate chunk delivery (×3) | Single `chunk` key; final snapshot byte-identical to clean run |
| FT-02 | Out-of-order chunk completion | Same final snapshot |
| FT-03 | Crash after chunk write, before run update | Next delivery sees chunk exists → no rework; finalize proceeds |
| FT-04 | Crash after block writes, before manifest transact | Reader still sees old snapshot; rerun overwrites orphan keys; no leak after GC |
| FT-05 | Two concurrent `startSync` | One run; second `ALREADY_RUNNING` |
| FT-06 | Two finalizers (duplicate finalize event) | One publishes; other sees `seq` changed, no-ops |
| FT-07 | 429 quota mid-run | Run `paused_rate_limit`; resumes after reset; final snapshot identical |
| FT-08 | 429 burst storm | Backoff with jitter; no retry storm (call counts bounded) |
| FT-09 | Jira 5xx/timeouts 30% | Completes with retries; if exhausted → dead chunk, `completed_with_errors`, coverage<100% |
| FT-10 | 403 on single issue | Skipped, counted in errors |
| FT-11 | Project inaccessible | Run `failed(PROJECT_INACCESSIBLE)`, lease released, previous snapshot still served |
| FT-12 | Chunk handler hits deadline | Remainder requeued; no timeout error; final snapshot identical |
| FT-13 | Corrupt block | `CORRUPT_BLOCK`, previous manifest still served, suggestion to full resync |
| FT-14 | KVS write throttled | Backoff, completes |
| FT-15 | Capacity exceeded | `STORAGE_LIMIT` failure with clear message; nothing published |
| FT-16 | Settings changed mid-run | Run completes with its `settingsHash`; UI flags "settings changed — resync" |
| FT-17 | Watchdog on stuck run | Missing chunks re-pushed (≤2) then failed, lease freed |
| FT-18 | GC race (reader mid-read) | Reader retries once; no wrong data |

## 8. Schema versioning & migrations
`schema.v` + `mf.schemaV`. Readers accept `schemaV ≤ current`; unknown newer ⇒ treat as `NOT_SYNCED` + log. Migration = trigger full resync (no in-place migrations in v1). Codec `v` field enables forward changes.

## 9. Purge & uninstall
`purgeData(PK)` (project admin): load `inv:{PK}`, delete in batches (≤25 per `transact`), then remove from `cfg:index`; leaves `salt`. Verified by test storage that no `*{PK}*` keys remain. Forge removes app storage on uninstall (confirm in S7 notes).
