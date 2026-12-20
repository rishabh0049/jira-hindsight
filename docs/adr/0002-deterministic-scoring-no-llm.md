# ADR-0002: Scoring is deterministic; no LLM in the core

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Loss detection could be done by an LLM classifying ticket text. Forge LLM has no free quota, results would be non-reproducible, and judges' sites may not have it.

## Decision

All scoring is lexical/structural and explainable (bounce, reopen, clarify, scope, reassign, blocked). The Rovo agent only narrates structured results.

## Alternatives considered

LLM-classified clarity/loss.

## Consequences

Free to run, reproducible, unit-testable with goldens, and every number shows its evidence. Limitation: clarification detection is a `?`/lexicon heuristic (documented, pluggable lexicon).
