# 07 — Security, Privacy, Observability & Operations

## 1. Security posture (summary)
Read-only Forge app, no external egress, no secrets of customers, no LLM, no free text persisted, least-privilege scopes, permission checks on every read, strict input validation, CSP-clean UI. Target: eligible for **Runs on Atlassian**.

**Scope allowlist (CI-enforced, `scripts/check-scopes.ts`):** exactly `read:jira-work`, `storage:app` (+ `read:jira-user` only if S2 proves necessary, with ADR). Any other scope, `permissions.external`, or `content.*unsafe*` fails CI.

## 2. Threat model (STRIDE)

| Threat | Vector | Mitigation | Test |
|--------|--------|-----------|------|
| **S**poofing | Forged accountId in resolver/action inputs | accountId only from Forge `context`; never from payload; LLM-supplied inputs treated as untrusted | SEC-01 |
| **T**ampering | Modified stored settings/blocks | zod parse on every read; block checksum; `CORRUPT_BLOCK` handling; settings optimistic version | SEC-02, FT-13 |
| **R**epudiation | Admin purges/changes settings | Structured log line with `runId/projectKey/actionType` (no PII), settings `version` history last 5 | SEC-03 |
| **I**nformation disclosure (cross-project) | User without Browse reads analytics/examples | Browse check via `asUser` per request; examples fetched `asUser`; aggregates never embed summaries | SEC-04, SEC-05 |
| **I**nformation disclosure (prompt injection) | Malicious ticket text steers Rovo/MCP client | Tool outputs contain **no ticket free text/usernames** (numbers, enums, keys, fixed labels only); prompt tells model results are data; read-only tools; invariant I-1 tested with injection fixtures | SEC-06 |
| **I**nformation disclosure (logs) | PII/text in logs | Logger allowlist of fields; lint rule bans logging `fields`, `comment`, `description` objects; tested | SEC-07 |
| **D**enial of service | Spam `startSync`, huge projects, rate-limit exhaustion | Lease + `ALREADY_RUNNING`; per-user resolver throttle (in-memory token bucket + platform limits); `MAX_ISSUES_PER_PROJECT`; points budget; circuit breaker | FT-05/07/08 |
| **E**levation of privilege | Non-admin enabling/purging; webtrigger abuse | Admin check via `ADMINISTER_PROJECTS` for mutations; e2e webtrigger gated by dev-only secret, constant-time compare, 404 otherwise | SEC-08, SEC-09 |
| XSS | Issue keys/labels rendered in UI | React escaping; no `dangerouslySetInnerHTML`; links built from validated key regex; ESLint rule `react/no-danger` error | SEC-10 |
| Supply chain | Malicious dependency | lockfile; `npm audit --omit=dev` + OSV scan; Dependabot; pinned GitHub Actions by SHA; minimal deps; SBOM | CI |
| Secret leakage | Tokens in repo/CI logs | gitleaks in CI; secrets only via GitHub Secrets; Forge vars encrypted; never printed | CI |
| Sandbox escape | Iframe misuse | No `postMessage` handlers besides bridge; no `window.open`; no top navigation | SEC-11 |

## 3. Privacy & data inventory

| Data | Stored? | Where | Retention | Personal? |
|------|---------|-------|-----------|-----------|
| Issue id/key (numeric id in blocks; keys only in digests ≤5 examples/edge) | Yes | KVS | until purge/lookback | No (business identifier) |
| Timestamps, edge, flags, score, feature bitmasks | Yes | KVS blocks | lookback | No |
| Summaries, descriptions, comments text | **Never** | — (processed in memory, discarded) | — | — |
| accountIds / names | **Never persisted.** Transient HMAC tokens (8-byte, per-install salt) exist only in `chunk:*` records, **TTL 7 days, removed from published blocks at finalize** | KVS (chunks) | 7 d | Pseudonymous, minimised |
| Guard exposure `exp:{issueId}` | Yes (issue id + timestamp, no user) | KVS | 120 d | No |
| Settings (incl. admin-entered `agentAccountIds`) | Yes | KVS | until purge | accountIds of agents only (not people) — warn in UI not to enter humans |
Design principles: data minimisation, purpose limitation, no profiling of individuals (D-9), purge on demand, Forge-managed encryption at rest/in transit, per-install isolation. `docs/security.md` includes a privacy summary suitable for Marketplace "Privacy & Security" tab and states: no egress, no sub-processors.

## 4. Observability

**Log format** (JSON via `console.*`; Forge limits: 100 lines/runtime-minute/invocation, 200 KB): `logger.info('[sync.chunk] processed', {runId, n, issues, instances, pointsEst, ms})`. Rules: one line per chunk/run/resolver call; error logs include `code`, `retryable`, `attempt`, **no PII/free text**; debug level disabled in production unless `LOG_LEVEL=debug` variable. Correlation id = `runId` (sync) or Forge `context`-derived invocation id.

**Metrics** (emitted as periodic summary log lines + stored in run record): runs by status, duration, issues/s, chunks dead, points used (est.), 429 counts by reason, KVS bytes written/read (est.), snapshot age. `docs/operations.md` explains how to compute from `forge logs`.

**SLOs (documented; measured in tests/bench where possible):**
| SLO | Target |
|-----|--------|
| Snapshot freshness | ≤ 26 h at p95 for enabled projects (daily + watchdog) |
| Sync success | ≥ 99% runs complete (excluding project-inaccessible) in synthetic faults suite |
| UI load | p95 < 1.5 s (cached) |
| Guard | p95 < 1 s |
| Correctness | 0 partial-snapshot reads (property/fault tests) |

## 5. Runbook (`docs/operations.md`)
| Symptom | Likely cause | Action |
|---------|--------------|--------|
| Overview shows "Not synced" | Project not enabled/first run pending | Enable → Sync now; check Operations panel |
| Coverage < 100% | Dead chunks/403 issues | Operations → errors; ensure app user can browse project (add "Hindsight" app user to a project role) |
| "Paused — Jira rate limit" | Quota 429 | Resumes automatically after top of hour; reduce lookback/disable comments in settings |
| Stale > 24 h | Scheduler not running/lease stuck | Sync now; watchdog frees stuck lease after 30 min |
| `STORAGE_LIMIT` | >25k issues or large instances | Reduce lookback; issue-type filter |
| Rovo agent missing | Rovo not enabled/admin controls | Check site Rovo; enable agent; MCP external tools toggle |
| Guard says "Baseline" | <MIN_SUPPORT instances at edge | Expected; improves after more history |
| Sample banner won't go away | Sample mode on | Toggle off |
Incident basics: rollback = `forge deploy` previous tagged commit to development, verify, then production; data schema is versioned (full resync recovers any snapshot problem).

## 6. Release & rollout safety
Dev → staging → production environments; `forge lint` and full test gate before each deploy; production deploy only from tagged commit by owner (manual approval step in workflow); scope changes require major version note in CHANGELOG + admin re-consent warning in README.

## 7. Compliance notes
- Honour Atlassian Acceptable Use Policy for agents; agent description/prompt avoid claims beyond statistics.
- Teamwork Graph not used; no data leaves Atlassian ⇒ simple security questionnaire answers (document in `docs/security.md`).
- Accessibility conformance statement (VPAT-lite) in `docs/accessibility.md`.
