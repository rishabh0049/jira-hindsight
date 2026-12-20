# ADR-0001: Backend TypeScript is bundled by esbuild into a generated entry (strategy B)

- **Status:** Accepted (live verification pending — spike S1)
- **Date:** 2026-12-17

## Context

Forge's default packaging compiles TypeScript with webpack, but community reports show `rootDir`/path-alias imports and whole-project type-checking can break deploys, and there is no official test runner. Forge's RFC-139 ("bring your own bundler") is proposed but not yet something to depend on.

## Decision

`scripts/build-backend.ts` bundles `src/handlers/index.ts` with esbuild (ESM, node24, `@forge/*` external, tsconfig paths honoured) into the gitignored `src/forge-entry.js`. Manifest handlers are `forge-entry.<export>`. Tests, scripts and the UI never reach Forge's bundler.

## Alternatives considered

Native `src/index.ts` handlers compiled by Forge's webpack (strategy A).

## Consequences

Deterministic output we control and can inspect; path aliases and strict tsconfig stay available. Cost: one extra build step (`npm run build:backend`) that CI and `forge deploy` must run first. Revisit when RFC-139 ships.
