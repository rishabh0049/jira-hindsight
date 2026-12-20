# Submission package

Filled from `plan/10` §§3, 4 and 7. Every number below was measured in this repository on 2026-12-19 (Node 24.24.0). Live Forge, the demo video, and Devpost itself remain owner steps.

## Devpost

**Title:** Hindsight — find where work loses context and stop the leak at the handoff

**Tagline:** Hindsight, at the moment you need it.

**Inspiration:** When a Jira ticket moves to the next stage — design→dev, dev→QA, support→eng, human→AI agent — important details often get lost. Jira already records the evidence.

**What it does:** (1) Context Loss Index per handoff from Jira history (bounce, reopen, clarification, scope churn, reassignment, blocked) with Wilson CIs; (2) learns what's missing at each handoff (lift analysis, Benjamini–Hochberg FDR); (3) Guard issue panel briefs you before handing off, with a copyable handoff note; (4) Rovo agent + MCP tools brief AI agents; (5) trends & observational proof; (6) replay animation.

**How we built it:** Forge (Custom UI React/TS; `jira:projectPage`, `jira:issuePanel`, `rovo:agent`, `rovo:skill`, `rovo:mcp`, queues + scheduled triggers), hexagonal TypeScript, copy-on-write versioned KVS snapshots with atomic publish, idempotent chunked sync with rate-limit-aware retries.

**Technology requirement:** Forge app integrating Jira and Rovo (agent + MCP).

**Challenges:** Jira rate-limit points quotas; Forge KVS write budget; no official Forge test tooling (built ports/fakes/fault injection); reconstructing issue state at handoff time from changelog. Dynamic web triggers make an app ineligible for Runs on Atlassian, so the live e2e hook lives only on `manifest.e2e.yml` (ADR-0017).

**Accomplishments:** deterministic, explainable, read-only, no egress, no LLM. Measured: 1,951 backend tests, 97.77% line coverage, 91.17% Stryker mutation score on `src/core`, 490 UI tests, 103 Playwright Chromium+Firefox passes, UI bundle 186.5 kB gzip JS, core compute 508.06 ms at 10k issues and 2,545.12 ms at 50k issues.

**What's next:** business-hours windows, Confluence/Bitbucket signals, Teamwork Graph team mapping, Marketplace listing.

**Built with:** Forge, TypeScript, React, Vite, Rovo, MCP, Vitest, Playwright, fast-check.

**Testing instructions for judges:** 1) Install via link (site admin). 2) Open any project → **Hindsight** (left sidebar _Apps_). 3) Toggle **Sample data** to see full analytics instantly. 4) Open any issue → **Hindsight Guard** panel (works on live data; shows Baseline if little history — click "Preview with sample"). 5) Rovo chat → select **Hindsight** agent → try the 4 starters. 6) Optional: Settings → enable project → Sync now (live). Requires no setup; read-only; no data leaves Atlassian.

**Category:** Apps for Software Teams (re-check the gallery before submitting). **Bonus:** Best Agents (Rovo) and Best app with Atlassian MCP — `rovo:agent` + 4 actions + `rovo:skill`; `rovo:mcp` exposing the same tools.

Install link: https://developer.atlassian.com/console/install/be384949-b477-4ee8-94b3-fdc5e218c9ae?signature=AYABeBFFISD4eqyZh6Hl5xQNVlwAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBQfXg1d%2FeK1ZR2hNBHn2qIAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDF1IZhIqLPO1UW6C5QIBEIA77rN7tUJrJ9vOQ7K%2Fq97qeUCerMoaSTtDa7bStINErQDmrzt3E%2FVxcjvmV%2FhFbxyaEz%2FrHI9wFXnMjCgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgENcxGqnt%2FeYJ2XgxYe3NHuAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMBgblo5hZvVkNLZ1eAgEQgDtqYAppa2LlQoRGh1Qs2vQ9BbHcpW2hlchHOtef4lOUpIsQacv4yrOxL29Xe8JigyrgR%2BEb4cUWxutmdwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAWi7n6KbaZZN9l8gzSw9U4YAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAz9gx65aSgNnj%2FAXDACARCAOwkMhgJ%2BNxBOeuhruQgoepjy97sx1y1h%2Ff2BdFBLIaIGVF%2FAVJk5dKc51CcLJ7VfJDTmOZld8waC8JEPAgAAAAAMAAAQAAAAAAAAAAAAAAAAAAdIvLwPgLtMQ%2F35%2FZP8YBf%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIExQOpOMYIxa7FEzBCXhrOfc3a5V9eY5s7bac2ipFS5uVEUXFYXpxu%2B%2BqRGkHjq6YhOZ7HsbTieV52Ppn7nP8nfiw%3D&product=jira

## Demo video script (target 3:00)

Use sample-data mode for statistical views and say so. Live Guard/Rovo only after the owner deploys. 1080p, captions, no secrets on screen.

| Time      | Visual                                  | Narration                                                                                                                                                                                                        |
| --------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:15 | Title card, then a Jira board           | Every team loses context at handoffs. Nobody measures where — until now. This is Hindsight.                                                                                                                      |
| 0:15–0:50 | Overview flow map and hotspots          | Hindsight reads the history Jira already keeps — bounces, reopens, clarification questions, scope edits — and computes a Context Loss Index for every handoff. No LLM guessing, every number shows its evidence. |
| 0:50–1:20 | Define → Build drawer                   | It learns what usually goes missing at each handoff, with proper statistics — controlling the false-discovery rate. On the harness fixture, Acceptance criteria missing is 52% vs 19% (n=25/84).                 |
| 1:20–1:55 | Guard panel, copy handoff note          | Right at the moment of handoff, Guard shows what's likely missing and gives you a handoff note.                                                                                                                  |
| 1:55–2:20 | Rovo, then an MCP client                | AI agents are the leakiest handoff. Hindsight briefs your agents — in Rovo, or any MCP client.                                                                                                                   |
| 2:20–2:40 | Trends / proof and replay               | Weekly loss rates with confidence intervals, labelled association, not causation.                                                                                                                                |
| 2:40–3:00 | Architecture: read-only, no LLM, no PII | Read-only. No data leaves Atlassian. Deterministic: 1,951 backend tests, 91.17% mutation score on the core. Hindsight — at the moment you need it.                                                               |

## Resume bullets

- Built **Hindsight**, a Forge/TypeScript app for the Atlassian Codegeist 2026 hackathon that measures where teams lose context at work handoffs from Jira history and briefs users and AI agents (Rovo + MCP) at handoff time; deterministic, read-only, no external egress.
- Designed a snapshot-isolated storage layer on Forge KVS (copy-on-write blocks, atomic manifest flip) and, because KVS has no compare-and-swap, built locks/version checks from TTL'd `setIfAbsent`; idempotent, rate-limit-aware queue pipeline validated by an 18-scenario fault-injection suite plus a randomised chaos test.
- Implemented explainable statistics (Wilson intervals, z-tests, Benjamini–Hochberg FDR) with golden and property tests; 1,951 backend tests, 97.77% line coverage, 91.17% Stryker mutation score on the core.
- Shipped an accessible React Custom UI (flow map, replay, trends) with 490 UI tests, Playwright on Chromium + Firefox, axe checks in light/dark, a 186.5 kB gzip JS bundle, and Forge's own manifest validator in CI.
