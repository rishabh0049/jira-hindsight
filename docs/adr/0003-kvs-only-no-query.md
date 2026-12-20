# ADR-0003: Storage is Forge KVS only; correctness never uses `query`

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Forge SQL's free tier (~1 h compute / 100k requests) is too tight, and `kvs.query` is eventually consistent while `kvs.get` is strongly consistent.

## Decision

All state lives in KVS under exact keys read with `get`/`transact`/`setIfAbsent`. We own sharding and the codec.

## Alternatives considered

Forge SQL; custom entities with indexes.

## Consequences

Strong reads and atomic publish. Cost: manual sharding, manual GC, a documented capacity cap (25k issues/project).
