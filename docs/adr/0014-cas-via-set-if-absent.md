# ADR-0014: Compare-and-swap built on `setIfAbsent` claim keys

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

KVS `transact` has no conditional writes (`keyPolicy` exists only on `kvs.set`), so the plan's "version check inside a transact" cannot be atomic. Two admins saving settings, or two finalizers publishing, could both pass a read-then-write check.

## Decision

Settings: claim key `cfg:v:{PK}:{n+1}` is created with `FAIL_IF_EXISTS` and a 60 s TTL; exactly one writer wins version n+1. Publish: claim key `pub:{PK}:{seq}` (value = runId) is created before the manifest `transact`; a second finalizer of a different run aborts with CONCURRENT_PUBLISH, a re-delivery of the same run may proceed (publication is deterministic). The sync lease uses the same primitive.

## Alternatives considered

Read-then-write checks; external locking.

## Consequences

Real mutual exclusion on a store without CAS. Residual risk: `FAIL_IF_EXISTS` semantics for expired-but-unswept keys are unverified (spike S4); all uses are defence-in-depth on top of idempotent, immutable writes.
