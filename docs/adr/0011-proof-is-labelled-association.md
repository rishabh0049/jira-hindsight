# ADR-0011: The "proof" is an observational comparison, labelled as association

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Guard-exposed vs not-exposed handoffs differ in more than exposure (self-selection).

## Decision

The comparison reports both arms with n and Wilson CIs, a Newcombe interval for the risk difference, is hidden below MIN_SUPPORT per arm, and always says "association, not causation".

## Alternatives considered

Claim causal impact.

## Consequences

Intellectual honesty; reviewers can trust the numbers.
