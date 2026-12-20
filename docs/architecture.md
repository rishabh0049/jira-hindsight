# Architecture

Describes Hindsight **as built**. Where the build departs from the original spec (`plan/`), the deviation is listed in [Deviations from the plan](#deviations-from-the-plan). Decisions are recorded in [`docs/adr/`](adr/).

- [1. System context](#1-system-context)
- [2. Containers](#2-containers)
- [3. Layering](#3-layering-hexagonal)
- [4. Sync pipeline](#4-sync-pipeline)
- [5. Run state machine](#5-run-state-machine)
- [6. Read paths](#6-read-paths)
- [7. Storage key schema](#7-storage-key-schema)
- [8. Consistency, delivery and concurrency](#8-consistency-delivery-and-concurrency)
- [9. Fault-tolerance toolbox](#9-fault-tolerance-toolbox)
- [10. Cost model](#10-cost-model-qualitative)
- [11. Repository layout](#11-repository-layout)
- [12. Deviations from the plan](#deviations-from-the-plan)

## 1. System context

Hindsight is a read-only Forge app. It reads Jira work-item history, stores numeric aggregates in Forge KVS and answers three kinds of callers. Nothing leaves the Atlassian platform (no `permissions.external`, no LLM).

```mermaid
flowchart LR
    user["Jira user / project admin"]
    agent["Rovo agent (in Atlassian)"]
    mcp["External MCP client, e.g. Claude Code"]
    subgraph atlassian["Atlassian cloud"]
        app["Hindsight (Forge app)"]
        jira["Jira Cloud REST API"]
        kvs[("Forge KVS (per install)")]
        queue["Forge Events queue"]
        sched["Forge scheduler"]
    end
    user -->|"project page and issue panel (Custom UI)"| app
    agent -->|"4 Rovo actions"| app
    mcp -->|"remote MCP, same 4 tools"| app
    app -->|"asApp sync reads, asUser interactive reads"| jira
    app <--> kvs
    app <--> queue
    sched -->|"daily sync, hourly watchdog"| app
```

| Actor                              | Entry                                                                   | Identity used for Jira          |
| ---------------------------------- | ----------------------------------------------------------------------- | ------------------------------- |
| User on project page / issue panel | `ui-resolver` (13 typed functions, `Defs`)                              | `asUser` (Jira enforces Browse) |
| Rovo agent / MCP client            | `rovo-router` (4 actions, one function)                                 | `asUser` of the invoking user   |
| Scheduler                          | `scheduled-sync`, `watchdog`                                            | `asApp` (sync only)             |
| Queue                              | `sync-consumer`                                                         | `asApp`                         |
| Dev only                           | `e2e-webtrigger` via `manifest.e2e.yml` (404 unless `E2E_TOKEN` is set) | none                            |

## 2. Containers

```mermaid
flowchart TB
    subgraph ui["Custom UI (static/ui, React + Vite, SVG charts)"]
        projectPage["Project page: Overview, Handoffs, Replay, Trends, Settings"]
        guardPanel["Issue panel: Guard"]
    end
    subgraph fn["Forge functions (one esbuild bundle: src/forge-entry.js)"]
        uiResolver["ui-resolver"]
        rovoRouter["rovo-router"]
        consumer["sync-consumer (timeout 300 s)"]
        scheduled["scheduled-sync (daily, 120 s)"]
        watchdog["watchdog (hourly, 120 s)"]
        e2e["e2e-webtrigger (dev only)"]
    end
    subgraph core["Pure domain (src/core)"]
        domain["stages, changelog, handoff, aggregate, guard, codec, stats, text, sample"]
    end
    kvs[("KVS: get, set, setIfAbsent, delete, transact")]
    q["Queue hindsight-sync (concurrency 3 per project)"]
    jira["Jira REST: search/jql, changelog/bulkfetch, comments, status, field, mypermissions"]

    projectPage --> uiResolver
    guardPanel --> uiResolver
    uiResolver --> domain
    rovoRouter --> domain
    consumer --> domain
    scheduled --> q
    watchdog --> q
    consumer <--> q
    uiResolver --> kvs
    rovoRouter --> kvs
    consumer --> kvs
    consumer --> jira
    uiResolver --> jira
    rovoRouter --> jira
```

Manifest modules (`manifest.yml`): `jira:projectPage`, `jira:issuePanel`, `rovo:agent`, `rovo:skill`, `rovo:mcp`, 4 × `action` (all GET, one shared function), `consumer`, 2 × `scheduledTrigger`. The development live-e2e overlay `manifest.e2e.yml` adds a dynamic `webtrigger` (ADR-0017). Scopes are exactly `read:jira-work` and `storage:app` (CI-enforced by `npm run check:scopes`). Bootstrap reports `rovo.available: true` because this app ships Rovo/MCP; no Forge API reports whether a site has Rovo enabled, so the UI copy is conditional.

## 3. Layering (hexagonal)

```mermaid
flowchart LR
    handlers["src/handlers (composition root, Forge-bound exports)"] --> app
    adapters["src/adapters (forge/*, node/*)"] --> ports["app/ports (interfaces)"]
    app["src/app (use-cases, sync, publish, settings, queries, rovo)"] --> core["src/core (pure domain)"]
    app --> ports
    app --> shared["src/shared (types, vocab, zod schemas, Result)"]
    core --> shared
    ui["static/ui/src"] --> shared
    handlers --> adapters
```

Enforced by `npm run lint:layers` (dependency-cruiser, `.dependency-cruiser.cjs`):

| Rule                                               | Meaning                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `core-is-pure`, `core-no-io`                       | `core` imports no `app`, `adapters`, `handlers`, UI, `@forge/*` or Node built-ins. Compression and hashing are injected. |
| `app-no-outward`, `app-no-forge-or-io`             | `app` reaches the world only through `app/ports`: `storage`, `queue`, `jira`, `clock`, `logger`, `crypto`, `compressor`. |
| `only-forge-adapters-import-forge`                 | `@forge/*` only in `src/adapters/forge` and `src/handlers`.                                                              |
| `shared-is-a-leaf`                                 | `src/shared` imports nothing from `src/` (zod only).                                                                     |
| `ui-only-imports-shared`, `ui-no-backend-packages` | The UI imports the typed `Defs` contract and nothing else under `src/`.                                                  |
| `no-circular`, `no-test-code-in-prod`              | No cycles; production code never imports `tests/`.                                                                       |

Composition root: `src/handlers/deps.ts` builds `AppDeps` once per cold start. Tests inject fakes from `tests/support/fakes` instead (see [testing.md](testing.md)).

## 4. Sync pipeline

Trigger: daily scheduled trigger or admin "Sync now". The scheduler only **enqueues** staggered `start` events so the scheduled invocation stays short; the consumer runs `startSync`.

```mermaid
sequenceDiagram
    autonumber
    participant S as Scheduler or admin
    participant O as Orchestrator (startSync)
    participant K as KVS
    participant J as Jira (asApp)
    participant Q as Queue
    participant C as Chunk handler
    participant F as Finalizer
    S->>O: start(project, trigger)
    O->>K: read settings, manifest, runs ring
    O->>K: setIfAbsent lease:{PK} (TTL 20 min)
    O->>K: transact run(status discovering) + ring
    O->>J: GET status, field, project statuses
    O->>K: set cat:{run}
    O->>J: POST search/jql (ids only, paged)
    O->>K: set plan:{run} (delta-coded ids)
    O->>K: transact run(status processing)
    O->>Q: push chunk events (waves of at most 400 per minute) + finalize(delay 60 s)
    loop each chunk event (at-least-once, unordered)
        Q->>C: chunk(run, n, part, ids)
        C->>K: read run, cd marker, cat, salt, prog
        alt marker exists
            C-->>Q: ack (idempotent)
        else
            C->>J: search by ids, changelog bulkfetch, comments only if truncated
            C->>C: normalize, detect, score (pure, in memory)
            C->>K: transact chunk:{run}:{n}:{part} + cd marker (TTL 7 d)
            C->>K: set prog, extend lease
        end
    end
    Q->>F: finalize(run, attempt)
    F->>K: probe cd markers (all present?)
    alt incomplete
        F->>Q: re-push finalize in 60 s (max 180 polls)
    else complete
        F->>K: read chunks, previous blocks, exp: flags
        F->>F: bulk marking, merge, shard, aggregate (pure)
        F->>K: write-ahead inv:{PK}, then set blk, agg, gd, rp (immutable)
        F->>K: setIfAbsent pub:{PK}:{seq}
        F->>K: transact mf:{PK} + run + runs ring + delete lease
        F->>K: GC superseded keys
    end
```

Key properties:

- **Chunks are immutable and idempotent.** A chunk writes only its own `chunk:` record and a tiny `cd:` completion marker in one `transact`. Output is deterministic (sorted ids, `now = run.watermarkAt`, canonical encoding), so a duplicate delivery rewrites identical bytes. Progress is derived by probing markers, never a shared counter (ADR-0005).
- **Single-writer finalizer.** Only the finalizer merges chunks and publishes. It is itself idempotent: a terminal run is a no-op.
- **Copy-on-write publication.** Blocks and digests have seq/version-qualified keys and are never overwritten. One `transact` flips the manifest pointer together with the run record, the runs ring and the lease release (ADR-0004).
- **Failed run never publishes.** The previous snapshot keeps being served.
- **Full vs incremental.** Full when any of: forced; no or unreadable manifest; `settingsHash` changed; lookback increased; last full sync older than 7 days; previous run failed with `CORRUPT_BLOCK`. Incremental discovery uses relative JQL `updated >= -{ageHours+1}h` (1 h overlap, no time-zone strings).
- **Capacity.** Discovery caps at 25,000 issues, keeping the **most recently updated** (`ORDER BY updated DESC`), and sets `degraded: ["capped"]`.
- **Fan-out waves.** Forge allows 500 pushed events per minute per install; waves of at most 400 are fed by a `feed:{run}` cursor and delayed `resume` events (EC-52).

## 5. Run state machine

```mermaid
stateDiagram-v2
    [*] --> queued: startSync (lease acquired)
    queued --> discovering: catalogue and JQL begin
    discovering --> processing: ids discovered, plan saved, events pushed
    discovering --> failed: Jira failure, QUEUE_PUSH_FAILED, storage error
    processing --> paused_rate_limit: quota 429 or point budget exhausted
    paused_rate_limit --> processing: resume event or watchdog after resumeAt
    processing --> finalizing: all cd markers present
    finalizing --> completed: no dead chunks
    finalizing --> completed_with_errors: dead or corrupt chunks
    processing --> failed: PROJECT_INACCESSIBLE, STUCK
    finalizing --> failed: CORRUPT_BLOCK, MANIFEST_CORRUPT, STORAGE_LIMIT, retries exhausted
    discovering --> failed: STUCK
    paused_rate_limit --> failed: SUPERSEDED
    processing --> failed: SUPERSEDED
    completed --> [*]
    completed_with_errors --> [*]
    failed --> [*]
```

The orchestrator persists a new run as `queued`, then immediately as `discovering` before catalogue and JQL. Writers of the run record: orchestrator, finalizer, watchdog, resume handler and `failRun`. Chunk handlers never write it (they write `prog:{run}`), so a late chunk cannot resurrect a finished run.

## 6. Read paths

```mermaid
sequenceDiagram
    autonumber
    participant U as UI, Rovo or MCP
    participant R as Resolver or rovo-router
    participant J as Jira (asUser)
    participant K as KVS
    U->>R: getOverview(projectKey)
    R->>R: validate payload (zod, strict)
    R->>J: mypermissions (Browse, Admin)
    alt no Browse
        R-->>U: FORBIDDEN
    else
        R->>K: get mf:{PK} (strongly consistent)
        R->>K: get agg:{PK}:{seq} (exact key from manifest)
        R-->>U: DTO (numbers, enums, fixed labels)
    end
```

| Use-case                                    | Jira calls (asUser)                                | KVS reads                                      |
| ------------------------------------------- | -------------------------------------------------- | ---------------------------------------------- |
| `getOverview`                               | permissions                                        | `mf`, `agg`, `cfg` (to flag `settingsChanged`) |
| `getTrends`, `getReplay`                    | permissions                                        | `mf`, `agg` (trends) or `rp` (replay)          |
| `getEdgeDetail`                             | permissions, resolve example ids to keys           | `mf`, `agg`                                    |
| `getGuardBrief` (at most 3 calls, ADR-0015) | permissions, current issue, optional `resolveKeys` | `cfg`, `mf`, `gd`, `cat:{manifest.runId}`      |
| `markGuardSeen`                             | permissions, issue id lookup                       | `exp:{id}`, `gi:{PK}` via `setIfAbsent`        |
| Admin commands                              | permissions (Browse and Administer)                | `cfg`, runs, lease                             |

Snapshot isolation: a reader reads the manifest once, then the exact keys it names. If a named key vanished (GC race) it re-reads the manifest once, then returns `STALE_SNAPSHOT_RETRY`. A reader sees snapshot N or N+1, never a mix. `getOverview` supports `ifSeq` for a cheap `notModified` answer. Sample mode (`mode: "sample"`) generates `sampleSnapshot(1337, now)` in memory and never touches storage.

## 7. Storage key schema

Forge isolates KVS per installation, so there is no tenant prefix. `PK` = project key, all keys are exact (no `query`, ADR-0003). Values above ~200 KiB encoded are refused before the call (`STORAGE_LIMIT`; platform limit 240 KiB).

| Key                      | Value                                                                  | TTL    | Writer                            | Notes                                           |
| ------------------------ | ---------------------------------------------------------------------- | ------ | --------------------------------- | ----------------------------------------------- |
| `salt`                   | random hex (install salt for HMAC tokens)                              | none   | first chunk, `setIfAbsent`        | Survives project purge.                         |
| `schema`                 | reserved                                                               | none   | nobody                            | Defined in `keys.ts`, never written or read.    |
| `cfg:index`              | enabled project keys (at most 50)                                      | none   | settings service                  | Scheduler's work list; verify-after-write.      |
| `cfg:p:{PK}`             | project settings record, `version`                                     | none   | settings service                  | zod-validated on read.                          |
| `cfg:v:{PK}:{n}`         | claim for version n                                                    | 60 s   | settings service                  | CAS for optimistic concurrency (ADR-0010/0014). |
| `mf:{PK}`                | snapshot manifest (seq, shardVer, keys, coverage, settingsHash, runId) | none   | finalizer `transact`              | The single atomic pointer.                      |
| `pub:{PK}:{seq}`         | `{ runId }` publish claim                                              | 1 h    | finalizer                         | `setIfAbsent`; defeats double-finalize.         |
| `agg:{PK}:{seq}`         | gz+b64 aggregate (edges, trends, checklists, proof)                    | GC     | finalizer                         | Immutable.                                      |
| `gd:{PK}:{seq}`          | gz+b64 Guard digest                                                    | GC     | finalizer                         | Read on every issue view.                       |
| `rp:{PK}:{seq}`          | gz+b64 replay digest (at most 2,000 events)                            | GC     | finalizer                         | Immutable.                                      |
| `blk:{PK}:{shard}:{ver}` | columnar instance block, 32 shards                                     | GC     | finalizer                         | Unchanged shards keep their old version.        |
| `inv:{PK}`               | key inventory (at most 2,000 keys)                                     | none   | finalizer                         | Write-ahead intent list for GC and purge.       |
| `run:{PK}:{runId}`       | run record (settings pinned)                                           | 30 d   | orchestrator, finalizer, watchdog |                                                 |
| `runs:{PK}`              | ring of last 10 run summaries                                          | none   | with `run` in one `transact`      |                                                 |
| `lease:{PK}`             | `{ runId, expiresAt, token }`                                          | 20 min | orchestrator; extended by chunks  | One run per project.                            |
| `plan:{run}`             | delta-coded numeric issue ids + chunk size                             | 7 d    | orchestrator                      | Lets resume re-push exactly the missing chunks. |
| `cat:{run}`              | status catalogue + field map                                           | 7 d    | orchestrator                      | Also read by Guard through `manifest.runId`.    |
| `chunk:{run}:{n}:{part}` | gz+b64 chunk record (instances, `bk` tokens, errors)                   | 7 d    | chunk handler                     | `part` > 0 are deadline continuations.          |
| `cd:{run}:{n}:{part}`    | `{ c: boolean }` completion marker                                     | 7 d    | chunk handler, same `transact`    | `c` = a continuation exists.                    |
| `prog:{run}`             | `{ chunksDone, pointsUsed, at }`                                       | 7 d    | chunk handlers                    | Display only; last writer wins.                 |
| `feed:{run}`             | `{ next }` fan-out cursor                                              | 7 d    | orchestrator, resume              |                                                 |
| `exp:{issueId}`          | `{ firstSeen, edge }` (no user)                                        | 120 d  | `markGuardSeen`, `setIfAbsent`    | Numeric issue id.                               |
| `gi:{PK}`                | first-ever Guard exposure time                                         | none   | `markGuardSeen`, `setIfAbsent`    | Proof baseline.                                 |

Codec: `h1.<crc32 hex8 of compressed bytes>.<base64(gzip(json))>`, checksum verified before decompression ([algorithms.md](algorithms.md#codec)).

## 8. Consistency, delivery and concurrency

**Consistency stance.** `kvs.get`, `set`, `setIfAbsent` and `transact` are strongly consistent on a single key (assumption, see spike S4 in [operations.md](operations.md#live-verification-checklist)); `kvs.query` is eventually consistent and is never used. Under a CAP framing the write path prefers consistency: a claim that cannot be taken fails and the caller retries or aborts rather than risking a split. The read path prefers availability: if a sync fails or is paused, the last published snapshot keeps being served (flagged `stale` after 24 h). Readers never see partial state.

**Delivery semantics.** Forge queues are at-least-once, unordered and may duplicate. Every handler is idempotent; effects are effectively-once:

| Mechanism                                                                                                       | Where                   |
| --------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `cd:` marker probe before work                                                                                  | chunk handler           |
| Deterministic output bytes                                                                                      | chunk record encoding   |
| Terminal-state no-op                                                                                            | finalize, resume, chunk |
| Zod validation of every event payload; malformed events are dropped (cannot become valid)                       | `app/sync/consumer.ts`  |
| Poison handling: 3 platform deliveries, then a `dead` chunk record so the run completes `completed_with_errors` | `chunk.ts`              |
| Stale chunk for a non-`processing` run is acked without work                                                    | `chunk.ts`              |

**Concurrency control.** KVS `transact` has no conditional write, so compare-and-swap is built from `setIfAbsent` claim keys (ADR-0014).

| Primitive         | Key                | Rule                                                                                                                                                                                                                                                             |
| ----------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sync lease        | `lease:{PK}`       | `setIfAbsent` + TTL 20 min; value carries `expiresAt` and a token. An expired-but-unswept lease is taken over by verify, delete, create. Chunks extend it; a rate-limit pause extends it past `resumeAt`. Fairness aid: correctness does not depend on it alone. |
| Settings CAS      | `cfg:v:{PK}:{n+1}` | Exactly one writer creates the next version claim; the loser gets `CONFLICT`.                                                                                                                                                                                    |
| Publish claim     | `pub:{PK}:{seq}`   | Value = runId. A different live run gets `CONCURRENT_PUBLISH`; the same run re-delivered may proceed (deterministic content). A claim whose holder run is `failed` or missing is taken over.                                                                     |
| Pointer check     | `mf:{PK}`          | The manifest seq must equal the seq read at the start of finalize, else `CONCURRENT_PUBLISH`.                                                                                                                                                                    |
| Installation salt | `salt`             | `setIfAbsent`, loser re-reads the winner.                                                                                                                                                                                                                        |

The residual risk is the unverified semantics of `FAIL_IF_EXISTS` for expired-but-unswept keys (S4). Every use is defence in depth on top of idempotent, immutable writes.

## 9. Fault-tolerance toolbox

| Tool                          | Parameters (as built)                                                                                                                                    | Code                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Retry with backoff and jitter | 4 tries, 2 s base, 30 s cap, jitter 0.7 to 1.3, never below `Retry-After`; longer waits go back to the queue                                             | `sync/retry.ts`                  |
| Circuit breaker               | opens after 5 consecutive failures for 60 s, then half-open                                                                                              | `sync/retry.ts`                  |
| Quota vs burst 429            | quota pauses the whole run until the top of the next UTC hour; burst backs off                                                                           | `retry.ts`, `pause.ts`           |
| Point budget                  | 15,000 estimated points per run window; exhausted budget pauses the run; the meter resets on resume                                                      | `budget.ts`, `resume.ts`         |
| Deadline propagation          | stop at 80 % of the 300 s handler timeout, chain a continuation part (at most 6 parts)                                                                   | `deadline.ts`, `chunk.ts`        |
| Bulkhead                      | queue `concurrency {key: sync:{PK}, limit: 3}`                                                                                                           | `events.ts`                      |
| Push waves                    | at most 400 events per minute, `feed:` cursor                                                                                                            | `events.ts`                      |
| Watchdog (hourly)             | resume due paused runs; after 30 min without progress re-push missing chunks (at most 2 times) then `failed(STUCK)`; free a lease held by a terminal run | `watchdog.ts`                    |
| Finalize poll chain           | re-queue every 60 s, up to 180 polls, then the watchdog takes over                                                                                       | `finalize.ts`                    |
| Write-ahead inventory         | keys are inventoried before they are written, so a crash leaves only GC-able orphans                                                                     | `publish/gc.ts`                  |
| GC                            | keep current and previous generation, delete the rest in batches of 25                                                                                   | `publish/gc.ts`                  |
| Checksummed codec             | crc32 before gunzip, size caps, strict UTF-8                                                                                                             | `core/codec`                     |
| Validate on read              | every stored record parsed by zod; failure is `CORRUPT_BLOCK`, never trusted                                                                             | `app/store.ts`                   |
| Self-heal                     | corrupt block forces the next sync to be full; a corrupt manifest is repaired by a full run                                                              | `orchestrator.ts`, `finalize.ts` |
| Per-user throttle             | token bucket 30 burst, 10 per second, per cold-start instance                                                                                            | `handlers/rateLimit.ts`          |
| Jira call timeout             | 20 s sync, 10 s interactive, 6 s Guard issue read; abort classified `TRANSIENT`                                                                          | `jiraClient.ts`                  |

Fault-injection scenarios FT-01 to FT-18 are in `tests/fault` ([testing.md](testing.md)).

## 10. Cost model (qualitative)

No Forge or Jira price list is asserted here. Measured performance of the pure core is in [`reports/bench.md`](../reports/bench.md) (regenerate with `npm run bench:report`).

| Operation                     | Jira (rate-limit points)                                                                | KVS reads                                                               | KVS writes                                                           | Notes                                             |
| ----------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------- |
| Discovery                     | one search call per 5,000 ids plus metadata calls                                       | few                                                                     | plan, run                                                            | Ids only.                                         |
| One chunk (at most 50 issues) | search by ids and bulk changelog, scale with issues; comments only for truncated issues | run, marker, catalogue, salt, progress                                  | one `transact` (2 keys) plus progress and lease                      | Dominant sync cost.                               |
| Finalize                      | none                                                                                    | all markers and chunk records, previous blocks (incremental), exposures | only changed blocks plus 3 digests, inventory, claim, one `transact` | Cost grows with touched shards, not total shards. |
| Overview, Trends, Replay      | permissions call                                                                        | manifest plus one blob                                                  | none                                                                 | Cacheable with `ifSeq`.                           |
| Guard view                    | permissions, one issue, optional key resolution                                         | manifest, digest, catalogue, settings                                   | none                                                                 | Hot path.                                         |

Cost control levers: incremental discovery, unchanged-shard reuse, gzip, point budget and pause, lookback and issue-type filters, 25k issue cap. Point costs are **estimates** until spike S8 calibrates them (`POINT_COSTS`, two tables, see [operations.md](operations.md#live-verification-checklist)).

## 11. Repository layout

```
manifest.yml            Forge manifest (scopes, modules, handlers forge-entry.<export>)
prompts/agent.md        Rovo agent prompt        skills/handoff-review/SKILL.md   Rovo skill
src/
  shared/               vocab, defs (UI contract), schemas (zod), Result  (dependency-free leaf)
  core/                 pure domain
    stages/ changelog/ handoff/ aggregate/ guard/ codec/ stats/ text/ sample/
  app/                  use-cases behind ports
    ports/ sync/ publish/ settings/ queries/ rovo/ security/ data/ util/
    keys.ts records.ts store.ts errors.ts context.ts
  adapters/
    forge/              kvsStorage, queue, jiraClient, jiraSchemas, jiraErrors, kvsErrors, jiraPoints, logger
    node/               crypto, compressor
  handlers/             Forge-bound exports + composition root (deps.ts)
static/ui/              Custom UI (own package.json), features: overview, flowmap, edge, replay, trends, guard, settings, export
scripts/                build-backend, check-manifest-size, check-scopes, check-csp, bench, gen-sbom
tests/                  unit, integration, fault, security, perf, support (fakes), fixtures, e2e (ui, live)
docs/                   this folder; adr/ holds the decision records
.github/workflows/      ci, nightly, e2e-live, release
```

## Deviations from the plan

| Topic                     | Plan                                              | As built                                                                                                  | Reference                |
| ------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------ |
| Settings and publish CAS  | version check inside `transact`                   | `setIfAbsent` claim keys                                                                                  | ADR-0014                 |
| Example issues in digests | issue keys stored                                 | numeric ids stored, resolved `asUser` at read                                                             | ADR-0015                 |
| Instance time offsets     | seconds                                           | milliseconds from a per-block base                                                                        | ADR-0016                 |
| Strategy for TypeScript   | decided by spike S1                               | esbuild bundle, handlers `forge-entry.<export>` (live verification pending)                               | ADR-0001                 |
| Per-run keys              | `chunk:{run}:{n}`, run record lists `writtenKeys` | adds `cd:`, `plan:`, `cat:`, `prog:`, `feed:`, `pub:`, `cfg:v:`, `gi:`; `inv:{PK}` replaces `writtenKeys` | `keys.ts`                |
| Initial run status        | `queued`                                          | saved as `queued`, then `discovering` before catalogue/JQL                                                | `orchestrator.ts`        |
| Web trigger               | listed on the default manifest                    | omitted from `manifest.yml`; development live e2e uses `manifest.e2e.yml`                                 | ADR-0017                 |
| Capacity cap              | most recently updated issues                      | matches the plan (`ORDER BY updated DESC`)                                                                | `discover.ts`            |
| `schema` key              | written at bootstrap                              | never written                                                                                             | `keys.ts`                |
| `erfc`                    | Abramowitz-Stegun 7.1.26 (1.5e-7)                 | series plus continued fraction (about 1e-15)                                                              | `stats/ztest.ts`         |
| Stage rules               | plan table                                        | adds an anchored `selected/ready for development` define rule and `\bpr\b`                                | `stages/defaultRules.ts` |
| Actor tokens              | 8-byte actor tokens in chunk records              | chunk records hold only `bk` tokens (HMAC of actor and 60 s bucket); actor tokens exist in memory         | `sync/salt.ts`           |
