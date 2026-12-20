# 02 — Platform Facts, Assumptions & Spikes

Source docs fetched 2026-12-16. ✅ = read in official docs; 🟡 = community/inferred; ❓ = must be confirmed by a spike.

## 1. Verified facts (design constraints)

### Runtime & limits ✅ (developer.atlassian.com/platform/forge/limits-invocation, limits-kvs-ce, limits-async-events, limits-scheduled-trigger)
- Timeouts: sync/UI resolver **25 s**; web trigger & Rovo action **55 s**; async queue consumer default 55 s, up to **900 s** via function `timeoutSeconds`; scheduled trigger same (1–900).
- Memory default 512 MB (128–1024 via `runtime.memoryMB`). Request payload 5 MB; **front-end `invoke` request 500 KB**, response 5 MB.
- Logs: **100 lines per runtime-minute per invocation, 200 KB** → keep logs terse.
- Per-invocation egress cap (non-Jira) 100/min; `requestJira` excluded from that cap. User-led invocations: 1,200/min/user; 7,000/min & 300/s per install.
- Static bundles: 5,000 files/bundle, 100 MB/resource, 50 resources.
- Runtimes: `nodejs24.x` (tutorial uses `nodejs24.x`, `memoryMB: 256`, `arm64`); Node 22.x/24.x for CLI. Forge CLI ≥ **13.3.0** for Rovo tutorials. Each CLI version supported 6 months.

### Storage (KVS) ✅
- Value ≤ **240 KiB**, key ≤ 500 chars, depth ≤ 31. Per install: 1,000 RPS; **4,000 reads/min & 4,000 writes/min** (10 KB units).
- `kvs.get` strictly consistent; **`kvs.query` eventually consistent**; single-key writes atomic. Query default page 10, max 100; key-only `beginsWith`; cursors must not be persisted.
- **Transactions exist**: `kvs.transact().set().delete().execute()` — ≤25 ops, each key once, 4 MB payload, atomic commit/rollback, counted as one write. TTL supported on `set` (SECONDS…DAYS).
- Conditional write: only a `keyPolicy` option on set/delete mentioned (default last-write-wins) ❓ (S4).
- Free tier per app/month: functions **200,000 GB-s**; **KVS reads 0.1 GB, writes 0.1 GB** (writes $1.09/GB over); logs 1 GB; SQL 1 h compute/100k req; LLM **0 free**. Usage in all environments counts. Rovo credits are billed to the *customer org*; developer pays Forge compute/storage used by Rovo-invoked actions.

### Async events ✅
- `@forge/events` Queue; push ≤ **50 events/request, 200 KB/request, 500 events/min/install**; delay ≤ 900 s; consumers up to 900 s; at-least-once, retention 24 h (up to 96 h platform errors); automatic backoff retries; app-level retry via `InvocationError` (`retryAfter` ≤ 900 s, `retryData` ≤ 4 KB, **max 4 app-level retries**); `concurrency {key, limit}` per push (scoped per install); job stats via `queue.getJob(id).getStats()`; **no documented ordering guarantee**.

### Scheduled triggers ✅
- Intervals `fiveMinute | hour | day | week`; ≤5 per app, ≤1 `fiveMinute`; **no retry on error; duplicates possible → idempotent**; no user principal (use `asApp`).

### Jira rate limits ✅ (developer.atlassian.com/cloud/jira/platform/rate-limiting)
- **Points quota per hour** (Global pool 65,000/h shared by all tenants for Tier 1; per-tenant tiers after review). GET issue = 1 base + 1/object; users/groups cost 2/object; writes 1. (Search cost ≈ 1+N is *inferred* 🟡.) Enforcement from 2026-03-02 (page ambiguous about current phase — treat as active).
- Burst limits per endpoint/method (default GET 100 rps paid / 25 free; changelog GET 200/50).
- 429 + `Retry-After` (seconds, minimum delay). Headers: `X-RateLimit-NearLimit`, `RateLimit-Reason` ∈ {`jira-quota-global-based`, `jira-quota-tenant-based`, `jira-burst-based`, `jira-per-issue-on-write`}. Quota exhaustion denies *all* requests until hourly reset. Backoff: exponential + jitter (0.7–1.3), start ~2 s, cap 30 s, 4 retries; retry only idempotent. Don't test rate limits against real tenants.
- Save quota: request only needed fields, paginate, batch.

