# ADR-0004: Copy-on-write versioned blocks with an atomic manifest pointer

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Updating shards in place lets readers observe half-written state and makes crashes dangerous.

## Decision

Blocks and digests are immutable, versioned by key. A single `transact` flips the manifest to the new snapshot. Readers read the manifest once, then the exact keys it names.

## Alternatives considered

In-place shard updates.

## Consequences

Snapshot isolation: a reader sees snapshot N or N+1, never a mix; crashes leave only orphans that GC removes. Cost: extra writes (mitigated by gzip and touched-shard-only rewrites).
