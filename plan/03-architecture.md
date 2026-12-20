# 03 — Architecture (HLD + Trade-offs)

## 1. System context

```mermaid
flowchart LR
  subgraph Atlassian Cloud (customer site)
    J[Jira Cloud REST]
    R[Rovo Chat / Agents]
    MCP[Atlassian MCP gateway]
    subgraph Forge (Hindsight app, Runs on Atlassian)
      UI[Custom UI iframe\nproject page + issue panel]
      RES[ui-resolver]
      RR[rovo-router]
      SYNC[sync pipeline\nscheduler + queue consumer]
      KVS[(Forge KVS\nversioned blocks + manifest)]
    end
  end
  U[User in Jira] --> UI --> RES
  RES --> KVS
  RES -- asUser --> J
  R --> RR
  EXT[External AI client\nClaude/Cursor] --> MCP --> RR
  RR --> KVS
  RR -- asUser --> J
  SYNC -- asApp --> J
  SYNC --> KVS
```

**Boundaries:** no external egress; all data inside the customer's Forge storage (per-installation isolation provided by Forge). Hindsight never writes to Jira.

## 2. Logical containers & data flow

1. **Sync (write path):** Scheduler/UI → `SyncOrchestrator` creates `Run` → *discover* (JQL pages → issue-id chunks) → queue → `ChunkProcessor` (bulk changelog + issue fields [+comments]) → pure `core` computes instances → writes immutable `chunk:{run}:{n}` → last chunk triggers `Finalizer` → merges chunk results into versioned shard blocks + recomputes aggregate → **atomic publish** of `manifest` pointer.
2. **Read path:** UI/Rovo → resolver → permission guard (asUser Browse) → read `manifest` (strong `get`) → read `agg` block (strong `get`) → return DTO. Never reads in-flight state; always a complete snapshot.
3. **Guard path:** issue panel → resolver → permission guard → read `manifest`+`agg` → one `asUser` issue fetch (+ optional examples search) → pure `buildBrief()` → DTO.

### Sync sequence

```mermaid
sequenceDiagram
  participant U as User/Scheduler
  participant O as Orchestrator
  participant Q as Forge Queue
  participant C as ChunkProcessor
  participant J as Jira
  participant S as KVS
  U->>O: startSync(project)
  O->>S: acquire lease, write run{queued}
  O->>J: JQL discover (paged, ids only)
  O->>Q: push chunk events (≤50/req, concurrency key=project, limit 3)
  loop each chunk (at-least-once)
    Q->>C: chunk{runId,n,ids}
    C->>S: get chunk:{run}:{n} (idempotency check)
    C->>J: bulk changelog + issue fields (+comments)
    C->>C: core.computeInstances (pure)
    C->>S: set chunk:{run}:{n} (immutable, TTL 7d)
    C->>S: update run progress (counter via per-chunk key, no RMW race)
  end
  C->>O: last chunk detected (all chunk keys present) → finalize
  O->>S: read prior blocks, merge, write new blocks+agg
  O->>S: transact{ set manifest(seq+1), set run{completed} }
```

### Run state machine

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> discovering
  discovering --> processing
  processing --> paused_rate_limit: quota 429 / budget hit
  paused_rate_limit --> processing: resumeAt reached (scheduled resume)
  processing --> finalizing: all chunks terminal
  finalizing --> completed
  finalizing --> completed_with_errors: some chunks dead-lettered
  processing --> failed: unrecoverable (e.g., project inaccessible)
  discovering --> failed
  completed --> [*]
  completed_with_errors --> [*]
  failed --> [*]
