# Security and privacy

Reporting a vulnerability: see [`SECURITY.md`](../SECURITY.md). This page is the threat model, data inventory and an honest list of what is not verified.

## Posture

| Property                  | As built                                                                                                | Enforced by                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Read-only                 | scopes exactly `read:jira-work`, `storage:app`; no write scope                                          | `npm run check:scopes`, `tests/integration/manifest.test.ts` |
| No egress                 | no `permissions.external`, no `remotes`, no `licensing`, no dynamic web trigger on the default manifest | `check:scopes`, ADR-0017                                     |
| CSP-clean UI              | no inline script/style, no `eval`, no external URLs                                                     | `npm run check:csp`                                          |
| No LLM                    | scoring is deterministic; Rovo only narrates structured results                                         | ADR-0002                                                     |
| Identity                  | caller from Forge `context.accountId` only, never from payloads                                         | `tests/security/access-control.test.ts`                      |
| Per-request authorisation | Browse (and Administer for commands) via `asUser` `mypermissions`                                       | `app/security/permissions.ts`, `queries/common.ts`           |
| Input validation          | zod on every input; resolvers reject unknown keys, Rovo/MCP inputs strip them                           | `shared/schemas.ts`                                          |

## STRIDE

| Threat                                   | Vector                                                           | Mitigation                                                                                                                                               | Tests                                                                                                                                      |
| ---------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Spoofing                                 | forged `accountId` in a resolver or LLM-authored action input    | identity only from runtime context; unknown keys rejected (resolvers) or stripped (Rovo/MCP)                                                             | SEC-01: `tests/security/access-control.test.ts`; `tests/integration/api/rovo.test.ts`, `resolvers.guard.test.ts`, `handlers.test.ts`       |
| Tampering                                | modified settings, run, manifest, blocks                         | zod parse on every read (`CORRUPT_BLOCK`), crc32 before gunzip, immutable versioned keys, settings CAS                                                   | SEC-02: `access-control.test.ts`; `tests/unit/core/codec/corruption.test.ts`; FT-13 in `tests/fault/ft10-18.test.ts`                       |
| Repudiation                              | admin changes or purges                                          | structured log with project and action only (no accountId, no text)                                                                                      | SEC-03: `access-control.test.ts`                                                                                                           |
| Information disclosure, cross-project    | user without Browse reads analytics, examples, briefs, Rovo data | `asUser` permission check per request; example ids resolved `asUser`; FORBIDDEN hides existence                                                          | SEC-04: `access-control.test.ts`; SEC-05: `tests/integration/api/queries.test.ts`                                                          |
| Information disclosure, prompt injection | ticket text steers Rovo/MCP client                               | outputs hold numbers, enums, keys, fixed labels only; note is a fixed template; prompt says results are data; read-only tools                            | SEC-06: `tests/security/no-free-text.test.ts`, `tests/unit/core/guard/note.test.ts`, `tests/unit/core/changelog/normalize.privacy.test.ts` |
| Information disclosure, logs             | text or PII in logs                                              | logger drops non-primitive values, truncates strings                                                                                                     | SEC-07: `no-free-text.test.ts`, `tests/unit/adapters/clock-logger.test.ts`, `tests/integration/sync/scenarios.test.ts`                     |
| Denial of service                        | spam sync, huge projects, quota exhaustion                       | lease, `ALREADY_RUNNING`, per-user token bucket on UI and Rovo/MCP (30 burst, 10/s), 25k cap, point budget, circuit breaker, bulkhead                    | FT-05, FT-07, FT-08, FT-15 in `tests/fault/`; `tests/unit/app/lease.test.ts`; `tests/integration/api/handlers.test.ts`                     |
| Elevation of privilege                   | non-admin enables, syncs, purges; webtrigger abuse               | admin = `ADMINISTER_PROJECTS`; `purgeData` needs literal `DELETE`; webtrigger 404 without `E2E_TOKEN`, constant-time compare                             | SEC-08, SEC-09: `tests/security/webtrigger.test.ts`                                                                                        |
| XSS                                      | keys or labels rendered in UI                                    | React escaping, no `dangerouslySetInnerHTML`, validated key regexes                                                                                      | SEC-10: `tests/security/ui-sandbox.test.ts`, `static/ui/src/security/hostile.test.tsx`, `tests/e2e/ui/hostile.spec.ts`                     |
| Sandbox misuse                           | iframe messaging                                                 | no custom `postMessage`, no `window.open`, no top navigation                                                                                             | SEC-11: `tests/security/ui-sandbox.test.ts`                                                                                                |
| Supply chain                             | malicious dependency                                             | lockfiles, `npm audit --omit=dev` on root and UI, OSV in nightly, Dependabot, actions pinned by SHA, CycloneDX SBOM, `prosemirror-view` override ≥1.42.3 | `ci.yml`, `nightly.yml`                                                                                                                    |
| Secret leakage                           | tokens in repo or CI                                             | gitleaks job; secrets only in GitHub Secrets and encrypted Forge variables                                                                               | `ci.yml`                                                                                                                                   |

