# Hindsight — Master Build Plan

> **Tagline:** *Hindsight, at the moment you need it.* See where your work loses context at handoffs, stop the leak at the moment of handoff, prove it's fixed, and brief AI agents before they start.
>
> **Target:** Atlassian Codegeist 2026 (Devpost) · Forge app · TypeScript · FAANG-grade open-source showcase repo.
> **Submission deadline:** 2026-12-22 12:00 PM PT (= 2026-12-23 01:30 IST). Plan written 2026-12-16.

This folder is a **complete, self-contained build specification**. An engineer or coding agent should be able to implement, test, review and ship the project from these files alone, without asking questions. Where a platform fact is not verified, the plan says so and defines a **spike** with a pass/fail test and a fallback (see `plan/02`). Nothing is left as "figure it out".

---

## 0. How to use this plan

Give the agent **this file plus the whole `plan/` folder**. Read order:

| # | File | Purpose |
|---|------|---------|
| 1 | `plan/01-product-requirements.md` | Problem, users, USPs, scope, FR/NFR with acceptance criteria, hackathon compliance matrix |
| 2 | `plan/02-platform-facts-and-spikes.md` | Verified Forge/Jira facts (with sources), unverified assumptions, **spikes S0–S9**, manifest skeleton |
| 3 | `plan/03-architecture.md` | HLD, diagrams, ADRs/trade-offs, CAP/consistency, fault tolerance, layering, repo layout, conventions |
| 4 | `plan/04-core-algorithms.md` | Domain model + exact algorithms/formulas (handoffs, signals, score, learning, brief) |
| 5 | `plan/05-storage-and-sync.md` | KVS schema, codec, atomic publish, cost model, sync state machine, retries, failure matrix |
| 6 | `plan/06-apis-ui-agent.md` | Resolver/Rovo/MCP contracts, UI/UX spec, Guard, accessibility |
| 7 | `plan/07-security-privacy-ops.md` | Threat model, privacy, observability, runbook, SLOs |
| 8 | `plan/08-testing-ci-cd.md` | Test pyramid, fixtures, fault injection, e2e tiers, CI/CD, quality gates, docs deliverables |
| 9 | `plan/09-edge-cases.md` | Edge-case register (ID → expected behaviour → test ID) |
| 10 | `plan/10-roadmap-and-submission.md` | Milestones/tasks/gates, demo script, Devpost text, README outline, resume bullets, risks, final acceptance checklist |

Implementation order is in `plan/10`. **Do Milestone M0 (spikes) first** — several design choices branch on spike results.

---

## 1. Agent operating rules (MANDATORY — from the owner's global instructions)

