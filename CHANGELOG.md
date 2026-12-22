# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/). A change to the app's permission scopes is a **major** version and requires site admins to re-consent on upgrade.

## [Unreleased]

### Added

- `npm run check:forge`: runs Forge's own manifest validator offline in CI (caught four Rovo action descriptions over the 255-character schema limit).
- Initial implementation of Hindsight: Context Loss Index per handoff, learned handoff checklist, Guard issue panel, flow map, replay, trends and observational proof, Rovo agent + MCP tools.
- `manifest.e2e.yml`: development-only overlay that adds the live e2e web trigger (ADR-0017).

### Fixed

- Verified live on Jira Cloud: **Open Hindsight** now works when the app is installed once per site (it failed while development and production were both installed on one site).
- Dev-only web trigger routes on `userPath` (the caller's suffix), not the full path; Rovo actions accept the caller's account from `principal.accountId` or `accountId` in the platform context only.
- Queue consumer retry delays are clamped to the platform limits (whole seconds, at most 900); oversized retry data is dropped instead of failing the retry; KVS errors `MAX_SIZE`, `MAX_DEPTH` and `KEY_TOO_SHORT` are classified correctly.
- Incremental sync starts from the previous discovery watermark, not the previous publish time, so issues changed during a long run are not missed.
- Chunks that never report are closed as dead (`CHUNK_STUCK`) and the run completes `completed_with_errors`; duplicate queue deliveries no longer multiply the finalize poll; stale claims (settings, publish, lease) expire by their own logical time.
- Capped discovery keeps the most recently updated issues, as documented.
- Clarification counting ignores a `?` that ends a URL and `?` inside inline code.
- Four Rovo action descriptions exceeded the Forge 255-character limit and are shortened.
- Rovo and MCP actions ignore unknown input keys (added by the platform or the model) instead of rejecting the call. Known fields are still validated.

### Documentation

- Added `docs/user-guide.md`, a screen-by-screen guide to every tab, the Guard panel and settings.

### Security

- Browse users no longer receive admin-entered agent account IDs from `getBootstrap`; the Settings tab hides that list unless the viewer is a project admin.
- Guard reads reject a work item whose Jira project does not match the authorised key prefix.
- Rovo and MCP calls share the same per-user token bucket as the Custom UI resolver.
- Local Vite servers bind to `127.0.0.1`. Production audit now includes the UI lockfile. `prosemirror-view` is overridden to a patched release.
- Live e2e on GitHub Actions skips when repository secrets are not configured, so a public clone does not fail the default branch.
- The UI sandbox scanner allowlists the SVG namespace URL by host, not by substring.
- Dev-only `qs` is overridden to 6.16.1 so the Stryker toolchain no longer pulls a vulnerable copy.
- Gitleaks allowlists the synthetic Jira `nextPageToken` fixtures, which are pagination cursors rather than credentials.
- Playwright screenshot baselines are regenerated on the GitHub `ubuntu-latest` image, including WebKit.
- CI secret scanning now runs Gitleaks against the full history, so the first push of a new repository no longer fails on the root commit.
- Dependabot ignores `@types/node` and `@testing-library/jest-dom` major bumps that do not match the Node 24 toolchain.
- Stryker's nested `minimatch` is overridden to 11.0.20 so the development-only Dependabot alerts can close without changing the mutation toolchain.

### Changed

- Internal build plans (`PLAN.md`, `plan/`) and resume bullets are kept out of the public repository.
- README and CONTRIBUTING now include the public clone URL and the local verify commands. MCP docs use the committed Forge app id. The public repository is `rishabh0049/jira-hindsight`.
- README and the submission draft now list the latest measured verify counts: 1,957 backend tests and 489 UI tests.

- Changelog bulk fetch now accepts Jira's live epoch `created` values (seconds or milliseconds) and normalises them to timestamp strings, so a real project sync can read issue history.
- Project UI motion and interaction states follow Atlassian durations: 50 ms list hover, 150 ms buttons and switches, 250 ms dialog and drawer enter. Controls use a 6 px radius, the tab row no longer shows a stray scrollbar, and KPI tiles, hotspot rows, table rows, switches and Guard items give quieter hover feedback.

- Default `manifest.yml` no longer declares a dynamic web trigger, so a production deploy can be checked for Runs on Atlassian eligibility.
- Comment pages accept either the REST `comments` array or the OpenAPI `values` array.
- Sync runs are persisted as `queued` before discovery.
- Clarification counting NFKC-normalises comment text.
- Root `package.json` is `"type": "module"` so Vitest loads `vitest.config.ts` as ESM; Playwright config no longer uses `__dirname`.
- Stryker dry-runs the core unit suite (`vitest.stryker.config.ts`) so Forge's `process.chdir()` validator no longer blocks mutation testing. Nightly mutation job timeout is 180 minutes.
- README hero GIF from the UI harness; submission draft in `docs/submission.md`.
