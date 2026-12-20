# 10 — Roadmap, Review Gates & Submission Package

> Timeline is flexible per owner ("build in 1 day properly"), but the **hard deadline is 2026-12-22 12:00 PM PT**. Plan for submission **by 2026-12-21** (Devpost often lags near deadline). Work is ordered so a *working, demoable core* exists early and polish follows.

## 1. Milestones (each ends with a gate; do not start the next until green)

| M | Name | Tasks (IDs) | Exit gate |
|---|------|------------|-----------|
| **M0** | Foundations & spikes | T0.1 owner: `! forge login`, `forge site provision`; T0.2 scaffold repo (§ layout), tooling, CI skeleton; T0.3 run spikes **S0–S9** (`plan/02`), record results as ADRs, update fixtures; T0.4 decide S1 strategy | Spike table updated; ADR-0001 (TS strategy) written; hello-world deployed/installed on demo site; fixtures recorded |
| **M1** | Core domain | T1.1 types/zod/Result; T1.2 stage mapper; T1.3 normaliser + ADF/clarify; T1.4 reconstruction; T1.5 detect+bulk; T1.6 signals/window/score; T1.7 stats (Wilson, z, erfc, BH); T1.8 aggregation, checklist, trends, proof; T1.9 guard brief/risk/note; T1.10 codec; T1.11 sample generator | All `04` goldens + properties green; core coverage ≥95/90; mutation ≥ 75% (initial); perf bench baseline recorded; layering lint clean |
| **M2** | Ports, fakes & app services | T2.1 ports; T2.2 InMemoryStorage/Queue/FakeJira/FakeClock; T2.3 settings svc; T2.4 permissions/validate; T2.5 orchestrator/discover/chunk/finalize/publish/GC; T2.6 retry/budget/lease/watchdog; T2.7 queries (overview/edge/trends/replay/brief) | Integration + fault suite FT-01..18 green; differential test (sync == core) green; convergence/incremental properties green |
| **M3** | Forge adapters & handlers | T3.1 jiraClient (`route`, asApp/asUser, AbortSignal, header parsing → error taxonomy); T3.2 kvsStorage (incl. transact, TTL); T3.3 queue adapter (`@forge/events`, concurrency, InvocationError); T3.4 handlers (uiResolver, syncConsumer, scheduledSync, rovoRouter, e2eWebtrigger); T3.5 manifest; T3.6 contract tests vs fixtures | `forge lint` clean; manifest tests green; deploy to dev; **live API e2e** (seed→sync→assert) green; cost/points meter calibrated (S8) |
| **M4** | UI | T4.1 Vite/React/TS scaffold + CSP-safe build; T4.2 bridge client + typed `Defs`; T4.3 theme/tokens; T4.4 Overview + flow map + table; T4.5 Edge drawer; T4.6 Settings + Operations; T4.7 Trends + Proof + export; T4.8 Replay; T4.9 Guard panel; T4.10 state catalog + messages; T4.11 a11y pass | Component+axe tests green; harness e2e green on 3 browsers; CSP check/size budget green; manual in-Jira check on demo site (light/dark) |
| **M5** | Rovo & MCP | T5.1 prompt, skill, actions; T5.2 router + validation + size caps; T5.3 `app.rovo`; T5.4 MCP enablement docs; T5.5 injection/no-free-text tests; T5.6 manual Rovo script run & MCP client test | Rovo chat answers 4 conversation starters correctly on sample + live data; MCP tools listed/called from external client; SEC-06 green |
| **M6** | Hardening | T6.1 mutation to ≥80%; T6.2 perf & capacity tests; T6.3 security review pass (STRIDE table vs tests); T6.4 edge-case register sweep (every row has passing test); T6.5 a11y manual SR check; T6.6 error-copy review; T6.7 dependency/SBOM/audit | `npm run verify` fully green; nightly suite green twice |
| **M7** | Docs & assets | T7.1 README; T7.2 architecture/algorithms/security/ops/testing/MCP docs; T7.3 ADRs; T7.4 screenshots (light/dark), architecture diagram, GIFs; T7.5 CONTRIBUTING/SECURITY/CHANGELOG/templates | Docs checklist (`08` §9) complete; links valid (lychee) ; README numbers from `bench:report` |
| **M8** | Ship | T8.1 production deploy; T8.2 Developer console → Distribution → **Sharing** → copy link; T8.3 install on **second account/site** (S7) and run guided demo; T8.4 record video; T8.5 Devpost submission; T8.6 final re-read of official rules page | Install link verified by fresh admin; video public; Devpost saved; confirmation screenshot |
| **M9** | Post-submit polish (optional) | Marketplace listing prep (separate artifact; **not** with the judging link app), v1.1 backlog | — |

## 2. Review gates (each milestone PR-sized review; reviewer checklist)
1. Requirement traceability: every FR/NFR touched has a test ID and passes.
2. Layering respected; no `any`; no Forge imports in `core/app`.
3. Error handling: every `Result` checked; no swallowed errors; logs structured/PII-free.
4. Security: scopes unchanged vs allowlist; new inputs validated; no free text in outputs/logs.
5. Edge-case register updated for any new behaviour.
6. Docs/ADR updated for any decision change.
7. `npm run verify` green; CI green on a clean clone.
**Final review:** reviewer re-runs `verify` + live e2e from scratch, installs the production link from a different account, and walks the demo script exactly.