```

## 3. Layering (hexagonal — enforced by `dependency-cruiser` + ESLint boundaries)

```
handlers  ──►  app (use-cases, services)  ──►  core (pure domain)
adapters  ──►  app/ports (interfaces)           ▲
(forge, memory fakes)                           └── no imports from app/adapters/handlers, no Forge SDK, no Date.now()/Math.random()
```
Rules: `core` imports nothing from Forge/Node-I/O; time and randomness injected (`Clock`, seeded PRNG). `app` depends on **ports** (`JiraPort`, `StoragePort`, `QueuePort`, `ClockPort`, `LoggerPort`). Only `adapters/forge/*` import `@forge/*`. Handlers are ≤30-line shells: parse → guard → call use-case → map Result to response.

## 4. ADRs (decision · alternatives · why · consequences)

| ADR | Decision | Alternatives | Why (trade-off) | Consequence |
|-----|----------|--------------|-----------------|-------------|
| 0002 | **Deterministic scoring; no LLM in core** | LLM classify clarity/loss | Free (Forge LLM has 0 free quota); reproducible; testable; explainable; judges' sites need no LLM | Clarify detection is lexical + `?` heuristic (documented limits, pluggable lexicon); Rovo narrates results only |
| 0003 | **KVS only; blocks keyed by exact key; avoid `query`** | Forge SQL; custom entities | SQL free tier ≈ 1 h compute/100k req (too tight); `query` is eventually consistent; `get` strong | Own sharding/codec; manual GC; documented capacity cap (25k issues) |
| 0004 | **Copy-on-write versioned blocks + atomic manifest pointer** | In-place update shards | Readers never see partial state (snapshot isolation); crash-safe; idempotent | Extra writes for new block versions → mitigated by compression & touched-shard-only rewrite; GC old versions after publish |
| 0005 | **Immutable per-chunk results; single-writer finalize** | Concurrent read-modify-write on shards | Avoids lost updates without CAS/locks; at-least-once safe | Finalize reads all chunk keys (bounded ≤ ~500 keys × ≤200 KB) |
| 0006 | **Queue chunks (≤50 issues) with concurrency limit 3 per project** | Single long function; per-issue events | 900 s cap & rate limits → resumable units; push limits (50/req, 500/min) respected; bounded Jira burst | Orchestration complexity (state machine) |
| 0007 | **Read-only; sync asApp, interactive reads asUser** | Request write scope to post comments | Smaller blast radius, easier admin approval, simpler security story; asUser enforces permissions on examples | Handoff note is copy-to-clipboard, not auto-posted |
| 0008 | **Custom UI + custom SVG/Canvas (no chart libs beyond d3-scale/shape)** | UI Kit; Chart libs | Flow map & replay impossible in UI Kit; small bundle; CSP-safe | More UI code; own a11y work |
| 0009 | **Poll-based incremental sync (daily + manual), no product-event triggers** | `avi:jira:updated:issue` triggers | Event volume = compute cost; analytics don't need real-time; simpler failure model | Data ≤ 24 h stale (banner + manual sync) |
| 0010 | **Per-project settings with optimistic concurrency (`version`)** | Last-write-wins | Prevents silent overwrite between admins | `CONFLICT` UX path |
| 0011 | **Observational "proof" labelled association** | Claim causal impact | Intellectual honesty; reviewers trust; avoids overclaiming | Needs CI & min-n gating |
| 0012 | **No per-person data; actors transient in memory only** | Per-person leaderboards | Ethics, privacy, GDPR minimisation, easier approval | Can't show "who" — by design |
| 0013 | **TS strategy per S1** | — | Forge TS support ambiguous | Manifest handler prefix varies |

## 5. Consistency, concurrency, CAP, fault tolerance

**Consistency model.** Source of truth = Jira. Hindsight stores a *derived, versioned snapshot*. Readers use strongly consistent `kvs.get` on `manifest` then on blocks referenced by exact key → **snapshot isolation**; a reader sees either snapshot *N* or *N+1*, never a mix. Queries (`kvs.query`) are never used for correctness-critical reads.

**CAP stance (per-installation, single logical store).** Under partitions/Jira outages we choose **availability of reads with bounded staleness** (AP for the read path): serve the last published snapshot with a staleness banner (`computedAt`, age). The write path favours **consistency** (atomic publish; a failed run publishes nothing). Jira rate limits/outages degrade *freshness*, never *correctness*.

**Delivery semantics.** Queue is at-least-once and unordered ⇒ every chunk handler is **idempotent** (key = `chunk:{runId}:{n}`, deterministic content, existence check first) ⇒ effectively-once outcomes. Scheduled trigger duplicates ⇒ lease + run-id dedupe.

**Concurrency control.**
- *Per-project lease* `lease:{project}` = `{runId, expiresAt}` (TTL 20 min, renewed per chunk). Acquire = write-then-verify (strong get) or `keyPolicy` CAS if S4 shows support. Second starter gets `ALREADY_RUNNING` (returns existing run id).
- *No shared mutable counters:* progress = count of existing `chunk:{run}:*` keys (get by known n) — no read-modify-write races.
- *Single-writer finalize:* the finalizer is idempotent and guarded by `manifest.seq` monotonic check (`newSeq = prev.seq+1`; publish only if prev unchanged since read, else abort & retry).
- *Settings:* optimistic version check inside a `transact`.
- *Queue bulkhead:* `concurrency {key: 'sync:{project}', limit: 3}` so one project can't starve Jira burst limits or other projects.

**Fault tolerance toolbox (all in `app/sync/retry.ts`, unit-tested with fake clock):**
- Error taxonomy: `RATE_LIMIT_QUOTA` (pause until `X-RateLimit-Reset`/hour boundary → run `paused_rate_limit`, scheduled resume), `RATE_LIMIT_BURST` (exp. backoff + jitter 0.7–1.3, 2 s→30 s, ≤4 tries then `InvocationError(retryAfter)`), `TRANSIENT_5XX/TIMEOUT` (retry same), `PERMANENT_4XX` (dead-letter chunk item, continue), `PROJECT_INACCESSIBLE` (fail run with actionable message), `STORAGE_LIMIT` (fail with clear error).
- **Deadline propagation:** each handler computes `deadline = start + timeoutSeconds*1000*0.8`; processing stops at deadline and re-enqueues remaining ids (no work lost, no timeouts).
- **Circuit breaker:** ≥5 consecutive Jira failures in a run ⇒ open for 60 s ⇒ pause run; avoids retry storms.
- **Bulkhead & backpressure:** concurrency cap; points budget (`SYNC_POINT_BUDGET`) ⇒ pause rather than burn global quota.
- **Poison handling:** a chunk failing 3 deliveries ⇒ marked `dead` with error class; run completes `completed_with_errors`; coverage% reflects loss; first 200 errors kept.
- **Watchdog:** hourly check of runs stuck >30 min ⇒ resume or fail.
- **Graceful degradation:** comments fetch failing ⇒ run continues in "no-clarify" mode flagged in snapshot (`degraded: ['clarify']`); Guard timing out ⇒ partial brief (`partial: true`).
- **Timeouts:** every Jira call has an `AbortSignal` timeout (10 s UI paths, 20 s sync); UI resolvers must return < 20 s (platform 25 s).

**Capacity safety:** pre-flight estimate `instances × bytes`; refuse publish above shard capacity with `STORAGE_LIMIT`.

## 6. Repository layout (monorepo-lite; npm; everything backend under `src/`)

```
hindsight/
├─ README.md  LICENSE(MIT)  SECURITY.md  CONTRIBUTING.md  CODE_OF_CONDUCT.md  CHANGELOG.md  CODEOWNERS
├─ manifest.yml
├─ package.json  package-lock.json  .nvmrc(24)  .editorconfig  .gitignore(.forge, node_modules, dist, coverage, src/forge-entry.js)
├─ tsconfig.json (backend+tests, strict)   eslint.config.js   .prettierrc   vitest.config.ts   stryker.config.mjs   .dependency-cruiser.cjs
├─ src/
│  ├─ core/                         # PURE domain — no I/O
│  │  ├─ constants.ts  types.ts  result.ts  errors.ts
│  │  ├─ stages/      (defaultRules.ts, mapper.ts)
│  │  ├─ changelog/   (normalize.ts, order.ts, reconstruct.ts)
│  │  ├─ handoff/     (detect.ts, bulk.ts, signals.ts, window.ts, score.ts)
│  │  ├─ text/        (adf.ts, clarify.ts, lexicon.ts)
│  │  ├─ stats/       (wilson.ts, ztest.ts, bh.ts, lift.ts)
│  │  ├─ aggregate/   (edges.ts, trends.ts, checklist.ts, hotspots.ts, merge.ts)
│  │  ├─ guard/       (brief.ts, risk.ts, note.ts)
│  │  ├─ codec/       (instance.ts, block.ts)      # compact encode + gzip/base64 (node:zlib injected)
│  │  └─ sample/      (generator.ts, prng.ts)      # deterministic synthetic dataset
│  ├─ app/
│  │  ├─ ports/       (jira.ts, storage.ts, queue.ts, clock.ts, logger.ts)
│  │  ├─ sync/        (orchestrator.ts, discover.ts, chunk.ts, finalize.ts, run.ts, retry.ts, budget.ts, lease.ts, watchdog.ts)
│  │  ├─ queries/     (overview.ts, edge.ts, trends.ts, replay.ts, brief.ts)
│  │  ├─ settings/    (service.ts, schema.ts)
│  │  ├─ security/    (permissions.ts, validate.ts)
│  │  └─ publish/     (manifest.ts, gc.ts)
│  ├─ adapters/
│  │  └─ forge/       (jiraClient.ts, kvsStorage.ts, queue.ts, logger.ts, clock.ts)
│  ├─ handlers/       (uiResolver.ts, rovoRouter.ts, syncConsumer.ts, scheduledSync.ts, e2eWebtrigger.ts, index.ts)
│  └─ shared/         (defs.ts  ← typed UI↔backend contract used by both sides)
├─ static/ui/                       # Custom UI (own package.json, vite, tsconfig, vitest)
│  ├─ index.html  vite.config.ts  src/{main.tsx, app/, features/{overview,flowmap,edge,replay,trends,settings,guard}/, components/, lib/{bridge.ts,theme.ts,format.ts,i18n/messages.ts}}
│  └─ tests/
├─ skills/handoff-review/SKILL.md (+ references/)
├─ prompts/agent.md
├─ tests/{unit,integration,fault,perf,security,e2e}/  fixtures/{jira,golden}/  support/{fakes,builders}
├─ scripts/{seed-jira.ts, check-csp.ts, check-scopes.ts, check-manifest-size.ts, gen-sbom.sh, bench.ts, record-fixtures.ts}
├─ spikes/                          # M0 only
├─ docs/{architecture.md, algorithms.md, security.md, operations.md, testing.md, adr/, assets/}
└─ .github/{workflows/{ci.yml,e2e-live.yml,nightly.yml,release.yml}, dependabot.yml, PULL_REQUEST_TEMPLATE.md, ISSUE_TEMPLATE/}
```
`src/shared/defs.ts` is imported by `static/ui` through a TS path alias (`@shared/*`) **and** copied/compiled in CI check to ensure no drift; if the Forge bundler can't see outside `src/`, only `src/**` is imported by the backend (UI imports *from* `src/shared`).

## 7. Conventions

- **Result type:** `type Result<T,E=AppError> = {success:true,data:T}|{success:false,error:E}` (`ok()`, `fail()` helpers). Throwing is reserved for programmer errors inside `core` (invariant violations) and is caught at handler boundaries → `INTERNAL`.
- **AppError:** `{ code: ErrorCode; message: string; retryable: boolean; details?: Record<string,unknown> }`; `ErrorCode` enum documented in `docs/operations.md` (`UNAUTHORIZED, FORBIDDEN, VALIDATION, NOT_FOUND, CONFLICT, ALREADY_RUNNING, RATE_LIMITED, UPSTREAM, STORAGE_LIMIT, PARTIAL, INTERNAL`).
- **Branded types** for `IssueId`, `ProjectKey`, `StageId`, `EdgeId`; zod schemas as single source for runtime+static types.
- **Time:** epoch ms UTC `number` everywhere; ISO only at edges. **No `Date.now()` in core/app** — use `ClockPort`.
- **Determinism:** sort before iterate; stable tie-breakers; no reliance on object key order for hashing (canonical JSON).
- **Logging:** `[module.function] message`, context object, no PII/free text; levels info/warn/error; sampling for per-item logs.
- **Naming:** kebab files? use camelCase TS files; PascalCase types; ADR-numbered docs.
- **Commits (owner-only):** Conventional Commits style suggested in CONTRIBUTING; the agent never commits.
