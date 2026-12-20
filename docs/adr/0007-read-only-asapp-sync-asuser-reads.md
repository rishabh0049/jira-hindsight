# ADR-0007: Read-only app; sync runs asApp, interactive reads run asUser

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Posting comments or validating workflows needs write scopes (and workflow validators are Preview).

## Decision

Scopes are exactly `read:jira-work` and `storage:app`. Interactive reads use `asUser` so Jira enforces the viewer's permissions; the handoff note is copy-to-clipboard.

## Alternatives considered

Request write scopes to auto-post notes.

## Consequences

Smaller blast radius, easier admin approval, simpler security story. Cost: users paste the note themselves.
