# Operations

Runbook, error catalogue, SLOs, logs, release and the owner's live-verification checklist. Architecture background: [architecture.md](architecture.md).

## Runbook

| Symptom                                                                                         | Likely cause                                                                                                                                                                                                       | Action                                                                                                                        |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Overview says "not synced"                                                                      | project not enabled, or first run pending                                                                                                                                                                          | Settings: enable, then Sync now; check Operations panel and run history                                                       |
| Run `failed` with `PROJECT_INACCESSIBLE`                                                        | app user cannot Browse the project                                                                                                                                                                                 | add the Hindsight app user to a project role with Browse Projects; Sync now                                                   |
| Coverage below 100 %                                                                            | dead chunks, `ISSUE_UNAVAILABLE` (issue hidden from the app user)                                                                                                                                                  | Operations: error list; fix permissions; next sync repairs (dead ids keep their previous instances)                           |
| "Paused: Jira rate limit" (`paused_rate_limit`)                                                 | quota 429 or point budget                                                                                                                                                                                          | nothing; resumes after the next UTC hour (watchdog is the backstop); reduce lookback if frequent                              |
| Snapshot older than 24 h ("stale")                                                              | scheduler not firing, lease stuck, repeated failures                                                                                                                                                               | Sync now; the hourly watchdog frees a stuck lease after 30 min; read run history                                              |
| Run `failed` `STUCK`                                                                            | no progress for 30 min after 2 re-push attempts (chunks that still never report are closed as dead: `CHUNK_STUCK`, run `completed_with_errors`, `deadChunks` lists chunk numbers; they heal on the next full sync) | Sync now; if repeating, check `forge logs` for `[sync.chunk]` errors                                                          |
| Run `failed` `SUPERSEDED`                                                                       | a newer start found this run's lease expired                                                                                                                                                                       | normal after a crash; no action                                                                                               |
| Run `failed` `QUEUE_PUSH_FAILED`                                                                | Forge queue rejected pushes                                                                                                                                                                                        | Sync now (stray events are inert)                                                                                             |
| Run `failed` `STORAGE_LIMIT`                                                                    | too many instances for 200 KiB blocks, or inventory over 2,000 keys                                                                                                                                                | lower lookback, narrow issue types, then Sync now (full)                                                                      |
| Run `failed` `CORRUPT_BLOCK`                                                                    | previous block expired or failed checksum                                                                                                                                                                          | previous snapshot is still served; the next sync is forced **full**; just Sync now                                            |
| Run `failed` `MANIFEST_CORRUPT`                                                                 | manifest unreadable during an incremental finalize                                                                                                                                                                 | Sync now (forced full repairs it)                                                                                             |
| **Snapshot unreadable** (UI shows corrupt or not-synced after a sync, `CORRUPT_BLOCK` on reads) | tampered or schema-drifted record                                                                                                                                                                                  | Settings, Danger zone: **Purge data** (type `DELETE`), re-enable the project, **Sync now**. Purge works on a corrupt manifest |
| Guard says "Baseline"                                                                           | fewer than 15 instances on that edge, or nothing learned                                                                                                                                                           | expected; improves with history; turn on Show sample data on the project page to see a learned view                           |
| Guard shows `partial`                                                                           | digest or catalogue missing (no sync in 7+ days), or Jira read failed                                                                                                                                              | Sync now                                                                                                                      |
| `CONFLICT` on save                                                                              | another admin saved first                                                                                                                                                                                          | Reload, re-apply                                                                                                              |
| `RATE_LIMITED` in UI                                                                            | 30-request burst per user exceeded                                                                                                                                                                                 | wait the stated seconds                                                                                                       |
| Rovo agent missing / MCP tool says inaccessible                                                 | Rovo not enabled, or no external-tool consent                                                                                                                                                                      | [mcp.md](mcp.md)                                                                                                              |
| Sample banner will not go away                                                                  | sample mode on                                                                                                                                                                                                     | Settings, turn off                                                                                                            |

