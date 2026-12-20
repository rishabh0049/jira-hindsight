# ADR-0008: Custom UI with hand-built SVG; no chart libraries

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

The flow map and replay are impossible in UI Kit; chart libraries bloat the bundle and fight CSP.

## Decision

React 19 + Vite, `d3-scale`/`d3-shape` only, CSS Modules, system fonts, no inline script/style.

## Alternatives considered

UI Kit; Recharts/Chart.js.

## Consequences

Small CSP-safe bundle (budget 250 kB gzip) and full control over accessibility. Cost: we own the a11y work.
