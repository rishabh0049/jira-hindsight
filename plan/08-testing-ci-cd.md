# 08 — Testing Strategy, CI/CD, Quality Gates & Docs

Philosophy: **push logic into pure `core`, test it exhaustively and cheaply; test adapters against recorded real fixtures; prove distributed behaviour with fault injection; keep live-Jira tests few and deterministic.** Forge has no official test runner/mocks (`forge test` doesn't exist; KVS has no official emulator), so we build ports + fakes.

## 1. Tooling
Vitest (backend + UI, jsdom), `@testing-library/react`, `vitest-axe`, `fast-check` (property tests), Playwright (UI harness + live smoke), Stryker (mutation), `msw` not needed (ports), ESLint (`typescript-eslint` strict-type-checked, `eslint-plugin-react-hooks`, `jsx-a11y`, `security`), Prettier, `dependency-cruiser`, `size-limit`, `gitleaks`, `osv-scanner`, `npm audit`, `cyclonedx-npm` (SBOM), `tsx` for scripts. TS flags: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`.

## 2. Test pyramid & layout (`tests/`)
| Layer | Scope | Count (guide) | Location |
|-------|-------|---------------|----------|
| Unit (core) | pure functions, goldens, properties | ~300 | `tests/unit/core/**` |
| Unit (app) | services with fake ports | ~120 | `tests/unit/app/**` |
| Contract | zod schemas vs recorded Jira fixtures; adapters mapping | ~40 | `tests/integration/contract/**` |
| Integration | resolvers/Rovo router with fake ports; full sync with in-memory Jira+KVS+Queue | ~40 | `tests/integration/**` |
| Fault injection | `FT-01..FT-18` | 18+ | `tests/fault/**` |
| Property | invariants P-* | ~25 | alongside unit |
| UI component | RTL + axe + state catalog | ~80 | `static/ui/tests/**` |
| UI e2e (harness) | Playwright on built UI with mocked bridge | ~25 | `tests/e2e/ui/**` |
| Live e2e (API) | seed real Jira, run real sync via webtrigger, assert snapshot | ~8 | `tests/e2e/live/**` |
| Live smoke (browser) | Playwright in Jira iframe, stored auth | ~4 | `tests/e2e/smoke/**` |
| Performance | benches & budgets | ~6 | `tests/perf/**` |
| Security | SEC-01..SEC-11 | 11+ | `tests/security/**` |

### Test support (`tests/support/`)
- **Fakes:** `FakeClock` (settable, auto-advance), `InMemoryStorage` implementing `StoragePort` with **real limits** (240 KiB value, key regex/length, 25-op transactions, rate counters, TTL via fake clock, *eventual-consistency simulation for `query`*, injectable failures/latency), `InMemoryQueue` (at-least-once with duplicate/out-of-order/delay/drop injection, retry semantics incl. `InvocationError`, concurrency limit), `FakeJira` (serves recorded fixtures + synthetic generators; implements search/bulkfetch pagination, 429 with `Retry-After`/`RateLimit-Reason`, 5xx, timeouts, per-issue 403, points accounting).
- **Builders:** `issue()`, `history()`, `statusChange()`, `comment()` fluent builders producing Jira-shaped JSON; seeded random generators.
- **Golden files:** `tests/fixtures/golden/*.json` (canonical JSON; update via `npm run test:update-golden` only with review).

## 3. Core unit test catalogue (must exist; IDs referenced from requirements)
- **Stage mapping:** rule precedence, overrides, unicode/case, unmapped fallback, resolution-exclusion (G-ST-*).
- **Normalisation:** timestamp formats (`+0000`, `Z`, millis), numeric `hid` ordering, same-timestamp tie-break, null `from/to`, missing `author`, ADF nesting, `codeBlock/blockquote` stripping, truncation at 1000 histories, text discarded (assert no strings leak into `NormIssue` except allowed fields).
- **Reconstruction (P-REC):** each feature timeline: events before/after T, none, all after, multiple, clamp ≥0, label token counts; property: model-based round trip.
- **Detection (F-HO-*):** forward/backward, intra-stage, skipped stages, creation in later stage, agent assignment (by accountType and by list), exclusions, bulk token logic incl. sticky merge, `nextForwardAt`.
- **Signals/window (F-SIG-*):** each signal on/off, boundary inclusivity (`t == i.at` excluded; `t == windowEnd` included), truncation by next handoff, pending/censoring, reopen vs bounce exclusivity, bot/customer/actor exclusion, agent-author inclusion for `→agent`.
- **Scoring (G-SC-*):** golden table in `04` §7; monotonicity property: adding a signal never lowers score; bounds 0–100.
- **Stats:** Wilson golden + properties (contains p̂, within [0,1], narrows with n); z-test golden (z=3.0→0.00135); `erfc` vs table (1.5e-7); BH golden + property (monotone in q; subset relation); lift edge cases (zero cells, n below support, se=0).
- **Checklist:** planted-effect recovery; null dataset false-discovery bound (200 seeds); baseline fallback; evidence string format snapshot.
- **Aggregation:** merge associativity/commutativity (P-MERGE) for chunk results; edge ranking ties; low-volume grouping; trends weekly bucketing (Monday UTC, DST-immune), partial weeks; proof arms/ gating.
- **Guard:** next-stage selection incl. `done`/no next; missing/present from current fields; estimate rule; tier thresholds; baseline tier; note template contains no input strings; agent edge.
- **Codec (P-CODEC):** encode→decode identity for random instances; size estimate ≤ cap for 25k issues; corruption/checksum; version field.
- **Sample generator:** determinism, planted-effect recovery, exposure effect, no negative/NaN, runtime < 300 ms.

## 4. App-layer & integration tests
- **Sync happy path** (in-memory everything): 1,200 synthetic issues → snapshot equals direct `core` computation over same input (differential test).
- **Idempotence / convergence:** run sync twice with no Jira changes → identical `agg` bytes, `seq` increments only if content differs (decide: always increment; content hash equal) — assert hash equality.
- **Incremental correctness:** mutate subset of issues, run incremental; result equals a fresh full sync of the mutated data (property P-INC with random mutations).
- **Resolver guards:** each of 12 resolver fns × {no context, no browse, invalid payload, ok} matrix (parametrised).
- **Rovo router:** each action × {valid, bad key, hallucinated edge, forbidden, no snapshot, oversize truncation}; output free-text invariant.
- **Settings:** version conflict, validation boundaries, hash change → full resync decision.
- **Permissions:** project admin vs member vs anonymous.
- **Manifest tests:** parse `manifest.yml`; assert modules/scopes allowlist, size < 150 KB, handlers resolve to exported symbols, resource paths exist, `app.rovo` constraints (tag ≤8, desc ≤100, keywords ≤50 combined), no `licensing`, no `permissions.external`.

## 5. UI tests
- Component tests for every state in the catalog (loading/empty/error/partial/stale/sample/conflict/rate-limited), snapshot of `messages.ts` keys used.
- **a11y:** `vitest-axe` on every state (0 violations) in light & dark token sets; keyboard-only flows (tabs, map arrow navigation, drawer focus trap/return, replay controls); `prefers-reduced-motion`.
- **Harness e2e (Playwright):** `npm run ui:harness` serves built UI with a **mock `@forge/bridge`** (vite alias) backed by sample DTOs; scenarios: overview → drawer → examples; settings edit + conflict; replay play/pause/scrub; trends proof; guard panel copy note (clipboard permission granted); download CSV; viewport 360–1440; Chromium/Firefox/WebKit; screenshot diffs (light/dark) with ≤0.1% tolerance; trace artifacts on failure.
- **CSP/build checks:** `check-csp.ts` greps `build/` for `<script>` without `src`, inline `style` attributes/tags, `eval`, `new Function`, external URLs; bundle size budget.

## 6. Live e2e (dev environment; 3 tiers of confidence)
1. **API-level live** (CI on `main`, nightly): secrets `JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN, FORGE_EMAIL, FORGE_API_TOKEN, E2E_TOKEN, E2E_WEBTRIGGER_URL, E2E_PROJECT_KEY` (GitHub Secrets; **never read from `.env` by the agent**). `scripts/seed-jira.ts` creates N issues and performs real transitions/comments/edits to produce: clean handoff, bounce, reopen, clarify question comment, scope edit, reassign, flag. Test env sets hidden `WINDOW` to 1 minute through the dev-only `POST /clock`/settings override so windows close in the test. Steps: `POST /reset` → seed → `POST /sync` → `GET /snapshot` → assert expected edges/signals/instances counts (exact), coverage 100%, no PII/free text in stored values (scan KVS dump from snapshot response), idempotent second sync, incremental after an extra edit. Cleans up seeded issues afterwards (owner-approved deletion path via Jira API in test project only).
2. **Browser smoke** (manual/nightly, not PR-blocking): Playwright with `storageState` from a dedicated test account; `frameLocator` into the Custom UI iframe on project page & issue panel; assert tabs render, sample toggle works, guard shows, no console errors. (Atlassian itself uses iframe-aware WebdriverIO; Playwright frames are equivalent.)
3. **Rovo/MCP manual script** (`docs/testing.md`): prompts + expected outputs checklist (cannot be automated reliably); record results in release notes.

## 7. Performance & scalability tests
- `tests/perf/core.bench.ts`: 10k/50k synthetic issues compute time & peak heap; budgets from NFR-01; CI fails at >2× baseline stored in `tests/perf/baseline.json`.
- Codec size test at 25k issues; finalize memory < 256 MB.
- Sync simulation with FakeJira at 429 rates & latencies: asserts bounded calls (no retry storms) and wall-clock via fake timers.
- UI: replay 2,000 events frame-time budget (Playwright trace, nightly).

## 8. Quality gates (all required for “done”; `npm run verify`)
1. `typecheck` (backend, UI, tests) — 0 errors.
2. `lint` (ESLint+Prettier check+dependency-cruiser layering) — 0 errors/warnings.
3. `test:unit` + `test:integration` + `test:fault` + `test:security` — all green; **coverage: core ≥95% lines / ≥90% branches; app ≥90% lines; UI ≥85% lines**.
4. `test:mutation` (Stryker, core only; nightly + before release): score ≥ 80%.
5. `build` (backend bundle per S1 + UI) and checks: manifest tests, CSP check, size-limit, scope allowlist, manifest size.
6. `forge lint` clean.
7. `npm audit --omit=dev` (high/critical = 0) + OSV + gitleaks clean.
8. `test:e2e:ui` green (3 browsers).
9. Live e2e (dev env) green on release candidate.
10. Docs complete (§9) & README numbers produced by `npm run bench:report` (no hand-typed metrics).

## 9. Documentation deliverables (only these; no extras)
`README.md` (see `plan/10` §6), `docs/architecture.md` (HLD diagrams from `plan/03`), `docs/algorithms.md` (maths from `plan/04`, worked examples), `docs/adr/0001–0013`, `docs/security.md`, `docs/accessibility.md`, `docs/operations.md` (runbook, error codes, SLOs), `docs/testing.md` (how to run all tiers, manual Rovo script), `docs/mcp.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`, `LICENSE`, issue/PR templates, `docs/assets/` (architecture PNG/SVG, GIFs, screenshots light/dark).

## 10. CI/CD (GitHub Actions; pin actions by SHA; least-privilege `permissions:`)
**`ci.yml`** (PR + main): matrix Node 24 on ubuntu → `npm ci` → verify gates 1–8 → upload coverage + Playwright traces + SBOM artifacts. No Forge secrets on PRs from forks.
**`e2e-live.yml`** (push to `main`, nightly, manual): install `@forge/cli@13`; env `FORGE_EMAIL/FORGE_API_TOKEN`; `forge lint` → build → `forge deploy -e development --non-interactive` → `forge install --upgrade --site $SITE --product jira --non-interactive -e development` (idempotent) → run live API e2e. Concurrency group to avoid overlapping runs on the single dev site.
**`nightly.yml`:** mutation tests, perf bench, audit/OSV, smoke browser test, dependency freshness report.
**`release.yml`** (tag `v*`, manual approval environment `production`): verify → `forge deploy -e staging` → install on staging site → smoke → *manual approval* → `forge deploy -e production` → attach SBOM + changelog to GitHub release. Production sharing link is created manually in Developer console (cannot be automated) — documented.
**Repo hygiene:** `dependabot.yml` (npm, actions weekly), branch protection suggestion in CONTRIBUTING, `CODEOWNERS`, PR template with checklist (tests, docs, scopes unchanged, a11y), Conventional Commits guidance. *(The building agent never commits/pushes; the owner does.)*
