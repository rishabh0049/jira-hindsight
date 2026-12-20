# ADR-0005: Immutable per-chunk results with a single-writer finalizer

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Concurrent read-modify-write on shared shards loses updates when there is no compare-and-swap.

## Decision

Each chunk writes its own immutable `chunk:{run}:{n}` key; one finalizer merges them. Progress is derived by probing chunk keys, never by incrementing a shared counter.

## Alternatives considered

Concurrent RMW on shards.

## Consequences

Safe under at-least-once, unordered delivery. Cost: the finalizer reads all chunk keys (bounded ≈ 500 × ≤ 150 KB).