## Data inventory (as built)

| Data                                                                                                        | Stored | Where                         | Retention                                      | Personal                                                                                  |
| ----------------------------------------------------------------------------------------------------------- | ------ | ----------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Numeric issue id, timestamp (ms), edge, signal flags, score, question and reassign counts, feature bitmasks | yes    | `blk:` blocks                 | until lookback ends or purge                   | no                                                                                        |
| Example issue ids (at most 10 per edge)                                                                     | yes    | `gd:`, `agg:`                 | until next snapshot                            | no (keys resolved `asUser`)                                                               |
| Summaries, descriptions, comments                                                                           | never  | in memory during a chunk only | none                                           |                                                                                           |
| accountIds, names                                                                                           | never  | tokens only                   |                                                |                                                                                           |
| HMAC tokens `bk` = HMAC(salt, actor, 60 s bucket), 16 hex chars                                             | yes    | `chunk:` records              | 7 days TTL, stripped before publication        | pseudonymous                                                                              |
| Install salt                                                                                                | yes    | `salt`                        | until uninstall (not removed by project purge) | secret                                                                                    |
| Guard exposure: issue id, first-seen time, edge (no user)                                                   | yes    | `exp:{id}`                    | 120 days                                       | no                                                                                        |
| First Guard exposure per project                                                                            | yes    | `gi:{PK}`                     | until purge                                    | no                                                                                        |
| Settings, including admin-entered agent accountIds                                                          | yes    | `cfg:p:{PK}`                  | until purge                                    | agent accounts only; returned to project admins only; UI tells admins not to enter people |
| Run records, error codes, counts                                                                            | yes    | `run:`, `runs:`               | 30 days / ring of 10                           | no                                                                                        |

Principles: data minimisation, no per-person analytics (ADR-0012), purge on demand (`purgeData`), no sub-processors, nothing leaves Forge.

## Marketplace "Privacy and Security" summary (draft)

Hindsight reads work-item history (status changes, assignee changes, field edits, comment metadata) from the Jira projects an admin enables, using read-only permissions. It computes counts and rates and stores only numeric aggregates in Forge-hosted storage in your installation. Ticket text, comments and people's identities are measured in memory and not stored; short-lived pseudonymous tokens (7 days) are used to ignore a person's own comments and to detect bulk board clean-ups and are never published. No data is sent outside Atlassian, no third-party service or AI model is used. Every view checks the viewer's Jira permissions. Admins can delete all stored data of a project at any time. Hindsight measures handoffs, not people.

## Prompt-injection stance

Tool outputs contain no ticket free text, names or URLs; handoff notes are fixed templates; inputs from the model are untrusted and validated field by field (unknown keys are stripped); tools are read-only (GET) so a hijacked agent cannot change Jira; the agent prompt tells the model to treat tool results as data. Residual: the model can still be misled by its own conversation context; Hindsight cannot prevent that.

## Scope allowlist

`read:jira-work`, `storage:app`. Adding any scope needs an ADR, `check:scopes --allow`, a CHANGELOG major bump and admin re-consent ([operations.md](operations.md#scope-change-and-re-consent)).

## Residual risks and unverified assumptions

| #   | Item                                                                                                                  | Status                                         |
| --- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| R1  | `FAIL_IF_EXISTS` semantics (expired-but-unswept keys, error code)                                                     | **unverified (S4)**; `KVS_RULES` guesses       |
| R2  | Real Jira point costs                                                                                                 | **unverified (S8)**; estimates only            |
| R3  | Esbuild bundle accepted by Forge (strategy B)                                                                         | **unverified (S1)**                            |
| R4  | Jira response shapes, minimal scopes, `key` on every bean, `accountType` in changelog                                 | fixtures only (S2)                             |
| R5  | Custom UI renders under Atlassian CSP, light/dark tokens, clipboard                                                   | **unverified (S3)**                            |
| R6  | Rovo `context.moduleKey`, remote MCP `asUser` consent, output limits                                                  | **unverified (S6)**; fallback inference exists |
| R7  | Agent identity (`accountType: app`)                                                                                   | **unverified (S5)**; admin list as fallback    |
| R8  | Share-link install on a second site                                                                                   | **unverified (S7)**                            |
| R9  | Dev web trigger reachable from CI, 404 when variable absent                                                           | **unverified (S9)**                            |
| R10 | `purgeData` does not delete `exp:{issueId}` keys (cannot enumerate) or `feed:` keys; they expire by TTL (120 d / 7 d) | known                                          |
| R11 | `salt` survives project purge; uninstall data removal is a platform behaviour not tested here                         | known                                          |
| R12 | Guard depends on `cat:{runId}` with 7-day TTL; without a successful sync for 7 days briefs become `partial`           | known                                          |
| R13 | Rate limiter is per cold-start instance only                                                                          | known                                          |
| R14 | Observational "proof" can be confounded by self-selection                                                             | by design, labelled                            |