### Jira modules & events ✅
- `jira:projectPage` (Custom UI via `resource`, `resolver.function`; context `extension.project.key`), `jira:issuePanel` (needs `icon`; `viewportSize` small|medium|large|xlarge for Custom UI; context `extension.issue.key`; `allowMultiple`; new issue view only), `jira:globalPage` (only one per app). **`jira:dashboardGadget` deprecated by 2027-05-17 → don't use.**
- `jira:workflowValidator` is **Preview**, config requires Custom UI and example uses `manage:jira-configuration` → **excluded (D-2)**.
- Product events `avi:jira:updated:issue` etc. exist (read:jira-work). **v1 does not use event triggers** (cost + complexity); incremental sync is poll-based.

### Custom UI ✅
- `resources: [{key (≤23 chars), path}]`; path dir must contain `index.html`. Template builds to `static/<app>/build`.
- `@forge/bridge`: `invoke`, `view` (`getContext`, `theme.enable`, `refresh`…), `requestJira`, `rovo`, `router`, `events`, `realtime`… Typed invoke pattern (official): shared `type Defs = { fn: (arg) => result }` + `makeInvoke<Defs>()`. `invoke` optional third arg `{rateLimitProperties:true}`.
- iframe sandbox: `allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-pointer-lock` — **no popups/top-navigation**. Feature policy: clipboard-write ✅ (so *Copy handoff note* works), fullscreen, etc.
- CSP: Atlassian blocks "unsafe" policies by default. Inline styles need `permissions.content.styles: ['unsafe-inline']` **which may make the app ineligible for Runs on Atlassian** → we avoid inline `<style>`/`style=""` markup; use extracted CSS files. (React `style={{}}` uses CSSOM, expected OK — S3.) No external fonts/CDNs → system font stack.
- Theming: call `await view.theme.enable()` before mount; dark mode via `data-color-mode="dark|light|auto"` on `<html>`; use CSS custom properties `var(--ds-surface-raised, #fff)` etc.
- Tunneling for Custom UI only on Chrome/Firefox.

### Rovo ✅ (manifest-reference/modules/rovo-agent|action|skill|mcp)
- `rovo:agent`: `key`, `name` (≤30), `prompt` (inline or resource path, CLI ≥10.6), `conversationStarters[]`, `actions[]`, `skills[]`, `description`, `icon`.
- `action`: `key`, `name`, `function` (or `endpoint`), `actionVerb` ∈ GET|CREATE|UPDATE|DELETE|TRIGGER (**automation runs only invoke GET**), `description` (agent uses it to decide when to call), `inputs{ name: {title,type: string|integer|number|boolean, required, description} }`. Handler receives `(payload, context)`: payload = input values (+ `context` with `cloudId`, `moduleKey`, `jira.{issueKey,projectKey…}`); **invoking user's accountId comes from `context`, not inputs** (LLM may hallucinate inputs). Return any string/JSON; docs say ≤5 MB but community: ~1 MB ok, ~1.1 MB → HTTP 500; Rovo gives up ≈20 s. Keep **< 50 KB**.
- `rovo:skill` (Preview): `source.dir` containing `SKILL.md` (frontmatter `name` 1–55 chars lowercase-hyphen **matching directory name**, `description` 1–1024, optional `allowed-tools` incl. every dependency tool), ≤500 lines body, dependencies are same-app actions only.
- `rovo:mcp` (Preview): one per app; `key`, `name` (≤30), `tools[]` (action keys, ≤50, key <64 chars). External clients: `https://mcp.atlassian.com/forge/<appId>` (UUID from `app.id`), OAuth 2.1, **disabled by default**; admin enables per site (Admin → Apps → Sites → Connected apps). App tools see only the installed workspace. For remote clients `asUser()` can fail without app consent → handle & document; `asApp()` fallback requires own permission filtering.
- **`app.rovo` metadata mandatory from 2027-01-05** for apps with `rovo:mcp`/`rovo:skill`: `tag` (≤8 chars), `description` (≤100), `keywords[]` (combined ≤50 chars). Tag prefixes skill names (`<tag>-<skill>`).
- Manifest budget: **200 KB hard, 150 KB working**; share one function across actions and dispatch on `context.moduleKey`.
- Rovo needs the Forge **demo site** (`forge site provision`: Jira+Confluence+JSM enterprise + Rovo, 90 days, one per developer). The *free dev site lacks Rovo chat*.

