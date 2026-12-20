# ADR-0006: Chunked queue pipeline with a per-project concurrency bulkhead

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

A single long function hits the 900 s cap; per-issue events exceed push limits; unbounded parallelism bursts Jira.

## Decision

≤ 50 issues per chunk event, `concurrency {key: sync:{PK}, limit: 3}`, deadline-aware requeue at 80% of the function timeout.

## Alternatives considered

One long-running function; one event per issue.

## Consequences

Resumable units, respect for Jira burst limits and the 50-events/200 KB push limits. Cost: an explicit run state machine.
