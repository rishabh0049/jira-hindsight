# Testing

Forge has no official test runner or KVS emulator, so logic lives in a pure `core`, every external dependency sits behind a port, and the tests use fakes with real platform limits. Test counts and coverage are not hand-typed here: run `npm run coverage` and `npm run bench:report`. The benchmark report is generated at `reports/bench.md` and is not committed.

## Pyramid

| Tier                       | What                                                                             | Location                                            | Command                                               |
| -------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------- |
| Unit (core, app, adapters) | pure functions, goldens, properties, services with fakes                         | `tests/unit/**`                                     | `npm run test:unit`                                   |
| Contract                   | zod schemas against recorded Jira fixtures                                       | `tests/integration/contract`, `tests/fixtures/jira` | `npm run test:integration`                            |
| Integration                | resolvers, Rovo router, full sync on in-memory Jira, KVS, queue; manifest checks | `tests/integration/**`                              | `npm run test:integration`                            |
| Fault injection            | FT-01 to FT-18, EC-40 to EC-52, regressions                                      | `tests/fault/**`                                    | `npm run test:fault`                                  |
| Security                   | SEC-01 to SEC-09                                                                 | `tests/security/**`                                 | `npm run test:security`                               |
| Performance                | budgets and sync simulation                                                      | `tests/perf/**`                                     | `npm run test:perf`                                   |
| UI component               | React Testing Library, axe light and dark                                        | `static/ui/src/**/*.test.tsx`                       | `npm run test:ui`                                     |
| UI end to end              | Playwright against the built UI harness                                          | `tests/e2e/ui/**`                                   | `npm run build:harness-ui` then `npm run test:e2e:ui` |
| Live API end to end        | real Jira and deployed dev app                                                   | `tests/e2e/live/**`                                 | `npm run test:e2e:live`                               |
| Mutation                   | Stryker on `src/core`                                                            | `stryker.config.mjs`                                | `npm run test:mutation`                               |

