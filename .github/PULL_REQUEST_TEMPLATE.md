## What & why

<!-- One or two sentences. Link the requirement / edge-case IDs (FR-xx, NFR-xx, EC-xx) this touches. -->

## Checklist

- [ ] `npm run verify` is green locally (typecheck · lint · tests · coverage · build · checks)
- [ ] Tests added/updated for new behaviour (unit + fault/security where relevant); edge-case register updated (`plan/09`)
- [ ] Permission scopes unchanged (`npm run check:scopes`) — if changed: major-version note in CHANGELOG + re-consent warning in README
- [ ] No free text / PII added to storage, logs or tool outputs; new inputs validated server-side (zod)
- [ ] Accessibility: keyboard + screen-reader reviewed for UI changes; axe clean in light & dark
- [ ] Docs / ADR updated if a design decision changed
