# Security Policy

## Reporting a vulnerability

Please report suspected vulnerabilities **privately** via GitHub's _Report a vulnerability_ (Security → Advisories) on this repository. Do not open a public issue and do not include real ticket text, account ids or tokens in a report. You can expect an acknowledgement within 3 working days.

## Security posture (summary)

- **Read-only.** Scopes are exactly `read:jira-work` and `storage:app`. Hindsight never writes to Jira. CI fails on any other scope, `permissions.external`, or unsafe-inline content policy (`npm run check:scopes`).
- **No egress, no sub-processors, no LLM.** All data stays in the installation's Forge storage; scoring is deterministic.
- **Permission-checked reads.** Every read requires Browse Projects on that project (`asUser`); settings, sync and purge require project admin. The caller's identity is taken only from the Forge runtime context.
- **No free text or personal data persisted.** Ticket summaries, descriptions and comments are measured in memory and discarded. Account ids exist only as transient HMAC tokens in 7-day `chunk:*` records and never in published data. The one exception is the AI agent account ids an admin enters in Settings.
- **Untrusted input everywhere.** Every resolver and Rovo/MCP action input is validated server-side with zod; tool outputs contain numbers, enums, issue keys and fixed labels only (prompt-injection resistance, tested).
- **CSP-clean UI.** No inline scripts/styles, no `dangerouslySetInnerHTML`, no eval, no external requests (`npm run check:csp`).
- **Supply chain.** Lockfiles committed, `npm audit` + OSV scanning, Dependabot, GitHub Actions pinned by SHA, SBOM (CycloneDX) per build, gitleaks in CI.

See [`docs/security.md`](docs/security.md) for the STRIDE threat model and privacy data inventory.