### CI/CD & distribution ✅
- Env vars `FORGE_EMAIL`, `FORGE_API_TOKEN` replace `forge login`; `--non-interactive`; pin major in CI (`@forge/cli@13`). Official guide shows Bitbucket Pipelines: `forge lint` → `forge deploy -e staging` → `forge install --upgrade --site X --product jira --non-interactive -e staging` → manual `forge deploy -e production`. No `forge test` command. `.forge/` must be gitignored. `forge settings set usage-analytics false` if desired.
- Install link: deploy to production → Developer console → app → Distribution → Distribution controls → Edit → **Sharing** (not "within organization") → copy link; installer must be site admin. **A `licensing`/Marketplace-submitted app cannot use the link.** Scope additions = major version → admin re-consent; `forge install --upgrade` on existing sites.
- `forge tunnel --local-storage` (EAP) provides local mock KVS for dev.

## 2. Unverified assumptions (each mapped to a spike)

| # | Assumption | Spike |
|---|-----------|-------|
| A1 | Forge compiles/bundles TypeScript under `src/` (community says yes with type-check; docs silent) | S1 |
| A2 | `POST /rest/api/3/search/jql` (nextPageToken) and `POST /rest/api/3/changelog/bulkfetch` shapes/limits as listed in §3 | S2 |
| A3 | Minimal classic scope set `read:jira-work` (+`storage:app`) suffices (author `accountType` appears in changelog/comment author objects) | S2 |
| A4 | Custom UI Vite build runs under CSP (no inline script; canvas OK; CSSOM styles OK; relative base) | S3 |
| A5 | `kvs.transact` + `keyPolicy` give enough atomicity for pointer publish & lease | S4 |
| A6 | A Rovo agent assigned in Jira is distinguishable via `accountType` (likely `app`) or configurable list | S5 |
| A7 | Rovo action/MCP dispatch by `context.moduleKey`; output size/time OK; `app.rovo` keys accepted | S6 |
| A8 | Production share-link installs on a *second* site w/o licensing, with read-only scopes | S7 |
| A9 | Jira point costs of search/bulkfetch/comments (calibrate `SYNC_POINT_BUDGET`) | S8 |
| A10 | Dev-only web trigger can be locked by env var secret and reached from CI | S9 |
| A11 | Forge app user can read the target project (permission scheme default) | S2/S8 |

## 3. Expected Jira API shapes (to be confirmed + recorded as fixtures in S2)

- **Search:** `POST /rest/api/3/search/jql` body `{ jql, fields:[…], maxResults, nextPageToken?, expand? }` → `{ issues:[{id,key,fields…}], nextPageToken? }`. Old `/rest/api/3/search` removed (2025). `reconcileIssues` param exists for read-after-write consistency ❓.
- **Bulk changelog:** `POST /rest/api/3/changelog/bulkfetch` body `{ issueIdsOrKeys:[≤1000], fieldIds?:[≤10], maxResults?, nextPageToken? }` → `{ issueChangeLogs:[{ issueId, changeHistories:[{ id, created, author:{accountId,accountType}, items:[{ field, fieldId, fieldtype, from, fromString, to, toString }] }] }], nextPageToken? }`. (Limits to confirm.)
- **Comments:** prefer `fields=comment` within the search call (returns comment container with `comments[]`, may be capped ❓); fallback `GET /rest/api/3/issue/{id}/comment?orderBy=created&maxResults=100`.
- **Statuses:** `GET /rest/api/3/status` (id, name, statusCategory.key ∈ new|indeterminate|done). **Fields:** `GET /rest/api/3/field` (id, name, custom, schema).
- **Permissions:** `GET /rest/api/3/mypermissions?projectKey=KEY&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS` (asUser) → `permissions.X.havePermission`.
- All calls via ``route`...` `` template (never string-concatenate paths).

