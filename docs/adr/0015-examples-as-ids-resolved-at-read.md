# ADR-0015: Example issues are stored as numeric ids and resolved to keys at read time

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Storing keys in published digests would persist business identifiers that a viewer may not be allowed to see.

## Decision

Digests hold ≤ 10 numeric issue ids per edge. The resolver converts them to keys with an `asUser` search, which drops anything the viewer cannot browse, then shows ≤ 5.

## Alternatives considered

Store keys in digests (plan/04 §8 original).

## Consequences

Examples can never leak hidden issues. Cost: one extra `asUser` Jira call on edge-detail and brief paths (counted in the Guard budget of ≤ 3 calls).