## 3. Demo video script (target 3:00; YouTube public; captions)
| Time | Visual | Narration (draft) |
|------|--------|-------------------|
| 0:00–0:15 | Black → text "Where does your work lose context?"; Jira board with bounced ticket | "Every team loses context at handoffs. Nobody measures where — until now. This is Hindsight." |
| 0:15–0:50 | Project page → Overview flow map glowing at Define→Build and →Agent; hotspot list | "Hindsight reads the history Jira already keeps — bounces, reopens, clarification questions, scope edits — and computes a Context Loss Index for every handoff. No LLM guessing, every number shows its evidence." |
| 0:50–1:20 | Click Define→Build → drawer: signals, learned checklist "Acceptance criteria missing → 52% vs 19% (n=38/112)" | "It learns what usually goes missing at each handoff, with proper statistics — controlling the false-discovery rate." |
| 1:20–1:55 | Open an issue → Guard panel: High risk, missing items, Copy handoff note | "Right at the moment of handoff, Guard shows what's likely missing and gives you a handoff note." |
| 1:55–2:20 | Rovo chat: "Brief me before I assign PROJ-12 to an AI agent" → answer with evidence; then Claude via MCP | "AI agents are the leakiest handoff. Hindsight briefs your agents — in Rovo, or any MCP client." |
| 2:20–2:40 | Trends/Proof + Replay animation | "And it proves the effect: handoffs where the checklist was seen lose less context — with confidence intervals, honestly labelled as association." |
| 2:40–3:00 | Architecture glance: Runs on Atlassian, read-only, no LLM, no PII; tests badge | "Read-only. No data leaves Atlassian. Deterministic, tested end to end. Hindsight — at the moment you need it." |
Recording notes: use **sample data mode** for statistical views (state it) and live data for the Guard/Rovo moments; 1080p; no secrets/tokens on screen; captions; pre-warm Rovo.

## 4. Devpost description (draft; fill numbers from bench/tests only)
**Title:** Hindsight — find where work loses context and stop the leak at the handoff
**Tagline:** Hindsight, at the moment you need it.
**Inspiration:** Handoffs (design→dev, dev→QA, support→eng, human→AI agent) silently lose context. Jira already records the evidence.
**What it does:** (1) Context Loss Index per handoff from Jira history (bounce, reopen, clarification, scope churn, reassignment, blocked) with Wilson CIs; (2) learns what's missing at each handoff (lift analysis, Benjamini–Hochberg FDR); (3) Guard issue panel briefs you before handing off, with a copyable handoff note; (4) Rovo agent + MCP tools brief AI agents; (5) trends & observational proof; (6) replay animation.
**How we built it:** Forge (Custom UI React/TS; `jira:projectPage`, `jira:issuePanel`, `rovo:agent`, `rovo:skill`, `rovo:mcp`, queues + scheduled triggers), hexagonal TypeScript, copy-on-write versioned KVS snapshots with atomic publish, idempotent chunked sync with rate-limit-aware retries.
**Technology requirement:** Forge app integrating Jira and Rovo (agent + MCP).
**Challenges:** Jira rate-limit points quotas; Forge KVS write budget; no official Forge test tooling (built ports/fakes/fault injection); reconstructing issue state at handoff time from changelog.
**Accomplishments:** deterministic, explainable, read-only, no egress, no LLM cost; N tests / mutation score X% / a11y clean (from CI numbers).
**What's next:** business-hours windows, Confluence/Bitbucket signals, Teamwork Graph team mapping, Marketplace listing.
**Built with:** Forge, TypeScript, React, Vite, Rovo, MCP, Vitest, Playwright, fast-check.
**Testing instructions for judges (put in Devpost "testing" field):** 1) Install via link (site admin). 2) Open any project → **Hindsight** (left sidebar *Apps*). 3) Toggle **Sample data** to see full analytics instantly. 4) Open any issue → **Hindsight Guard** panel (works on live data; shows Baseline if little history — click "Preview with sample" ). 5) Rovo chat → select **Hindsight** agent → try the 4 starters. 6) Optional: Settings → enable project → Sync now (live). Requires no setup; read-only; no data leaves Atlassian.
**Category:** Apps for Software Teams (decision D-1; re-check gallery before submitting). **Bonus selections:** Best Agents (Rovo), Best app with Atlassian MCP — state qualifying features explicitly: `rovo:agent` + 4 actions + `rovo:skill`; `rovo:mcp` exposing the same tools.

## 5. Judging-criteria mapping (reported equal weights: implementation, design, impact, innovation, presentation)
| Criterion | Evidence we put forward |
|-----------|-------------------------|
| Technical implementation | Hexagonal TS core; snapshot-isolated versioned storage; idempotent queue pipeline; fault-injection suite; mutation-tested stats; spikes-validated platform use |
| Design | Custom flow map/replay, token-themed light/dark, WCAG 2.2 AA, state catalog, copy |
| Potential impact | Universal pain; measurable; agent-era relevance; read-only/no-egress adoptability; exportable stats |
| Innovation/originality | First *context-loss* metric + learned handoff checklist + agent briefs; honest observational proof; deterministic (no LLM) |
| Presentation | 3-minute story arc, sample-data reliability, README with architecture + benchmarks, tests badge |

