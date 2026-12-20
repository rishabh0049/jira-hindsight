# ADR-0012: No per-person data; actors exist only as transient tokens

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Leaderboards of who causes loss are unethical, legally risky and unnecessary for the goal.

## Decision

accountIds are HMAC'd into 8-byte tokens used only inside `chunk:*` records (7-day TTL) to implement actor-exclusion and bulk detection, and are stripped before anything is published. The app measures handoffs, not people.

## Alternatives considered

Per-person analytics.

## Consequences

Easier approval and GDPR data minimisation. Cost: we can't show "who" — by design.