Incident basics: roll back with a redeploy of the previous tag ([Release](#release-and-rollback)); stored data is versioned and a full resync recovers any snapshot problem.

## Error codes

`ErrorCode` values returned to callers (`src/shared/vocab.ts`; default retryability in `shared/result.ts`):

| Code                   | Retryable | Meaning and typical source                                                                                                                            |
| ---------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNAUTHORIZED`         | no        | no accountId in context                                                                                                                               |
| `FORBIDDEN`            | no        | no Browse/Admin, or Jira refused the `asUser` read (`details.reason`: `no_browse`, `no_admin`, `inaccessible`; Rovo adds a remedy for `inaccessible`) |
| `VALIDATION`           | no        | zod failure (`details.fieldErrors`, never echoing values), project not enabled                                                                        |
| `NOT_FOUND`            | no        | work item or run not found                                                                                                                            |
| `NOT_SYNCED`           | no        | no readable snapshot or manifest                                                                                                                      |
| `CONFLICT`             | no        | stale settings version; storage key exists (retryable on `transact`)                                                                                  |
| `ALREADY_RUNNING`      | no        | lease held; `details.runId`                                                                                                                           |
| `RATE_LIMITED`         | yes       | Jira 429, KVS throttle, UI token bucket (`retryAfterSec`)                                                                                             |
| `UPSTREAM`             | yes       | Jira 5xx/timeout, unauthorised or unknown storage error, queue push failure                                                                           |
| `STORAGE_LIMIT`        | no        | value over 200 KiB encoded, key over 500 chars, transaction over 25 ops or 4 MB, inventory overflow                                                   |
| `STALE_SNAPSHOT_RETRY` | yes       | snapshot keys vanished twice (GC race)                                                                                                                |
| `CORRUPT_BLOCK`        | no        | checksum, schema or version failure on a stored value                                                                                                 |
| `PROJECT_INACCESSIBLE` | no        | app cannot read the project (mapped to `FORBIDDEN` for users)                                                                                         |
| `CONCURRENT_PUBLISH`   | yes       | another run owns the seq, or the pointer moved; lease lost                                                                                            |
| `PARTIAL`              | no        | reserved, not produced by current code                                                                                                                |
| `INTERNAL`             | no        | invariant or unexpected error (message is fixed, details only in logs)                                                                                |

Run `failureCode` values (free-form strings on the run record and ring):

| Code                                   | Set by                                                                                                                            |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `PROJECT_INACCESSIBLE`                 | discovery or a chunk got 401/403 style failure                                                                                    |
| `RATE_LIMITED`, `UPSTREAM`, `CONTRACT` | discovery Jira failure (429 quota/burst, transient, unexpected response)                                                          |
| `QUEUE_PUSH_FAILED`                    | fan-out push failed                                                                                                               |
| `UNEXPECTED`                           | uncaught exception in discovery                                                                                                   |
| `STORAGE_LIMIT`                        | finalize write or inventory limit                                                                                                 |
| `CORRUPT_BLOCK`                        | previous block missing or unreadable at incremental finalize                                                                      |
| `MANIFEST_CORRUPT`                     | manifest unreadable and run is not full                                                                                           |
| `STUCK`                                | watchdog, no progress                                                                                                             |
| `SUPERSEDED`                           | next start replaced an active run without a lease                                                                                 |
| any `AppError` code                    | storage failure while saving run, plan or catalogue, or finalize retries exhausted (for example `UPSTREAM`, `CONCURRENT_PUBLISH`) |

Per-chunk error codes in `run.errors`: `ISSUE_UNAVAILABLE`, `CHUNK_CORRUPT`, and `CHUNK_<reason>` for dead chunks (`CHUNK_UNEXPECTED`, `CHUNK_CATALOG_MISSING`, `CHUNK_DEADLINE_NO_PROGRESS`, `CHUNK_TRANSIENT`-class reasons such as `CHUNK_RATE_LIMIT_BURST`, `CHUNK_TRANSIENT`, `CHUNK_PERMANENT_ITEM`, `CHUNK_CONTRACT`, or a codec code). Snapshot `degraded` flags: `capped` (25k cap hit), `clarify` (comments could not be fully read).

## SLOs

| SLO                | Target                                                                               | How measured                                                              |
| ------------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Snapshot freshness | at most 26 h at p95 for enabled projects                                             | `computedAt` vs now; runs ring                                            |
| Sync success       | at least 99 % of runs complete, excluding `PROJECT_INACCESSIBLE`, in the fault suite | `tests/fault`, run history live                                           |
| Correctness        | zero partial-snapshot reads                                                          | `invariant` test in `tests/fault/ft10-18.test.ts`                         |
| UI load            | p95 under 1.5 s cached                                                               | **not measured in this repo**; verify live                                |
| Guard              | p95 under 1 s                                                                        | core path measured by `npm run bench:report`; end to end **not measured** |

## Logs

Structured JSON lines through `console.*`, one object per line, built by `adapters/forge/logger.ts`:

```json
{
  "level": "info",
  "msg": "[sync.finalize] published",
  "runId": "mj3k1a2b3c4d",
  "project": "PROJ",
  "seq": 12,
  "type": "incremental",
  "instances": 4812,
  "dead": 0
}
```

Rules: `msg` is `[function] description`; context values are primitives only (anything else is dropped and counted in `_dropped`); strings truncated at 256 chars; never accountIds or ticket text; `LOG_LEVEL` variable = `debug|info|warn|error|silent` (default `info`). Forge keeps at most 100 lines per runtime minute and 200 KB per invocation, so logs are one line per chunk, run or call. Correlation id is `runId`.

Reading them (read-only commands):

```
forge logs -e production --since 1h
forge logs -e production --since 1h | grep '"level":"error"'
forge logs -e production --since 6h | grep 'runId":"<id>'
```

Useful messages: `[sync.start] run started`, `[sync.chunk] chunk marked dead`, `[sync.pause] run paused`, `[sync.fail] run failed` (has `code`), `[sync.finalize] published`, `[watchdog] done` (counts of resumed, repushed, failed, leasesFreed), `[lease.acquire] took over an expired lease`, `[publish.publishSnapshot] another run owns this seq`, `[data.purge] project data purged`.

## Release and rollback

Pipeline (`.github/workflows/release.yml`): tag `v*` then `npm run verify`, SBOM, **staging** deploy and install, manual approval on the `production` environment, **production** deploy, GitHub release with SBOM and `CHANGELOG.md`.

1. Update `CHANGELOG.md`; scope changes are a major version.
2. Run `npm run verify` locally, then `forge lint`.
3. Owner tags and pushes (`git tag vX.Y.Z`), approves the production job.
4. Rollback: redeploy the previous tag the same way (`forge deploy -e production` from that checkout). Stored data is schema-versioned, so rollback needs no migration; force a full sync if the older code cannot read newer records (`CORRUPT_BLOCK` then self-heals).

Manifest changes that alter scopes or egress need `forge install --upgrade` and admin re-consent.

## Scope change and re-consent

Adding any scope (including `read:jira-user`) is a **major** version: update `ALLOWED_SCOPES` or use `check:scopes --allow`, add an ADR, note it in `CHANGELOG.md` and the README, redeploy; every site admin must approve the upgrade (`forge install --upgrade`). Until approved, the old version keeps running.

## Live verification status

What has actually been checked against live Jira Cloud (2026-12-22), and what has not. Everything not listed here is covered by automated tests only.

| Area                                     | Status         | Evidence                                                                                                                     |
| ---------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Production deploy, Runs on Atlassian     | verified       | `forge deploy -e production`; `forge eligibility` says eligible                                                              |
| Install on two sites                     | verified       | `forge install list`: production on two sites (CLI install). The Sharing link itself was not re-run from a third account     |
| Project page, sample data, Settings      | verified       | loads inside Jira in dark mode; Enable project and Sync now complete (`[sync.finalize] published` in logs)                   |
| Guard issue panel                        | verified       | baseline checklist, copy handoff note and **Open Hindsight** (router `module` target, see below) on a real issue             |
| Rovo agent, skill and tools              | verified       | agent appears in Rovo chat, invokes `get-handoff-brief` and `find-leaky-handoffs`, answers with a baseline brief (demo site) |
| Unknown Rovo input keys                  | fixed live     | Rovo added extra keys and the strict schema rejected the call; inputs are now stripped (fixed in 2.1.0)                      |
| External MCP client (Claude Code etc.)   | **not tested** | same four tools and router as Rovo; connection and consent flow not exercised                                                |
| Large real project (thousands of issues) | **not tested** | covered by the performance and fault-injection suites on fakes                                                               |
| Safari, mobile                           | **not tested** | Chromium and Firefox covered by Playwright                                                                                   |

Notes from the live run:

- **Open Hindsight** uses `router.navigate({ target: 'module', moduleKey: 'hindsight-project-page', projectKey })`. It returned Jira's `/not-found` page while the same app was installed twice on one site (development and production share the module key). With a single install it works. Keep one install per site.
- **Rovo availability.** Free-plan developer sites do not show Rovo chat or any agents. A Forge demo site (`forge site provision`, free for 90 days, then `forge install -d`) has Rovo.
- The `app.rovo` block validates in the Forge CLI but not in the published `@forge/manifest` schema; `npm run check:forge` tolerates exactly that one error.

## Live verification checklist

The Forge app is already registered. `manifest.yml` and `manifest.e2e.yml` both contain `app.id` `ari:cloud:ecosystem::app/be384949-b477-4ee8-94b3-fdc5e218c9ae`. Production is installed from the README sharing link. Remaining live checks still need the owner's Atlassian account: Rovo/MCP on the live site, a second-site install, and the demo video.

A new contributor does **not** need Forge login to clone and run `npm run verify`. Use the table below only when deploying or re-checking the live app. Find remaining `// SPIKE` comments with `grep -rn "SPIKE" src manifest.yml manifest.e2e.yml tests` (ignore the generated `src/forge-entry.js`).

Owner order for a fresh deploy or re-check:

1. `source ~/.nvm/nvm.sh && npm ci && npm --prefix static/ui ci && npm run verify`
2. `npm i -g @forge/cli` then `forge login`. Do not run `forge register` again; the committed manifests already have the real `app.id`.
3. `npm run build` then `forge lint`
4. Re-run any spike in the table below that you changed
5. Development live e2e: copy `manifest.e2e.yml` over `manifest.yml`, `npm run build`, `forge deploy -e development`, `forge install -e development --site <site> --product jira`, set `E2E_TOKEN`, then `npm run test:e2e:live` with the variables in [testing.md](testing.md#live-end-to-end). Restore `manifest.yml` afterwards
6. Seed the demo project: export `JIRA_*` / `E2E_PROJECT_KEY` in your own shell, then `npx tsx scripts/seed-jira.ts`
7. `forge eligibility` on a production-shaped deploy (default `manifest.yml`, no web trigger)
8. Production deploy if the code changed, then the Rovo/MCP manual script, second-site install, demo video, and Devpost

Preconditions (owner, interactive): Node 24, `npm ci` in root and `static/ui`, `npm run build`, `npm i -g @forge/cli`, `forge login`, a development site.

| Spike                         | Steps                                                                                                                                                                                                                                                                                                                                                                                  | Pass criteria                                                                                                      | If it fails, change                                                                                                                                                                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S0** toolchain              | `node -v` (24.x); `forge --version`; `forge whoami`; confirm `manifest.yml` already has the real `app.id`; `npm run build`; `forge lint`; `forge deploy -e development`; `forge install -e development --site <site> --product jira`                                                                                                                                                   | deploy and install succeed                                                                                         | fix login or site; nothing else is testable                                                                                                                                                                                                                                           |
| **S1** TypeScript strategy    | after S0, open a deployed function (open the project page, then `forge logs -e development`)                                                                                                                                                                                                                                                                                           | handlers `forge-entry.<export>` resolve, stack traces usable, `forge lint` clean                                   | ADR-0001: switch to native TS handlers (strategy A): handler names in `manifest.yml`, drop `scripts/build-backend.ts`                                                                                                                                                                 |
| **S2** Jira shapes and scopes | enable a seeded project, Sync now; compare `forge lint` scope output with `read:jira-work`; check logs for `CONTRACT`                                                                                                                                                                                                                                                                  | sync completes, no `CONTRACT`, no extra scope requested                                                            | `adapters/forge/jiraSchemas.ts` and `tests/fixtures/jira/*`; if `read:jira-user` is needed, see scope change; the `// SPIKE S2` in `jiraClient.ts` (`key` on every bean)                                                                                                              |
| **S3** UI under CSP           | open project page and an issue panel in Chrome, Firefox, Safari; toggle Jira dark mode                                                                                                                                                                                                                                                                                                 | renders, no CSP errors in console, copy and CSV download work, icons load                                          | `static/ui` styles (class-only), `icon` path in `manifest.yml` (`// SPIKE S3`), `npm run check:csp`                                                                                                                                                                                   |
| **S4** KVS semantics          | Sync a project, run two Syncs quickly (second must say already running); save settings from two tabs (one must get `CONFLICT`); in logs find the real error `code` and `status` of a failed `FAIL_IF_EXISTS`. Then fire 20 parallel `setIfAbsent` writes of the same unused key and confirm exactly one winner.                                                                        | atomic publish works; duplicate `setIfAbsent` is reported as "exists", not as an error; 20-way race has one winner | **`KVS_RULES` table in `src/adapters/forge/kvsErrors.ts`** (add the recorded codes/statuses, add rows to `tests/unit/adapters/kvsErrors.test.ts`); if there is no create-if-absent at all, redesign lease/claims (ADR-0014)                                                           |
| **S5** agent identity         | assign an issue to a Rovo agent, Sync, inspect Overview for a `>agent` edge                                                                                                                                                                                                                                                                                                            | assignment is detected                                                                                             | `core/changelog/normalize.ts` (`accountType === 'app'` heuristic) or add the agent account id in Settings                                                                                                                                                                             |
| **S6** Rovo and MCP           | run the [manual script](testing.md#manual-rovo-and-mcp-script)                                                                                                                                                                                                                                                                                                                         | all four actions answer; tool list visible externally; outputs under 50 KB                                         | `app/rovo/index.ts` (`inferAction`, `sanitizeInputs`, `// SPIKE S6`), `adapters/forge/jiraErrors.ts` (consent), `manifest.yml` `rovo`/`action` keys Also log the keys (never values) of BOTH handler arguments to confirm whether the caller is `principal.accountId` or `accountId`. |
| **S7** distribution           | `forge deploy -e production`; Developer console, Distribution, create the **Sharing link**; open it from a second Atlassian account and install on a second site                                                                                                                                                                                                                       | installs, shows only read scopes                                                                                   | remove or avoid `licensing` (already absent); recreate the app if sharing is disabled                                                                                                                                                                                                 |
| **S8** cost calibration       | Sync at least 300 seeded issues; read `X-RateLimit-*` / `Beta-RateLimit-*` behaviour in logs or with a browser/API client                                                                                                                                                                                                                                                              | points per issue known                                                                                             | **both** `POINT_COSTS` tables: `src/adapters/forge/jiraPoints.ts` (recorded per call) and `src/app/sync/budget.ts` (pre-flight chunk estimate); then revisit `CONSTANTS.SYNC_POINT_BUDGET` in `shared/vocab.ts`                                                                       |
| **S9** dev web trigger        | Copy `manifest.e2e.yml` over `manifest.yml` (ADR-0017), rebuild, `forge deploy -e development`. Then `forge variables set --encrypt E2E_TOKEN <value> -e development` (value from your own shell); `forge webtrigger -e development` (pick `e2e-hooks`) to print the URL; call with and without header `x-hindsight-e2e`. Restore `manifest.yml` before any staging/production deploy. | 401 wrong token, 200 right; 404 for everything when the variable is unset; `POST /enable` exists                   | `handlers/e2eWebtrigger.ts`, `manifest.e2e.yml`. Confirm the request carries `userPath` (the suffix only) on a v2 URL; routing uses it. Official docs (2026-10-13) require `userPath`; `@forge/api` 8.6.1 types still omit it.                                                        |

Also confirm: `purgeData` followed by `forge logs` shows `[data.purge] project data purged`; the Guard panel shows on a fresh issue; a hidden issue's key never appears in examples for a restricted user.

### Owner-only submission steps

1. `forge login` kept fresh. Redeploy and reinstall only if the app code or manifest changed.
2. Forge eligibility check for **Runs on Atlassian**: run the Developer console or CLI eligibility check on the production deployment (needs no `permissions.external`, no unsafe CSP; `npm run check` verifies the static part). Record the result.
3. Confirm the production Sharing link still installs, then test a second site (S7) if that has not been recorded yet.
4. Run the Rovo/MCP manual script on the live site if that has not been recorded yet.
5. Demo video: public on YouTube, under 5 minutes, captions; show sample mode, Guard, Rovo, MCP.
6. Devpost: category, bonus features, install link, testing instructions (sample mode needs no setup), re-read the official rules (eligibility, AI-use clause). Filled draft: [submission.md](submission.md).
7. Owner-only git: commit, push, tag, release.
