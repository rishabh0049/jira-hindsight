# Contributing

Thanks for helping. Read [docs/architecture.md](docs/architecture.md) first; decisions live in [docs/adr](docs/adr).

## Setup

Node 24 (`.nvmrc`; `engines` is `>=24 <25`) and npm.

```
git clone https://github.com/rishabh0049/jira-hindsight.git
cd jira-hindsight
nvm use
npm ci
npm --prefix static/ui ci
npm run verify
```

Do not read or commit `.env`, `.env.*` or `env.json`. Secrets go in your shell or CI secrets. Forge deploys and installs are the maintainer's job.

## Scripts

| Script                                                                                  | Purpose                                           |
| --------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `npm run typecheck`                                                                     | backend and UI `tsc --noEmit`                     |
| `npm run lint`                                                                          | ESLint (zero warnings), Prettier check, layering  |
| `npm run lint:layers`                                                                   | dependency-cruiser rules                          |
| `npm run format`                                                                        | Prettier write                                    |
| `npm test`                                                                              | all backend tests                                 |
| `npm run test:unit` / `test:integration` / `test:fault` / `test:security` / `test:perf` | one tier                                          |
| `npm run test:ui`                                                                       | UI tests (jsdom, axe)                             |
| `npm run coverage`                                                                      | backend tests with coverage gates                 |
| `npm run test:mutation`                                                                 | Stryker on `src/core`                             |
| `npm run build`                                                                         | backend bundle plus UI                            |
| `npm run check`                                                                         | manifest size, scope allowlist, CSP, Forge schema |
| `npm run bench`, `npm run bench:report`                                                 | performance numbers                               |
| `npm run audit:prod`, `npm run sbom`                                                    | supply chain                                      |
| `npm run verify`                                                                        | everything CI gates on                            |

More in [docs/testing.md](docs/testing.md).

## Layering rules

`handlers` and `adapters` depend on `app`; `app` depends on `core`, its own `ports` and `src/shared`; `core` is pure (no `@forge/*`, no Node built-ins, no I/O); `static/ui` imports only `src/shared`. `@forge/*` only in `src/adapters/forge` and `src/handlers`. No cycles, no test code in production. `npm run lint:layers` fails otherwise.

## House style

- **Result pattern**: return `Result<T>` (`{ success, data | error }`) across module boundaries; never throw for expected failures. Never return `success: true` when something failed. Throw only for programmer errors (`InvariantError`) and catch at handler boundaries.
- **Check every storage, queue and Jira result.** Blocking (core data) failures return immediately; non-blocking ones (exposure, analytics, GC) are logged and ignored.
- **Guard order**: auth, permissions, validation, business rules; each guard logs and returns a failure.
- **Server-side validation** with zod (`.strict()`, except Rovo/MCP inputs which strip unknown keys), trimmed strings, even if the UI validated.
- **Structured logs**: `logger.error('[functionName] Description', { context })`; primitive context only; never PII, accountIds, ticket text or raw payloads.
- **No per-person data**; no free text in storage or tool outputs (see [docs/security.md](docs/security.md)).
- Outer try/catch per entry point, inner try/catch around risky operations.
- Idempotent, deterministic sync code; immutable published keys.

## Tests

New behaviour needs tests at the right tier: pure logic in `tests/unit/core`, services with fakes in `tests/unit/app`, distributed behaviour in `tests/fault`, privacy and authorisation in `tests/security`, UI states with axe in light and dark. Keep coverage gates (core 95 % lines and 90 % branches, app 90 %, UI 85 %). Fix flaky tests, do not retry them.

## Commits and PRs

[Conventional Commits](https://www.conventionalcommits.org/): `feat(core): ...`, `fix(sync): ...`, `docs: ...`, `test: ...`, `chore: ...`; breaking changes marked with `!`. Keep commits focused. The PR template checklist applies:

- [ ] `npm run verify` is green
- [ ] tests added or updated, edge-case register updated
- [ ] scopes unchanged (`npm run check:scopes`); otherwise major version note in CHANGELOG
- [ ] no free text or PII added to storage, logs or tool outputs; inputs validated with zod
- [ ] accessibility reviewed for UI changes (keyboard, screen reader, axe light and dark)
- [ ] docs and ADR updated when a decision changed

Add a CHANGELOG entry under Unreleased for user-visible changes.

## Branch protection (suggested)

Protect `main`: require pull requests with one review (CODEOWNERS), require the `CI` checks (`verify`, `e2e-ui`, `secrets-scan`) up to date, require linear history, block force pushes, require signed commits if possible. Production deploys only from tags via the `production` environment approval.

## Security

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).