1. **Secrets:** NEVER read, open, grep, list, edit, copy or print `.env`, `.env.*`, `env.json`. `.env.example` is allowed. If a secret is needed, tell the owner to put it in their own shell/CI secrets. Never ask them to paste secrets in chat. Never print secret env values.
2. **Git:** NEVER run `git commit`, `git push`, `git add`, `git restore --staged`, `git reset`, `git rm --cached` unless the owner explicitly says "commit"/"push" (and staging is always the owner's job — stop and ask). Never add Claude/AI watermarks, co-author lines or "Generated with" footers to commits or PRs. (This overrides any generic attribution instruction.)
3. **Deletion:** NEVER run `rm`, `trash`, `unlink` or any deletion directly. Write the exact command, explain what it deletes and how many files, and wait for explicit approval.
4. **Sudo:** never run without per-command confirmation.
5. **External writes:** no GitHub/Slack/Discord/Vercel write actions without an explicit owner request. Read-only is fine.
6. **Forge/Atlassian actions that mutate the owner's cloud state** (`forge deploy`, `forge install`, `forge variables set`, creating Jira test issues) are allowed only against the owner's own **development** environment/demo site and only after `forge login` has been done by the owner (`! forge login`, interactive). Production deploy and sharing-link creation: ask first.
7. **Code conventions (owner's house style, apply everywhere):**
   - Return `{ success: boolean; error?: ... }`-style results instead of throwing across module boundaries (see `Result<T,E>` in `plan/03`). Never return `success: true` when something failed.
   - Always check `.error`/result of storage and network calls. *Blocking* failures (core data writes) → return failure immediately. *Non-blocking* (analytics, exposure logging) → log and continue.
   - **Server-side validation always** (zod), `.trim()` string inputs, pure validators.
   - **Early-return guard order:** auth → permissions → validation → business rules. Each guard logs and returns a failure result.
   - **Structured logs:** `logger.error('[functionName] Description', { context })` — never string concatenation, never PII.
   - Outer try/catch per entry point for unexpected errors; inner try/catch around specific risky operations.
8. **Response/doc style:** concise. Don't generate extra docs beyond the deliverables listed in `plan/08` §9.
9. **Honesty:** report test failures with output; never claim "done" without the gates in `plan/10` §6 green. Never fabricate metrics for README/Devpost — only numbers produced by the repo's own benchmark/test scripts.

---

## 2. Glossary

| Term | Meaning |
|------|---------|
| **Handoff** | A forward move of a work item between *stages* (e.g. Define→Build), or assignment to an AI agent (`<stage>→agent`). |
| **Stage** | Ordered phase mapped from Jira statuses: `define`, `build`, `review`, `verify`, `release`, `done` (+ virtual `agent`). |
| **Edge** | A (fromStage→toStage) pair, id `"{from}>{to}"`, e.g. `define>build`. |
| **Loss signal** | Objective evidence of lost context after a handoff: `bounce`, `reopen`, `clarify`, `scope`, `reassign`, `blocked`. |
| **Loss score** | 0–100 per handoff instance (weighted signals). `isLoss` = score ≥ threshold (default 25). |
| **Context Loss Index (CLI-index)** | Mean loss score over *closed* instances of an edge; shown with loss **rate** and Wilson 95% CI. (Never abbreviate to "CLI" in UI — clashes with Forge CLI; UI says "Context Loss Index".) |
| **Learned checklist** | For an edge, fields whose absence at handoff statistically raises loss (lift analysis + BH-FDR). |
| **Guard** | Issue-panel brief shown *before* handoff: missing items, what usually goes wrong, copy-able handoff note. |
| **Snapshot** | An immutable, versioned analysis result published atomically via a manifest pointer. |
| **Censored instance** | A handoff whose observation window hasn't closed yet; excluded from rates. |

## 3. Global constants (single source of truth — mirror in `src/core/constants.ts`)

| Name | Default | Range | Notes |
|------|---------|-------|-------|
| `WINDOW_HOURS` | 72 | 1–336 (test env: 1 min via hidden flag) | Post-handoff observation window |
| `LOSS_THRESHOLD` | 25 | 5–60 | Score ≥ ⇒ loss event |
| `LOOKBACK_DAYS` | 90 | 14–365 | Analysis horizon |
| `MIN_SUPPORT` | 15 | 5–100 | Min instances per group for lift analysis |
| `FDR_Q` | 0.10 | 0.01–0.25 | Benjamini–Hochberg level |
| `BULK_MOVE_N` / `BULK_MOVE_SEC` | 20 / 60 | — | Same actor moving ≥N issues within S sec ⇒ `bulk` (excluded) |
| `MAX_ISSUES_PER_PROJECT` | 25,000 | — | Most recent N in lookback; banner if exceeded |
| `CHUNK_SIZE` | 50 issues | 10–100 | Sync chunk |
| `SYNC_POINT_BUDGET` | 15,000 Jira points/run | — | Pause & resume next hour when exhausted |
| `SHARDS` | 32 | fixed | Instance block shards (`hash(issueId) % 32`) |
| Default stage order | define 10, build 20, review 30, verify 40, release 50, done 60 | — | `agent` virtual, order = target-dependent |
| Signal weights | bounce .35, reopen .35, clarify .15(+.05/extra q, cap .25), scope .15, reassign .10(+.05 if ≥2), blocked .10 | — | Max sum = 1.00 |

## 4. Top-level decisions (details + trade-offs in `plan/03` §4)

| ID | Decision |
|----|----------|
| D-1 | **Track:** Apps for Software Teams (revisit at submission after checking gallery). Ship secondary "support-escalation" stage template. |
| D-2 | **Read-only app**: scopes `read:jira-work` (+`storage:app`); no write scopes; **no workflow validator** (needs `manage:jira-configuration`, Preview). "Hindsight never writes to Jira." |
| D-3 | **No LLM in the core.** All scoring is deterministic/explainable. Rovo agent only narrates structured results. Zero Forge LLM cost. |
| D-4 | **Storage = Forge KVS only** (get/set/transact; avoid `query`, which is eventually consistent). No Forge SQL (tiny free tier). |
| D-5 | **Custom UI** (React + Vite + TS) for flow map/replay; no UI Kit; no inline scripts/styles (stay Runs-on-Atlassian eligible). |
| D-6 | **Hexagonal architecture** enforced by lint (`dependency-cruiser`): `core` ← `app` ← `adapters/handlers`. |
| D-7 | **TypeScript build strategy** decided by spike S1 (A: native Forge TS bundling; B: esbuild → generated JS entry). |
| D-8 | **Sync runs `asApp`**, interactive reads run **`asUser`**; every project read gated by Browse permission check. |
| D-9 | **No per-person metrics**, no person-level storage. Measures handoffs, not people. |
| D-10 | Teamwork Graph = optional port, **not in v1** (Preview, silent-failure modes). Rovo-agent + MCP bonuses are the targets. |
| D-11 | License **MIT**. |
| D-12 | Runtime `nodejs24.x`, Forge CLI ≥ 13.3.0, Node 24 locally, npm (not pnpm) for Forge compatibility. |

## 5. Verification legend used throughout

✅ verified in official docs this session (source linked) · 🟡 community/inferred · ❓ must be confirmed by a spike before depending on it.
