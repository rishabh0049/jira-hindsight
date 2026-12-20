# ADR-0009: Poll-based incremental sync (daily + manual); no product-event triggers

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

`avi:jira:updated:issue` volume is compute cost; analytics do not need real time.

## Decision

A daily scheduled trigger and a manual Sync now. Incremental discovery uses relative JQL (`updated >= -Nh`) with a 1 h overlap.

## Alternatives considered

Event-driven incremental updates.

## Consequences

Simple failure model and predictable cost. Cost: data is up to 24 h stale (surfaced with a stale chip and Sync now).
