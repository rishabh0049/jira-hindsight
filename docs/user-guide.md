# User guide

Everything you can see and do in Hindsight, screen by screen. No code knowledge needed.

- [The idea in one minute](#the-idea-in-one-minute)
- [Quick start](#quick-start)
- [Who can do what](#who-can-do-what)
- [The page header](#the-page-header)
- [Overview tab](#overview-tab)
- [Handoffs tab](#handoffs-tab)
- [Handoff details drawer](#handoff-details-drawer)
- [Replay tab](#replay-tab)
- [Trends tab](#trends-tab)
- [Settings tab](#settings-tab)
- [Hindsight Guard issue panel](#hindsight-guard-issue-panel)
- [Rovo agent and MCP](#rovo-agent-and-mcp)
- [How the numbers are worked out](#how-the-numbers-are-worked-out)
- [Privacy](#privacy)
- [Common questions](#common-questions)

## The idea in one minute

A **handoff** is a ticket moving forward to a later **stage**, or being assigned to an AI agent. The stages are:

**Define → Build → Review → Verify → Release → Done**

So "Define → Build" means a ticket left planning and entered development. Skipped stages count too (for example Define → Verify). Moving backwards is not a handoff.

After each handoff, Hindsight watches the ticket for a while (72 hours by default) for signs that something got lost:

| Signal              | Meaning                                                                      |
| ------------------- | ---------------------------------------------------------------------------- |
| Sent back           | the ticket moved to an earlier stage                                         |
| Reopened            | a Done ticket was opened again                                               |
| Clarification asked | someone other than the person who moved it asked a question in a comment     |
| Scope changed       | the summary changed, or the description or acceptance criteria changed a lot |
| Reassigned          | the assignee changed                                                         |
| Flagged blocked     | the ticket was flagged                                                       |

Each signal adds points. A handoff that reaches the **loss threshold** (25 points by default) counts as having **lost context**. The **loss rate** is the share of handoffs that did. It is also called the Context Loss Index.

Hindsight then compares tickets that had something (say, acceptance criteria) with tickets that did not, to learn **what is usually missing** when a handoff goes wrong.

## Quick start

0. A site admin installs Hindsight from the install link in the [README](../README.md#try-it). It asks for read-only access to Jira work items and its own storage, nothing else.
1. Open a Jira project, then **Hindsight** in the sidebar (under Apps).
2. Turn on **Show sample data** to explore every screen straight away. Sample data is generated, clearly bannered, and never mixed with your real data.
3. For your own data, a project admin clicks **Enable project**, then **Sync now**.
4. When the sync finishes, read **Overview**. Open any issue to see the **Hindsight Guard** panel.

After the first sync, enabled projects sync once a day.

## Who can do what

| Action                                           | Browse Projects | Project admin |
| ------------------------------------------------ | :-------------: | :-----------: |
| View Overview, Handoffs, Replay, Trends, Guard   |       yes       |      yes      |
| Export CSV or JSON                               |       yes       |      yes      |
| View Settings (read only)                        |       yes       |      yes      |
| Enable the project, Sync now, save settings      |       no        |      yes      |
| See agent account IDs, sync history, delete data |       no        |      yes      |

## The page header

| Item             | What it does                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------ |
| Snapshot chip    | **Live · synced …**, **Stale · synced …** (older than 24 hours), **Sample data** or **Not synced yet** |
| Show sample data | switches every tab between sample and live data                                                        |
| Sync now         | admins only. Others see "View only"                                                                    |
| Sync progress    | status, batches done and Jira points used while a sync runs                                            |
| Banners          | sync errors, or a pause for Jira rate limits (it resumes by itself)                                    |

A **snapshot** is the result of one sync. Everything on screen comes from the latest snapshot, not from live Jira.

## Overview tab

The summary of where your project loses context.

![Overview tab](assets/overview-light.png)

**Key numbers**

| Number            | Meaning                                                                    |
| ----------------- | -------------------------------------------------------------------------- |
| Overall loss rate | share of closed handoffs that lost context, with a 95% confidence interval |
| Leakiest handoff  | the top-ranked handoff (volume × mean loss score)                          |
| Handoffs analysed | closed handoffs in the lookback period                                     |
| Coverage          | how many eligible work items were analysed                                 |
| Pending           | handoffs still being watched. They are not counted in any rate yet         |

**Flow map.** Each ribbon is a handoff between two stages. A wider ribbon means more handoffs per week. The label shows the loss rate and `n`, the number of handoffs behind it. Handoffs to AI agents have their own lane, and very quiet ones are grouped under **Other**. Click a ribbon (or use the arrow keys and Enter) to open its details. **View as table** shows the same data as a table.

**Hotspots.** Handoffs ranked by volume × mean loss score, so a busy, painful handoff comes before a rare one. A handoff needs at least 15 closed instances to be ranked.

**Warnings you may see:** out-of-date snapshot, settings changed since the last sync, partial coverage, or statuses not mapped to a stage. Each one says what to do.

## Handoffs tab

Every handoff in one sortable table: handoff, `n`, lost context, loss rate with confidence interval, mean score, handoffs per week, rank and notes. Click a column header to sort. Select a row to open the same details drawer as the flow map.

Use Overview to spot the problem, and this tab to compare all handoffs side by side.

## Handoff details drawer

Opens from the flow map, Hotspots or the Handoffs table.

| Section                  | What it tells you                                                                              |
| ------------------------ | ---------------------------------------------------------------------------------------------- |
| Headline                 | loss rate, how many of `n` handoffs lost context, mean score                                   |
| Signals                  | which problems happened most after this handoff                                                |
| What tends to be missing | items whose absence goes with a higher loss rate, comparing "when missing" with "when present" |
| Recent trend             | last 30 days against the 60 days before (shown only with enough data in both)                  |
| Example work items       | a few tickets you are allowed to see                                                           |
| Ask Hindsight in Rovo    | a ready-made prompt to copy into Rovo chat                                                     |

If there is not enough history, the checklist says **Baseline checklist — not learned yet**: a generic list, not a finding about your team.

The items Hindsight can learn about are: description (80+ characters), acceptance criteria, estimate, component, fix version, labels, linked work items, attachment, parent / epic link and assignee.

## Replay tab

An animation of handoffs over the last **7, 30 or 90 days** (30 by default). Each dot is one handoff travelling from one stage to the next. Bigger dots with a ring mean a higher loss score.

- **Play / Pause**, **Replay from the start**, speed **1×, 4× or 16×**, and a time scrubber.
- **Show daily summary table** gives the same information as text.
- If your system asks for reduced motion, nothing animates. You step through day by day instead.
- Very busy periods draw a sample of the handoffs, and say so.

## Trends tab

Are handoffs getting better?

![Trends tab](assets/trends-light.png)

- **Time range:** last 4, 8, 12 (default), 16 or 26 weeks.
- **Charts:** weekly loss rate for all handoffs and for up to six individual handoffs. The shaded band is the 95% confidence interval. A hollow dot means fewer than 15 handoffs that week. A hatched week is not finished yet and is left out of comparisons.
- **Does the Guard help?** Compares handoffs where the Guard panel had been shown with handoffs where it had not. This needs at least 15 in each group. It shows **association, not causation**: people choose to open the Guard. If the interval includes zero, there is no clear difference.
- **Export:** **Download CSV** or **Download JSON** of the weekly data, with the snapshot and settings it came from.

## Settings tab

Admins can edit. Everyone else can only view. After saving, **sync again** to apply changes to the data.

![Settings tab](assets/settings-light.png)

**Project status.** Shows whether Hindsight is enabled, with **Enable project**.

**Analysis**

| Setting                        | Default | Range     | Meaning                                                            |
| ------------------------------ | ------- | --------- | ------------------------------------------------------------------ |
| Observation window             | 72 h    | 1 to 336  | how long after a handoff to watch for signals                      |
| Loss threshold                 | 25      | 5 to 60   | score at which a handoff counts as lost context. Lower is stricter |
| Lookback                       | 90 days | 14 to 365 | how far back to analyse                                            |
| Open on sample data by default | off     |           | visits start in sample mode                                        |

**Stage mapping.** Which stage each Jira status belongs to. Hindsight guesses from the status name, then from its Jira category. Check this first if the numbers look odd. **Reset to defaults** removes your overrides.

**Issue types.** Which work item types are analysed. Default: Story, Task, Bug, Improvement.

**Agent accounts** (admins only). Account IDs of AI agents, so handoffs to agents are recognised. Never add people.

**Extra clarification phrases.** Extra words that signal a question in comments, for example phrases in your team's language. Question marks are detected already.

**Operations.** The last 10 syncs: status, type (full or incremental), start time, duration, coverage, Jira points, errors and estimated storage.

**Danger zone.** **Delete all Hindsight data** removes this project's snapshots, sync history and settings. Type `DELETE` to confirm. Your Jira tickets are not touched. It cannot be undone.

## Hindsight Guard issue panel

A check on a single ticket, **before** you move it forward. Open an issue and add or expand **Hindsight Guard**.

![Guard panel](assets/guard-light.png)

| Part                         | Meaning                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| Risk badge                   | **High**, **Medium** or **Low** risk, or **Baseline checklist** if not yet learned  |
| Title                        | the next handoff, for example Build → Review                                        |
| Estimate                     | how often similar handoffs lost context                                             |
| Checklist                    | each item **Missing**, **In place** or **Can't be checked**, with evidence          |
| What usually goes wrong here | the most common signals for this handoff                                            |
| Copy handoff note            | a short text to paste into a comment. It contains no ticket text                    |
| Assign to an AI agent        | a separate checklist for agent handoffs, when agents are set up or there is history |
| Open Hindsight               | goes to the project page                                                            |

Fix what is missing and the panel re-checks the ticket. A Done ticket shows **Already done**. On a project that is not enabled, the panel offers **Preview with sample**.

## Rovo agent and MCP

Rovo features need a Jira site where Rovo is enabled. Everything else in this guide works without Rovo.

Ask questions in plain English. In Jira, pick the **Hindsight** agent in Rovo chat. From tools like Claude Code, connect over MCP ([setup](mcp.md)).

| You ask                                                   | Tool used              |
| --------------------------------------------------------- | ---------------------- |
| "What's likely to be missing if I move PROJ-123 forward?" | `get-handoff-brief`    |
| "Which handoff loses the most context?"                   | `find-leaky-handoffs`  |
| "Why does Define → Build lose context?"                   | `explain-handoff-edge` |
| "Are we getting better at handoffs?"                      | `get-handoff-trend`    |

Answers use the latest snapshot and your own Jira permissions. Nothing in Jira is changed.

## How the numbers are worked out

No AI model is used to score anything. The same history always gives the same result.

| Signal                | Points                                  |
| --------------------- | --------------------------------------- |
| Sent back or reopened | 35                                      |
| Clarification asked   | 15, plus 5 per extra question, up to 25 |
| Scope changed         | 15                                      |
| Reassigned            | 10 once, 15 if twice or more            |
| Flagged blocked       | 10                                      |

The score is capped at 100. Large bulk moves (20 or more by one person within a minute) are ignored.

- **n** is the number of handoffs behind a rate. Small `n` means less certainty.
- **95% confidence interval** is the range the true rate is likely to be in.
- A checklist item is **learned** only when both groups (with and without it) have at least 15 handoffs, the difference is at least 10 points, and it passes a statistical test that limits false findings.
- **Risk tier:** High means an estimate of at least 40% and 1.5 times the handoff's usual rate. Medium means at least 20% and 1.2 times. Otherwise Low.

Full detail and worked examples: [algorithms.md](algorithms.md).

## Privacy

Hindsight only reads Jira. Ticket text and comments are analysed in memory and thrown away. No data leaves Atlassian, and there are no per-person scores. The only account IDs it keeps are the AI agent IDs an admin types into Settings. Details: [security.md](security.md).

## Common questions

**Why is a handoff missing or unranked?** It may have fewer than 15 closed instances, or a status may be mapped to the wrong stage (Settings → Stage mapping).

**Why does the Guard say Baseline?** There is not enough history on that handoff yet, or nothing stood out.

**Why did nothing change after I saved settings?** Run **Sync now**.

**Why is "Pending" high?** Those handoffs are still inside the observation window.

**Does a high loss rate mean someone did badly?** No. It describes the handoff, not a person.

**Something failed.** See the [runbook](operations.md#runbook).
