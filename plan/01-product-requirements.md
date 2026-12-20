# 01 — Product Requirements

## 1. Problem

Every team loses context when work crosses a boundary: design→dev, dev→QA, support→engineering, human→AI agent. The symptoms are visible in Jira's own history — bounced tickets, reopens, "can you clarify?" comments, scope edits after start, reassignment churn, blocked flags — yet nobody *measures* where it happens or *intervenes* at the moment it matters. Process-mining tools show flow and cycle time; readiness checkers score one ticket in isolation; neither learns *which missing information at which handoff* predicts loss.

AI agents make this worse: work assigned to an agent is the leakiest handoff of all (no hallway conversation to fill gaps), and Atlassian is shipping Agents in Jira (GA, Team '26).

## 2. Users & jobs-to-be-done

| Persona | Job | Hindsight answer |
|---------|-----|------------------|
| Engineering/Delivery manager | "Where does our process leak and is it getting better?" | Flow map + Context Loss Index + trends + before/after proof |
| IC about to hand off (dev/QA/support) | "Am I handing over everything the next person needs?" | Guard panel: learned checklist + copyable handoff note |
| Jira admin / process owner | "Which handoff should we fix first, and with what?" | Ranked hotspots with evidence & examples; exportable stats |
| AI-agent operator / Rovo user | "Brief my agent before it starts." | Rovo agent + MCP tool `get-handoff-brief` |
| Skeptical exec | "Is this surveillance?" | No per-person metrics, no free text stored, read-only app |

## 3. Unique selling points (the pitch)

1. **A new, explainable metric** — Context Loss Index per handoff, with confidence intervals and per-ticket evidence.
2. **Acts at the right moment** — Guard shows what *usually goes missing at this exact handoff*, learned from your own history (with FDR-controlled statistics, not vibes).
3. **Proves the result** — weekly trend + guard-exposed vs. not (association, clearly labelled, with n and CI).
4. **Agent-native** — briefs for AI agents via Rovo agent and MCP tools; `→agent` handoffs are first-class.
5. **Trust by construction** — deterministic (no LLM), read-only, no external egress, no PII, no free text persisted; every score shows its evidence.

*Elevator pitch:* "We measure where your company loses context, stop the leak at the moment of handoff, prove it's fixed, and brief your AI agents before they start."

## 4. Scope

**In (v1):** Jira Cloud (Jira Software + JSM projects), per-project analysis; project page (Custom UI), issue panel (Guard), Rovo agent + 4 actions + skill, MCP tools, sample-data mode, settings, export, purge.
**Out (v1):** writing to Jira (comments/transitions), workflow validators, Confluence/Bitbucket signals, Teamwork Graph, per-person analytics, business-hours calendars, non-English lexicons beyond pluggable hook, Marketplace listing, cross-project rollups (global page).

## 5. Functional requirements (each has acceptance criteria → test IDs in `plan/08`)

| ID | Requirement | Acceptance criteria |
|----|-------------|---------------------|
| FR-01 | **Project enablement & stage mapping.** Default status→stage mapping by status-category + name rules; editable per project; unmapped statuses reported. | Given a project with statuses {To Do, In Progress, Code Review, QA, Done}, defaults map to define/build/review/verify/done. Unmapped statuses appear in Settings with count and fall back to category (To Do→define, In Progress→build, Done→done). |
| FR-02 | **Sync.** Full (lookback) + incremental sync; manual "Sync now" + daily scheduled; resumable; shows progress & coverage %. | Killing the process mid-run and re-delivering events converges to the same snapshot as an uninterrupted run (byte-identical aggregate). Coverage% = analyzed/eligible issues. |
| FR-03 | **Handoff detection.** Forward stage transitions and assignment-to-agent produce handoff instances; backward moves don't; creation in a later stage isn't a handoff; bulk moves excluded. | Fixtures F-HO-* in `plan/08`. |
| FR-04 | **Loss signals** (bounce, reopen, clarify, scope, reassign, blocked) detected within window, truncated at next forward handoff; unclosed windows are *censored*. | Property + fixture tests; pending instances never counted in rates. |
| FR-05 | **Scoring & index.** Loss score per instance; per-edge loss rate (Wilson 95% CI), mean score, volume, trend; hotspot rank = volume × mean score. | Hand-computed golden cases match to 1e-9. |
| FR-06 | **Learned checklist.** For each edge: features whose absence raises loss; two-proportion z-test, min support, BH-FDR; baseline checklist fallback labelled "Baseline". | On the synthetic dataset, planted effects (e.g., missing acceptance criteria on `define>build`) are recovered with RR within ±25% of planted value; no spurious items at FDR 0.10 on a null dataset (≤ expected false-discovery rate over 200 seeded runs). |
| FR-07 | **Flow map** of stages with edges sized by volume and colored by loss; accessible table alternative. | Axe: 0 violations; keyboard-navigable; color not sole carrier (numeric labels + pattern). |
| FR-08 | **Edge detail**: signal breakdown, learned checklist with evidence text ("52% vs 19%, n=38/112"), up to 5 example issues (permission-filtered, keys only unless user-fetched). | Example list never contains issues the viewing user can't browse. |
| FR-09 | **Trends & proof**: weekly loss rate per edge; guard-exposed vs not comparison with CI and "association, not causation" label. | Hidden when n<MIN_SUPPORT per arm with explanatory empty state. |
| FR-10 | **Replay**: animated handoffs over a time range; scrubber; play/pause/speed; reduced-motion → step mode. | `prefers-reduced-motion` disables animation; keyboard operable. |
| FR-11 | **Guard issue panel**: next-edge brief, risk tier, missing items ranked by lift, "what usually goes wrong", similar past losses, **Copy handoff note**. | p95 < 1 s; ≤3 Jira calls; partial brief on timeout rather than error. |
| FR-12 | **Rovo agent** `hindsight-agent` + actions `get-handoff-brief`, `find-leaky-handoffs`, `explain-handoff-edge`, `get-handoff-trend`; skill `handoff-review`. | Actions GET-only; outputs ≤ 50 KB JSON, **no ticket free text**; invalid/hallucinated inputs return structured errors. |
| FR-13 | **MCP**: same 4 tools via `rovo:mcp`; documented admin toggle and client connection. | Tool list ≤ 50; app.rovo metadata present. |
| FR-14 | **Settings**: stage map, window, threshold, lookback, issue types, agent account IDs, extra lexicon terms, sample mode; optimistic concurrency (version). | Concurrent saves → second gets `CONFLICT` with current version. |
| FR-15 | **Sample-data mode**: deterministic synthetic dataset (seeded) with planted effects; clearly bannered; never mixed with live data; zero storage cost. | Same seed ⇒ identical output; UI shows "Sample data" banner on every view. |
| FR-16 | **Data governance**: purge-all per project; nothing personal persisted. | After purge, all `*:{project}` keys gone (verified through test storage). |
| FR-17 | **Permissions**: every read requires Browse Projects on that project (asUser); settings/purge require project admin. | Negative tests for each resolver and Rovo action. |
| FR-18 | **Graceful states**: empty, loading, error, partial coverage, stale (>24h), rate-limited/paused, sample. | Each state has a rendered test + copy in `messages.ts`. |
| FR-19 | **Operations view** (Settings tab): last runs, coverage, errors (capped), points used. | Shows last 10 runs. |
| FR-20 | **Export**: download edge stats as CSV/JSON (client-side). | CSV round-trips (property test); includes snapshot version & settings hash. |

## 6. Non-functional requirements (measurable; verified by tests/benchmarks in `plan/08`)

| ID | Category | Target |
|----|----------|--------|
| NFR-01 | Performance | UI load p95 < 1.5 s from cached snapshot (manifest+agg ≤ 60 KB read); Guard p95 < 1 s; core compute 10k issues < 1.5 s, 50k < 8 s (benchmark gate, 2× regression fails CI) |
| NFR-02 | Reliability | Sync converges under: duplicate delivery, out-of-order chunks, crash/resume, 429/5xx storms (fault-injection suite). No partial snapshot ever visible to readers |
| NFR-03 | Scalability | ≤ 25k issues/project/lookback; ≤ 50 enabled projects/site; chunk consumer ≤ 240 s with deadline-aware requeue |
| NFR-04 | Cost | Stay within Forge free tier at demo scale: KVS writes < 30 MB/month and reads < 70 MB/month at demo scale (free tier 100 MB each; budget table in `plan/05` §6), functions < 5% of 200k GB-s, **no Forge LLM, no SQL, no egress** |
| NFR-05 | Security | Scope allowlist enforced in CI; zod validation on every boundary; CSP-clean build; no `dangerouslySetInnerHTML`; no secrets in repo |
| NFR-06 | Privacy | No free text (summary/comment/description) and no accountIds persisted; logs PII-free; purge supported |
| NFR-07 | Accessibility | WCAG 2.2 AA; axe 0 violations in CI; keyboard + screen-reader table alternatives; reduced motion; contrast AA in light & dark |
| NFR-08 | Compatibility | Latest Chrome/Firefox/Safari/Edge; Jira light/dark themes |
| NFR-09 | Maintainability | TS strict + `noUncheckedIndexedAccess`; core line/branch coverage ≥ 95%/90%; mutation score (core) ≥ 80%; layering lint clean; no `any` |
| NFR-10 | Observability | One summary log line per chunk/run; run history in storage; error codes catalogued |
| NFR-11 | Supply chain | Lockfile committed; `npm audit` + OSV clean at high/critical; CycloneDX SBOM generated in CI; Dependabot on |
| NFR-12 | Reproducibility | `npm ci && npm run verify` green on clean checkout, Node 24 |
| NFR-13 | Docs | README + architecture + ADRs + algorithm doc + runbook + security + testing + contributing (see `plan/08` §9) |

## 7. Hackathon compliance matrix

| Rule / criterion (source: Atlassian community post, third-party listings; Devpost rules page returned 403 — **re-read it manually before submitting**) | How Hindsight satisfies it |
|---|---|
| Must be a Forge app integrating ≥1 of Jira, Confluence, JSM, Bitbucket, Teamwork Graph, Rovo | Jira (+JSM) + Rovo agent/MCP |
| Theme "Build with context. Ship with confidence." / "right knowledge … at the right moment" | Guard briefs learned context at the handoff; Context Loss Index measures context; shipped-with-confidence = fewer bounces |
| New/rebuilt in submission window (since 2026-10-27) | New repo; first commit after window start (owner's git history is theirs to manage) |
| Installation link judges can use; site-agnostic | Production deploy + "Sharing" link; **no `licensing` key in manifest**; tested from a second account/site (S7) |
| Public YouTube demo < 5 min (aim 3:00) | Script in `plan/10` §3 |
| Text description incl. how technology requirement is met | Draft in `plan/10` §4 |
| Judges' sites: Rovo + Forge LLM available (organiser reply) | App needs neither LLM nor Rovo for core; Rovo/MCP are additive |
| Bonus: Best Rovo/assignable agent; Best app with Atlassian MCP | `rovo:agent` + `rovo:mcp` (+skill) |
| Judging (reported): technical implementation, design, potential impact, innovation, presentation — equal | See `plan/10` §5 mapping |
| Excluded-country/age/eligibility rules | Owner to confirm on rules page |
| Possible one grand prize + one bonus per project | Target track grand prize + Rovo/MCP bonus |
