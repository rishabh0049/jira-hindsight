# ADR-0017: Default manifest omits the development-only dynamic web trigger

- **Status:** Accepted
- **Date:** 2026-12-19

## Context

Hindsight targets Runs on Atlassian eligibility: no egress, no remotes, CSP-clean Custom UI. Official Forge docs (web trigger module, updated 2026-10-13) state that **dynamic web triggers make an app ineligible** and that untyped web triggers default to dynamic. Static web triggers can return only predeclared canned bodies, so they cannot carry the live e2e snapshot JSON.

The live API e2e suite needs a development-only HTTP hook (`POST /reset`, `/enable`, `/clock`, `/sync`, `GET /snapshot`) that returns runtime JSON. That hook is gated by `E2E_TOKEN` and answers 404 when the variable is unset, but the **manifest module itself** is what eligibility inspects.

## Decision

- `manifest.yml` (staging/production/default) has **no** `webtrigger` module and no `e2e-webtrigger` function.
- `manifest.e2e.yml` is the development overlay: same app plus the v2 dynamic `e2e-hooks` trigger.
- `npm run check:scopes` fails if any web trigger is dynamic or untyped.
- Live e2e CI copies `manifest.e2e.yml` over `manifest.yml` before `forge deploy -e development`. Production/release workflows keep the default manifest.

## Alternatives considered

- Keep the dynamic trigger in the default manifest and drop the Runs on Atlassian claim.
- Convert the trigger to `static` and abandon snapshot assertions in live e2e.

## Consequences

Production can be eligibility-checked without the e2e hook. Live e2e requires deploying the overlay on development only. Judges installing the sharing link never receive the web trigger.