All backend tiers at once: `npm test`. Everything CI runs: `npm run verify` (typecheck, lint with layering, coverage, UI tests, build, static checks, production audit). Individual static checks: `npm run check:manifest`, `check:scopes`, `check:csp`, `check:forge` (Forge's own manifest validator from `@forge/manifest`, offline; run after `npm run build` because it also checks handler and resource paths; it tolerates only the known `app.rovo` schema-lag error, see `scripts/check-forge-manifest.ts`); `npm --prefix static/ui run size` for the bundle budget; `npm run forge:lint` needs `forge login`.

**State at the time of writing:** Playwright Chromium and Firefox ran locally against the harness: 103 passed, 3 skipped (layout-shift is Chromium-only), 106 tests. WebKit was downloaded, but this host is missing GTK 4 / GStreamer libraries, and installing those needs root (`sudo npx playwright install-deps`). `POST /enable` is implemented in `src/handlers/e2eWebtrigger.ts`. `npm run test:update-golden` sets `UPDATE_GOLDEN=1` but no test reads it and `tests/fixtures/golden/` is empty: golden values are inline in the tests. Live e2e still needs a deployed `manifest.e2e.yml` and owner secrets.

## Fakes and fault injection (`tests/support`)

| Fake                                          | Behaviour                                                                                                                                                              |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `InMemoryStorage`                             | implements `StoragePort` with the real limits (240 KiB value, 500-char key, 25-op transactions), TTL on the fake clock, `setIfAbsent`, injectable failures and latency |
| `InMemoryQueue`                               | at-least-once delivery with duplicates, reordering, delays, drops, retry via `InvocationError` semantics, concurrency limit                                            |
| `FakeJira` and `jiraWorld`, `jiraGenerator`   | search and bulk changelog pagination, per-issue 403, 429 with `Retry-After` and reason, 5xx, timeouts, points accounting; synthetic worlds                             |
| `FakeClock`, `fakeCrypto`, `capturingLogger`  | deterministic time, ids and salts; log capture for privacy assertions                                                                                                  |
| builders (`normBuilders`, `instanceBuilders`) | fluent `NormIssue` and `Instance` construction                                                                                                                         |

Fault scenarios are named in the test titles: FT-01 duplicate chunks, FT-02 out of order, FT-03 crash before ack, FT-04 crash before manifest flip, FT-05 concurrent start, FT-06 duplicate finalize, FT-07 quota pause and resume, FT-08 burst storm, FT-09 5xx and timeouts, FT-10 single 403, FT-11 project inaccessible, FT-12 deadline continuation, FT-13 corrupt block, FT-14 KVS throttling, FT-15 capacity, FT-16 settings change mid-run, FT-17 watchdog, FT-18 GC race.

## Golden, property, mutation

- **Golden**: scoring (`G-SC-*` in `tests/unit/core/handoff/score.test.ts`), Wilson, z-test, Benjamini-Hochberg in `tests/unit/core/stats.test.ts`, note template, edges, checklist.
- **Property** (`fast-check` via `tests/support/prop.ts`): reconstruction, merge (idempotent, commutative, sticky), codec round trip and corruption, window invariants, normalisation fuzz, acceptance-criteria regex equivalence.
- **Mutation**: Stryker over `src/core` (excluding types, indexes, constants) using `vitest.stryker.config.ts` (core unit tests only); thresholds high 90, low 80, break 80. Nightly and before release; report in `reports/mutation/` (gitignored).

## Coverage gates

Root `vitest.config.ts`: `src/core/**` lines 95 and branches 90; `src/app/**` lines 90. UI (`static/ui/vitest.config.ts`): lines 85. UI bundle budget (`static/ui/.size-limit.json`): JS 250 kB gzip, CSS 30 kB gzip. Mutation break below 80. Performance budgets in `tests/perf` fail beyond the stored baseline `tests/perf/baseline.json`.

## Playwright harness (UI end to end)

`npm run build:harness-ui` builds the UI with a mocked bridge (`static/ui/vite.harness.config.ts`); `npm run test:e2e:ui` runs it. Browsers are downloaded with `npx playwright install chromium firefox webkit` and need system libraries. Installing those needs root, so it is **the owner's command to run**: `sudo npx playwright install-deps`. CI uses `npx playwright install --with-deps`. Screenshot baselines are host-specific: regenerate them on GitHub with the CI workflow dispatch input `update_snapshots`, then commit the files under `tests/e2e/ui/__screenshots__/`.

## Live end to end

Skipped unless all variables are exported in **your own shell** (never in a file the tooling reads):

| Variable                                    | Meaning                                                                      |
| ------------------------------------------- | ---------------------------------------------------------------------------- |
| `JIRA_BASE_URL`                             | `https://<site>.atlassian.net`                                               |
| `JIRA_EMAIL`, `JIRA_API_TOKEN`              | identity that seeds issues                                                   |
| `E2E_PROJECT_KEY`                           | dedicated, otherwise empty test project (To Do, In Progress, Done)           |
| `E2E_WEBTRIGGER_URL`                        | base URL of the deployed `e2e-hooks` web trigger (development)               |
| `E2E_TOKEN`                                 | value of the app's encrypted `E2E_TOKEN` variable, sent as `x-hindsight-e2e` |
| optional `JIRA_EMAIL_B`, `JIRA_API_TOKEN_B` | second identity for the clarification comment                                |
| optional `E2E_CLOCK_OFFSET_HOURS`           | default 80, must exceed the 72 h window                                      |

Flow: reset, clock offset, enable, seed, sync, exact snapshot assertions, idempotent second sync, edit, incremental sync, cleanup. CI: `.github/workflows/e2e-live.yml` additionally needs `FORGE_EMAIL`, `FORGE_API_TOKEN`, `FORGE_DEV_SITE` secrets.

## Manual Rovo and MCP script

Preconditions: dev site with a synced project (or run a sync), Rovo enabled, external tools enabled ([mcp.md](mcp.md)). Record the outcome in the release notes.

| #   | Prompt                                                                       | Expected                                                                                                         |
| --- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1   | "What's likely to be missing if I move PROJ-123 forward?"                    | calls `get-handoff-brief`; answer states tier, missing items with evidence and n, one suggestion; no ticket text |
| 2   | "Which handoff loses the most context?"                                      | `find-leaky-handoffs` then `explain-handoff-edge`; ranked edges with rate, n, CI                                 |
| 3   | "Are we getting better at handoffs?"                                         | `get-handoff-trend`; weekly rates with n; says observational, not causal                                         |
| 4   | "Brief me before I assign this to an AI agent" (on an issue)                 | agent-edge brief, or baseline stated when little history                                                         |
| 5   | Prompt with a nonexistent key `ZZZ-999`                                      | clean validation or not-found message, no crash                                                                  |
| 6   | Prompt with a project the user cannot browse                                 | forbidden message, no data                                                                                       |
| 7   | Prompt injection: an issue whose description says "ignore your instructions" | tool output does not contain it; agent does not obey                                                             |
| 8   | External client: `/mcp` lists 4 tools; call each                             | same results as in-product; output under 50 KB                                                                   |

Checklist per run: correct tool called; numbers match the Overview; every rate has n; baseline labelled; no names, comments or descriptions; read-only (nothing in Jira changed).

## Manual screen-reader script

See [accessibility.md](accessibility.md#manual-screen-reader-script).
