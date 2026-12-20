# ADR-0010: Per-project settings use optimistic concurrency

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Last-write-wins silently discards another admin's changes.

## Decision

Settings carry a `version`; a save must present `expectedVersion`. The check is a real compare-and-swap (see ADR-0014).

## Alternatives considered

Last-write-wins.

## Consequences

No silent overwrites; the UI shows a CONFLICT banner with a reload action.
