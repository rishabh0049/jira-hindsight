---
name: handoff-review
description: Review a Jira work item before it is handed to the next stage or to an AI agent. Use when the user asks what is missing, whether an item is ready to hand off, or how risky a handoff is. Combines the item's handoff brief with the edge-level history.
allowed-tools: get-handoff-brief explain-handoff-edge
---

1. Call get-handoff-brief with the issue key.
2. If tier is High or Medium, call explain-handoff-edge for edgeId to cite the evidence.
3. Report: tier, missing items ranked by evidence, estimate vs complete-ticket rate (with n), one suggested addition.
4. If baseline=true say it is a generic checklist, not learned from this site.
