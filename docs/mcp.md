# Using Hindsight from external MCP clients

Hindsight exposes four read-only tools through the Forge `rovo:mcp` module (`hindsight-mcp`), so tools such as Claude Code can ask the same questions as the in-product Rovo agent.

| Tool                   | Input                                              | Returns                                                                                           |
| ---------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `get-handoff-brief`    | `issueKey` (for example `PROJ-123`)                | risk tier, missing items with evidence, estimate versus complete-ticket rate with n, example keys |
| `find-leaky-handoffs`  | `projectKey`, optional `limit` (1 to 10)           | edges ranked by loss, with n, CI, dominant signal                                                 |
| `explain-handoff-edge` | `projectKey`, `edgeId` such as `define>build`      | rate, signals, learned checklist, example keys                                                    |
| `get-handoff-trend`    | `projectKey`, optional `edgeId`, `weeks` (4 to 26) | weekly rates with n, observational proof                                                          |

Outputs are numbers, enums, issue keys and fixed labels only (capped at 50 KB; `truncated: true` if items were dropped).

## Enable external tools (site admin)

1. Install Hindsight on the site and sync at least one project.
2. Admin, Apps, **Sites**, choose the site, **Connected apps**, Hindsight, enable external tools / MCP access. (Menu names follow Atlassian's current Preview UI and may differ.)
3. Each user authorises the connection the first time they use it (OAuth).

## Connect Claude Code

Endpoint: `https://mcp.atlassian.com/forge/<appId>`. `<appId>` is the UUID part of `app.id` in `manifest.yml` after `forge register` (the committed manifest holds a placeholder).

```
claude mcp add --transport http hindsight https://mcp.atlassian.com/forge/<appId>
```

Then run `/mcp` inside Claude Code and complete the OAuth flow.

## Sample prompts

- "Use Hindsight: what is likely missing before PROJ-123 moves to the next stage?"
- "Which handoff in project PROJ leaks the most context? Explain the worst one."
- "Has the Define to Build handoff in PROJ improved over the last 12 weeks?"
- "I am about to assign PROJ-123 to an AI agent. Brief me first."

## Limitations

- **Preview** platform feature: names, menus and behaviour may change.
- Tools run **as the invoking user** (`asUser`): the user needs Browse permission, and external clients need the user's consent. Missing consent returns `FORBIDDEN` with a remedy message pointing back here. Remote `asUser` behaviour is unverified (spike S6, see [operations.md](operations.md#live-verification-checklist)).
- **Read-only**: all tools are GET; nothing in Jira is changed.
- Answers come from the last published snapshot (daily sync), not live data; with little history the brief is a generic **baseline** and says so.
- The shared function infers the action from the payload shape if Forge does not pass `context.moduleKey`.