## 6. README outline (showcase; GitHub pin)
1. Hero: logo/wordmark, tagline, badges (CI, coverage, mutation score, license, Forge, TS), 20-second GIF.
2. **Why** (problem in 5 lines) · **What it does** (4 screenshots light/dark).
3. **Try it in 2 minutes** (install link / `forge` steps; sample data).
4. **How it works** — architecture diagram, data flow, key algorithms (links to docs).
5. **Engineering highlights** (table): snapshot isolation & atomic publish; idempotent at-least-once pipeline; rate-limit-aware sync; deterministic stats with goldens; fault injection; mutation testing; a11y; cost model; security posture. Numbers come from `npm run bench:report`.
6. Rovo & MCP usage (copy-paste prompts, `claude mcp add` snippet).
7. Development (`npm ci`, `npm run verify`, scripts table, test tiers).
8. Design decisions (ADR index) · Security & privacy · Limitations & roadmap.
9. Credits/license (MIT), hackathon note.

## 7. Resume bullets (use only after numbers exist; replace X/Y with measured values)
- Built **Hindsight**, a Forge/TypeScript app (Atlassian Codegeist 2026) that quantifies where teams lose context at work handoffs from Jira history and briefs users and AI agents at handoff time; deterministic, read-only, no external egress.
- Designed a **snapshot-isolated storage layer** (copy-on-write versioned blocks + atomic manifest publish) and an **idempotent, rate-limit-aware queue pipeline** with deadline-aware requeue; verified with an 18-scenario fault-injection suite.
- Implemented explainable statistics (Wilson CIs, two-proportion z-tests, Benjamini–Hochberg FDR) with golden/property tests; core coverage X%, mutation score Y%.
- Delivered an accessible (WCAG 2.2 AA) Custom UI (flow map, replay) plus Rovo agent and MCP tools; CI with live Jira e2e, SBOM, audit gates.

## 8. Risk register & fallbacks
| Risk | Likelihood | Impact | Mitigation / fallback |
|------|-----------|--------|----------------------|
| Forge TS bundling quirks | M | M | S1 decides; Strategy B esbuild entry |
| Jira API shapes/limits differ from expectation | M | H | S2 fixtures + zod contract tests; adapters isolate |
| Jira points quota (global pool) throttles sync | M | M | Budgeted runs, pause/resume, "fast mode" without comments, small lookback default for first sync (30 d option) |
| KVS write/read free-tier overrun | L | M | Cost model, compression, incremental publish, `ifSeq` caching, usage meter |
| Rovo/MCP Preview changes | M | M | Core UI independent of Rovo; `app.rovo` added; pin CLI; manual script |
| Judge site has little history ⇒ Guard shows Baseline | H | M | Sample mode + "Preview with sample"; seeded demo issues script for owner's own site; clear copy |
| Custom UI CSP blocks canvas/styles | L | M | S3; SVG fallback; class-only styling |
| Agent identity detection fails | M | L | Configurable agent account list |
| Competitor overlap (process mining, handoff readiness) | M | M | Differentiate: context-loss metric + learned checklist + agent briefs + proof; emphasise rigor |
| Time pressure | M | H | M0–M3 produce demoable core; M4 UI early cut = Overview+Guard; Replay/Trends cuttable last (feature flags) |
| Unverified rules (Devpost 403) | M | H | Owner re-reads rules page before submit; compliance matrix in `01` |

## 9. Cut-line (if time forces scope reduction, drop in this order)
1) Replay 2) Export 3) Proof card 4) MCP docs polish 5) Mutation threshold to 70% 6) Weekly full-sync automation. **Never cut:** core correctness, fault suite, permissions, a11y basics, sample mode, install-link verification, README/video.

## 10. Final acceptance checklist (tick all before submit)
- [ ] `npm ci && npm run verify` green on clean clone (Node 24)
- [ ] Live e2e green against dev site; second sync idempotent; incremental correct
- [ ] `forge lint` clean; scopes = allowlist; manifest < 150 KB; no `licensing`; no `permissions.external`
- [ ] Production deployed; **Sharing** link installs on a different account/site; scopes shown read-only
- [ ] Sample mode works with no setup; guard panel works on a fresh issue; Rovo starters answer; MCP tool list visible externally
- [ ] axe clean in light/dark; keyboard-only walkthrough done; reduced-motion verified
- [ ] No free text/PII in storage dump or logs (SEC tests)
- [ ] README numbers generated by scripts; screenshots/GIFs current
- [ ] Video public on YouTube (<5 min, captions); Devpost fields complete (category, bonus qualifying features, testing instructions, install link)
- [ ] Official Devpost rules re-read (judging, eligibility, AI-use clause, IP/open-source terms) — owner
- [ ] Owner-only: commit/push, tag release, GitHub pin, resume update