## 4. Spikes (Milestone M0 — each ≤ 1–2 h; record outcome in `docs/adr/` as ADR-0001…)

> Run after the owner completes `! forge login` and `forge site provision`. Spike code lives in `spikes/` (not shipped; may be deleted later with owner's approval).

| ID | Question | Procedure | Pass criteria | Fallback / consequence |
|----|----------|-----------|---------------|------------------------|
| **S0** | Toolchain ready | `node -v` (24.x), `npm i -g @forge/cli@^13`, `forge --version ≥13.3`, `forge whoami`, `forge site provision`, `forge create` blank + `forge deploy` + `forge install --demo-site` | Hello-world deploys/installs on demo site | Owner fixes login/site; blocks everything else |
| **S1** | TypeScript strategy | A: `src/index.ts` (+nested folders, `strict`) handler `index.fn`; `forge deploy`; also `forge lint`. B: esbuild bundles `src/handlers/index.ts` → `src/forge-entry.js` (gitignored), handler `forge-entry.fn` | Deploy ok; sourcemaps/stack traces useful; no tsc errors from Forge; `forge lint` ok | Choose A if works w/o hacks; else B (default recommended for determinism). Record in ADR-0001; manifest handler names depend on it |
| **S2** | Jira API shapes & scopes | From a Forge function (asApp) call search/jql, bulkfetch, comment APIs, `/status`, `/field`, `/mypermissions` on seeded project; save **sanitised** JSON to `tests/fixtures/jira/*.json`; run `forge lint` to list required scopes | Shapes match §3 or fixtures updated; document actual limits (bulkfetch max ids; maxResults; fields=comment cap); minimal scope set known | Adjust zod schemas/adapters; if `read:jira-user` needed, add and note |
| **S3** | Custom UI under CSP | Vite+React+TS app, `base:'./'`, build to `static/ui/build`; test: `view.theme.enable()`, dark mode, `invoke` typed, canvas 2D draw, SVG, `requestAnimationFrame`, React `style` prop, clipboard-write, download via Blob, `prefers-reduced-motion` | Renders in Jira iframe on Chrome/Firefox/Safari; console free of CSP violations | If canvas blocked → SVG replay; if CSSOM styles blocked → class-only styling |
| **S4** | KVS semantics | Test: `transact` set pointer+manifest; TTL; `keyPolicy` values; 240 KiB limit with gzip+base64 payloads; concurrent double-set race; read-your-write on `get` after `set` across invocations | Atomic publish works; know whether CAS/`FAIL_IF_EXISTS` exists | If no CAS: lease = write-then-verify + idempotent design (already assumed); document |
| **S5** | Agent identity | Create Rovo agent in demo site, assign an issue to it; GET issue/changelog; inspect `assignee.accountType`, displayName | Rule found (e.g., `accountType==='app'` or name pattern) | Settings → "Agent account IDs" list (admin-maintained); also detect via `ISSUE_ASSIGNMENT` heuristics |
| **S6** | Rovo/MCP | Minimal agent + one GET action returning JSON via shared `rovo-router` function; check `context.moduleKey`, user accountId, `asUser` read; add `rovo:mcp` + `app.rovo`; enable external exposure; connect Claude Code `claude mcp add --transport http …` | Agent chat calls action; MCP lists tool; outputs under 50 KB | If `moduleKey` absent → one function per action (watch manifest size); if asUser fails remotely → document + aggregate-only tools under asApp with own permission check |
| **S7** | Distribution | Deploy production; Sharing link; install from a **second Atlassian account/site** | Installs w/o consent errors; scopes shown are read-only | Remove `licensing` key / re-create app if link disabled |
| **S8** | Jira cost calibration | Run sync over ≥300 seeded issues; read `X-RateLimit-*`/`Beta-RateLimit*` headers around calls; compute points/issue | Points/issue per call recorded; set `SYNC_POINT_BUDGET` | Reduce `LOOKBACK_DAYS`, skip comments in "fast mode" |
| **S9** | Dev-only web trigger | Add `webtrigger` module, secret in `forge variables set --encrypt -e development`; confirm it 404s when var missing (production); find URL via CLI for CI | CI can call it | Fallback e2e: UI-driven Playwright against standalone harness + API-level tests with in-process Forge fakes only |

**Gate:** M0 passes when S0–S4 pass and S5–S9 are either passed or have recorded fallbacks. Update this file's tables with outcomes.

## 5. Manifest skeleton (illustrative — finalize after S1/S6; keep < 150 KB)

```yaml
modules:
  jira:projectPage:
    - key: hindsight-project-page
      title: Hindsight
      resource: ui
      resolver: { function: ui-resolver }
      # layout: native (default)
  jira:issuePanel:
    - key: hindsight-guard-panel
      title: Hindsight Guard
      icon: resource:ui;icons/guard.svg     # verify icon syntax in S3
      resource: ui
      resolver: { function: ui-resolver }
      viewportSize: medium
  rovo:agent:
    - key: hindsight-agent
      name: Hindsight
      description: Finds where work loses context at handoffs and briefs you before one.
      prompt: resource:agent-prompt;prompts/agent.md   # CLI >= 10.6
      conversationStarters: [ ... ]
      actions: [get-handoff-brief, find-leaky-handoffs, explain-handoff-edge, get-handoff-trend]
      skills: [handoff-review]
  rovo:skill:
    - key: handoff-review
      source: { dir: skills/handoff-review }
      dependencies: { tools: [get-handoff-brief, explain-handoff-edge] }
  rovo:mcp:
    - key: hindsight-mcp
      name: Hindsight handoff tools
      tools: [get-handoff-brief, find-leaky-handoffs, explain-handoff-edge, get-handoff-trend]
  action:
    - key: get-handoff-brief
      name: Get handoff brief
      function: rovo-router
      actionVerb: GET
      description: Returns what is usually missing when this Jira work item moves to its next stage, based on this site's history.
      inputs:
        issueKey: { title: Issue key, type: string, required: true, description: "Jira issue key like PROJ-123" }
    # … find-leaky-handoffs(projectKey, limit), explain-handoff-edge(projectKey, edgeId), get-handoff-trend(projectKey, edgeId?, weeks?)
  scheduledTrigger:
    - key: daily-sync
      function: scheduled-sync
      interval: day
    - key: hourly-watchdog          # resumes paused runs, frees stuck leases (plan/05 §3.5)
      function: watchdog
      interval: hour
  webtrigger:            # DEV ONLY behaviour gated by env secret (S9)
    - key: e2e-hooks
      function: e2e-webtrigger
  function:
    - { key: ui-resolver,     handler: index.uiResolver }        # handler prefix depends on S1
    - { key: rovo-router,     handler: index.rovoRouter }
    - { key: sync-consumer,   handler: index.syncConsumer, timeoutSeconds: 300 }
    - { key: scheduled-sync,  handler: index.scheduledSync, timeoutSeconds: 120 }
    - { key: watchdog,        handler: index.watchdog,      timeoutSeconds: 120 }
    - { key: e2e-webtrigger,  handler: index.e2eWebtrigger }
resources:
  - { key: ui, path: static/ui/build }
permissions:
  scopes: [read:jira-work, storage:app]       # confirm minimal set in S2; NO write scopes
app:
  runtime: { name: nodejs24.x, memoryMB: 512, architecture: arm64 }
  id: ari:cloud:ecosystem::app/<generated-by-forge-register>
  rovo: { tag: hsight, description: "Find and fix context loss at work handoffs", keywords: [handoff, context, agents] }
```
*Notes:* queue consumer registered via `@forge/events` queue key mapped to `sync-consumer` function (verify module key in docs: `consumer` module). Keep one resolver function for all UI definitions (smaller manifest). Do NOT add `permissions.external` or `content.styles unsafe-inline`.
