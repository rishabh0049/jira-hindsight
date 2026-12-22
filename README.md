# Hindsight

> **Hindsight, at the moment you need it.** Hindsight shows where Jira tickets lose important details when they move to the next stage, and warns you before that move.

A read-only **Atlassian Forge** app for Jira (TypeScript, React) built for Atlassian Codegeist 2026. A **handoff** is that stage-to-stage move, for example Design → Dev or Dev → QA. Hindsight reads the history Jira already keeps — bounced tickets, reopens, "can you clarify?" comments, scope edits, reassignment churn, blocked flags — and turns it into an explainable **Context Loss Index** per handoff, a **learned checklist** of what usually goes missing, a **Guard** panel on the issue before the next move, and **Rovo + MCP tools** that brief AI agents.

![Harness walkthrough: overview, edge drawer, trends, Guard](docs/assets/demo.gif)

|                                 Light                                  |                                 Dark                                 |
| :--------------------------------------------------------------------: | :------------------------------------------------------------------: |
|  ![Overview with the flow map, light](docs/assets/overview-light.png)  |  ![Overview with the flow map, dark](docs/assets/overview-dark.png)  |
|        ![Guard issue panel, light](docs/assets/guard-light.png)        |        ![Guard issue panel, dark](docs/assets/guard-dark.png)        |
| ![Trends and observational proof, light](docs/assets/trends-light.png) | ![Trends and observational proof, dark](docs/assets/trends-dark.png) |
|           ![Settings, light](docs/assets/settings-light.png)           |           ![Settings, dark](docs/assets/settings-dark.png)           |

_Screenshots and the GIF are rendered from the UI test harness (mock bridge, fixture data) — not from a live Jira site._

## Why

Every team loses context when work crosses a boundary: design→dev, dev→QA, support→engineering, human→**AI agent**. The evidence is in Jira, but nobody measures _where_ it happens or intervenes _when it matters_. Process-mining tools show flow; readiness checkers score one ticket in isolation. Hindsight learns **which missing information at which handoff** predicts loss.

## What it does

1. **Context Loss Index** per handoff edge (e.g. Define → Build) from six objective signals — sent back, reopened, clarification asked, scope changed, reassigned, flagged blocked — with Wilson 95% confidence intervals, `n` always shown, and per-ticket evidence.
2. **Learned checklist** per edge: which fields, when absent, raise loss (two-proportion z-test, Benjamini–Hochberg FDR control, minimum support, minimum effect). Falls back to a clearly-labelled **Baseline** list when there is too little data.
3. **Guard** issue panel: risk tier, what's missing, what usually goes wrong, and a copyable **handoff note** — built only from structured facts, never from ticket text.
4. **Rovo agent + MCP tools** (`get-handoff-brief`, `find-leaky-handoffs`, `explain-handoff-edge`, `get-handoff-trend`) so agents are briefed before they start. See [`docs/mcp.md`](docs/mcp.md).
5. **Trends & proof**: weekly loss rates and a Guard-exposed vs not comparison — honestly labelled _association, not causation_.
6. **Replay**: animated handoffs (step mode under `prefers-reduced-motion`).

**Trust by construction:** deterministic (no LLM), read-only (`read:jira-work`, `storage:app` only), no external egress, no ticket text or people's account ids persisted (only the AI agent ids an admin enters), no per-person metrics.

**Demo video (3 minutes):** <https://youtu.be/7fZp-96nt_E>

## Documentation

| Read this                                                                                      | To learn                                                                       |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [User guide](docs/user-guide.md)                                                               | **start here**: every tab, the Guard panel, settings and what the numbers mean |
| [Rovo & MCP](docs/mcp.md)                                                                      | asking Hindsight from Rovo or Claude Code                                      |
| [Algorithms](docs/algorithms.md)                                                               | exact scoring and statistics                                                   |
| [Architecture](docs/architecture.md) · [ADRs](docs/adr/README.md)                              | how it is built and why                                                        |
| [Security](docs/security.md) · [Accessibility](docs/accessibility.md)                          | data, threats, WCAG status                                                     |
| [Testing](docs/testing.md) · [Operations](docs/operations.md)                                  | verifying, running and releasing                                               |
| [Submission](docs/submission.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) | project                                                                        |

## Try it

- **Sample data:** open the app → toggle **Show sample data** for the full analytics instantly (deterministic, clearly bannered, never mixed with live data).
- **Live:** install from the [Hindsight install link](https://developer.atlassian.com/console/install/be384949-b477-4ee8-94b3-fdc5e218c9ae?signature=AYABeBFFISD4eqyZh6Hl5xQNVlwAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBQfXg1d%2FeK1ZR2hNBHn2qIAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDF1IZhIqLPO1UW6C5QIBEIA77rN7tUJrJ9vOQ7K%2Fq97qeUCerMoaSTtDa7bStINErQDmrzt3E%2FVxcjvmV%2FhFbxyaEz%2FrHI9wFXnMjCgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgENcxGqnt%2FeYJ2XgxYe3NHuAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMBgblo5hZvVkNLZ1eAgEQgDtqYAppa2LlQoRGh1Qs2vQ9BbHcpW2hlchHOtef4lOUpIsQacv4yrOxL29Xe8JigyrgR%2BEb4cUWxutmdwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAWi7n6KbaZZN9l8gzSw9U4YAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAz9gx65aSgNnj%2FAXDACARCAOwkMhgJ%2BNxBOeuhruQgoepjy97sx1y1h%2Ff2BdFBLIaIGVF%2FAVJk5dKc51CcLJ7VfJDTmOZld8waC8JEPAgAAAAAMAAAQAAAAAAAAAAAAAAAAAAdIvLwPgLtMQ%2F35%2FZP8YBf%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIExQOpOMYIxa7FEzBCXhrOfc3a5V9eY5s7bac2ipFS5uVEUXFYXpxu%2B%2BqRGkHjq6YhOZ7HsbTieV52Ppn7nP8nfiw%3D&product=jira) as a Jira site admin. Then open any project → **Hindsight**, or enable a project in **Settings** and click **Sync now**. Privacy policy: [Hindsight Privacy Policy](https://docs.google.com/document/d/e/2PACX-1vSNU4MFQZnB7L_ev8DY6b0og7UuRIB90_cvvdgzzjH4kboAVkJNUwC3fjab0-d2JbFDTuChrN9Nkqx2/pub).
- **Locally:** clone this repo, then `npm ci && npm --prefix static/ui ci && npm run verify`.
- **Submission draft:** Devpost text and 3-minute demo script with measured numbers only: [`docs/submission.md`](docs/submission.md).

## How it works

```mermaid
flowchart LR
  subgraph Forge["Hindsight (Runs on Atlassian)"]
    UI[Custom UI<br/>project page + issue panel] --> RES[ui-resolver]
    RR[rovo-router]
    SYNC[sync pipeline<br/>scheduler + queue consumer]
    KVS[(Forge KVS<br/>versioned blocks + manifest)]
  end
  U[User in Jira] --> UI
  RES --> KVS
  RES -- asUser --> J[Jira REST]
  R[Rovo / MCP clients] --> RR --> KVS
  RR -- asUser --> J
  SYNC -- asApp --> J
  SYNC --> KVS
```

Hexagonal TypeScript: `core` (pure domain) ← `app` (use-cases over ports) ← `adapters`/`handlers`, enforced in CI by dependency-cruiser. Full details in [`docs/architecture.md`](docs/architecture.md); maths in [`docs/algorithms.md`](docs/algorithms.md); decisions in the [ADR index](docs/adr/README.md).

## Engineering highlights

| Concern                    | What was built                                                                                                                                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Snapshot isolation**     | Immutable copy-on-write blocks + a single atomic manifest flip; readers see snapshot N or N+1, never a mix ([ADR-0004](docs/adr/0004-copy-on-write-snapshots.md)).                                          |
| **No-CAS store, real CAS** | Forge KVS `transact` has no conditional writes, so settings versioning, the sync lease and the per-seq publish claim are built on TTL'd `setIfAbsent` ([ADR-0014](docs/adr/0014-cas-via-set-if-absent.md)). |
| **At-least-once pipeline** | Idempotent chunk handlers (tiny completion markers), deadline-aware continuation chains, per-project concurrency bulkhead, push waves under the 500 events/min limit, poison-chunk handling.                |
| **Rate-limit aware**       | Backoff + jitter honouring `Retry-After`, circuit breaker, Jira-points budget, quota pause/resume with the lease extended across the pause.                                                                 |
| **Deterministic stats**    | Wilson, z-test (series + continued-fraction `erfc`), BH-FDR, Newcombe — golden and property tested.                                                                                                         |
| **Fault injection**        | One test per failure-matrix row (FT-01…FT-18) on in-memory fakes of KVS/queue/Jira with the platform's real limits; found 6 real bugs in the pipeline during development.                                   |
| **Privacy**                | Free text measured in memory and discarded; an invariant test scans every output, the full storage dump and all logs for injected strings and account ids.                                                  |
| **Accessibility**          | WCAG 2.2 AA target: keyboard-operable flow map with a table twin, drawer focus trap, reduced motion, forced-colours patterns, axe in light & dark (jsdom and real browsers).                                |
| **Supply chain**           | Lockfiles, `npm audit` gate, OSV, Dependabot, actions pinned by SHA, CycloneDX SBOM, gitleaks, scope-allowlist and CSP checks in CI.                                                                        |

### Measured numbers

Produced by `npm run bench:report` (Node 24.24.0 · linux x64 · 12 vCPU · 12th Gen Intel Core i5-12450H · 10 GB RAM) and the test runs — nothing here is hand-typed.

| Measurement                         |        Measured (median) |                   Budget |
| ----------------------------------- | -----------------------: | -----------------------: |
| Core compute, 10k issues            |                508.06 ms |                 1,500 ms |
| Core compute, 50k issues            |              2,545.12 ms |                 8,000 ms |
| Aggregation, 250k instances         |                414.14 ms |                 3,000 ms |
| Encoded size                        |       11.94 B / instance |                        — |
| Largest storage shard at 25k issues |                 33,768 B |                204,800 B |
| Finalize heap delta, 25k issues     |                170.73 MB |                   256 MB |
| Sync under a 429 burst (600 issues) | 58 Jira calls (25 × 429) | bounded — no retry storm |

| Verification (`npm run verify`, Node 24.24.0)      | Result                                                                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Backend tests (unit, integration, fault, security) | 1,957 passing in 99 files; 97.77% lines · 91.43% branches · 96.00% statements                                      |
| Performance budgets                                | 14 passing, run alone so CPU contention cannot flake them                                                          |
| UI tests (React, axe in light + dark)              | 489 passing in 31 files; 97.86% lines                                                                              |
| Browser e2e (Playwright)                           | 103 passing on Chromium + Firefox (3 layout-shift specs Chromium-only); WebKit binary installed, host libs missing |
| Mutation score, `src/core` (Stryker)               | 91.17% (2,355 of 2,583 mutants killed or timed out; gate ≥ 80%)                                                    |
| UI bundle (gzip)                                   | 186.5 kB JS (budget 250 kB) · 9.04 kB CSS (budget 30 kB)                                                           |
| Production dependency audit                        | 0 vulnerabilities                                                                                                  |

## Rovo & MCP

```bash
claude mcp add --transport http hindsight https://mcp.atlassian.com/forge/be384949-b477-4ee8-94b3-fdc5e218c9ae
```

Sample prompts: _"What's likely to be missing if I move PROJ-123 forward?"_, _"Which handoff loses the most context?"_, _"Brief me before I assign this to an AI agent."_ Setup and limits: [`docs/mcp.md`](docs/mcp.md).

## Development

```bash
git clone https://github.com/rishabh0049/jira-hindsight.git
cd jira-hindsight
nvm use            # Node 24
npm ci && npm --prefix static/ui ci
npm run verify     # typecheck · lint · layering · tests+coverage · perf · UI tests · build · checks · audit
```

No `.env` file is required for local verify. Live Jira e2e is optional and skipped unless you export the variables in [`docs/testing.md`](docs/testing.md#live-end-to-end). Forge deploy and install stay owner steps.

| Script                                       | Purpose                                                  |
| -------------------------------------------- | -------------------------------------------------------- |
| `npm run coverage`                           | Backend unit/integration/fault/security + coverage gates |
| `npm run test:perf` / `npm run bench:report` | Performance budgets / generated benchmark report         |
| `npm run test:mutation`                      | Stryker on `src/core` (nightly gate ≥ 80%)               |
| `npm run test:e2e:ui`                        | Playwright against the UI harness                        |
| `npm run test:e2e:live`                      | Live Jira API e2e (skipped without env vars)             |
| `npm run check`                              | Manifest size, scope allowlist, CSP scan, Forge schema   |

See [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`docs/testing.md`](docs/testing.md).

## Security & privacy

Read-only, no egress, no LLM, no free text or personal data persisted, permission-checked reads, strict input validation, CSP-clean UI. Threat model and data inventory: [`docs/security.md`](docs/security.md) · [`SECURITY.md`](SECURITY.md).

## Limitations & roadmap

- Clarification detection is a `?`/lexicon heuristic (English by default, pluggable lexicon).
- Windows use wall-clock time (business-hours calendars are future work).
- Live-verified on two Jira Cloud sites (install, sync, Guard panel, project page, Rovo agent with its skill and tools). Not yet verified live: the external MCP-client path, Safari, and a project with a large real history. See the [live verification status](docs/operations.md#live-verification-status).
- Rovo features need a Jira site where Rovo is enabled (the Jira analytics, Guard and sample data work without it).
- Next: business-hours windows, Confluence/Bitbucket signals, Teamwork Graph team mapping, Marketplace listing.

## License

[MIT](LICENSE). Built for the Atlassian Codegeist 2026 hackathon.
