# Accessibility

Target: WCAG 2.2 level AA for the Custom UI (project page and issue panel). This is a self-assessment (VPAT-lite), not a third-party audit. "Verified" means checked by an automated test that exists in this repository and was run; "pending" means the check is written down but has not been run.

## What is verified and what is pending

| Check                                                                                                                                                        | Status                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| axe-core in jsdom (`vitest-axe`), zero violations, **light and dark**, on the project page, flow map, edge drawer, settings, guard panel and state catalogue | **Verified by tests** in `static/ui/src/**` (`npm run test:ui`); helper `static/ui/tests/a11y.ts`                                                                                                                                                                                                      |
| Colour contrast                                                                                                                                              | jsdom has no layout, so axe's `color-contrast` rule is disabled there; contrast is asserted from design-token values in `static/ui/src/styles/tokens.test.ts` (text 4.5:1, borders and focus ring 3:1, both modes)                                                                                     |
| Keyboard flows (tabs, flow map, drawer/dialog focus trap and return, replay scrubber)                                                                        | Verified by component tests (`FlowMap.test.tsx`, `Tabs`, `interactive.test.tsx`, `ReplayTab.test.tsx`)                                                                                                                                                                                                 |
| `prefers-reduced-motion` in Replay                                                                                                                           | Verified by test (`ReplayTab.test.tsx`, EC-81); global CSS rule asserted by `tokens.test.ts`                                                                                                                                                                                                           |
| Forced colours CSS present                                                                                                                                   | CSS exists on buttons, switches, tabs, badges, banners, dialogs, cards, flow map; asserted in `tokens.test.ts` for `base.css` only. **Not visually verified**                                                                                                                                          |
| Playwright harness with axe in Chromium, Firefox, WebKit, 360 to 1440 px, real layout contrast                                                               | **Written, not run here.** The suite exists in `tests/e2e/ui/` (`a11y.spec.ts` axe light/dark, keyboard, viewport, visual specs), but browsers need system libraries that were not installed when this was written (see [testing.md](testing.md)), so it has **not been executed locally**; CI runs it |
| Screen readers (NVDA, JAWS, VoiceOver)                                                                                                                       | **Pending**, manual script below                                                                                                                                                                                                                                                                       |
| Inside the real Jira iframe                                                                                                                                  | **Pending** (spike S3)                                                                                                                                                                                                                                                                                 |

## Conformance statement (summary)

| WCAG area                    | Implementation                                                                                                                                     | Level                                          |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 1.1.1 Text alternatives      | charts are SVG with accessible names; the flow map always has a real sortable table as the described alternative; icons are decorative or labelled | supported (automated)                          |
| 1.3.1 Info and relationships | semantic headings, tables, lists; `role="tablist"` with arrow navigation; labelled form fields                                                     | supported (automated)                          |
| 1.4.1 Use of colour          | loss level is encoded by text (`rate · n`) and stroke patterns (`LossPatternDefs`), never colour alone                                             | supported (design, partly tested)              |
| 1.4.3 / 1.4.11 Contrast      | tokens verified numerically; falls back to Atlassian `--ds-*` tokens when present                                                                  | supported (token test), pending on real render |
| 1.4.4 / 1.4.10 Reflow        | table-only view on tiny viewports (EC-84)                                                                                                          | supported (test), pending cross-browser        |
| 2.1.1 / 2.1.2 Keyboard       | all controls reachable; dialogs trap focus and release on Escape                                                                                   | supported (tests)                              |
| 2.4.3 / 2.4.7 Focus          | roving tabindex, visible focus ring of at least 2 px, focus returns to the trigger                                                                 | supported (tests, tokens)                      |
| 2.5.8 Target size            | 24 px minimum target asserted in `tokens.test.ts`                                                                                                  | supported                                      |
| 2.2.2 Pause, stop, hide      | Replay has pause; no auto-start under reduced motion                                                                                               | supported                                      |
| 3.3.x Errors                 | inline errors with `role="alert"`, text instructions, conflict banner with reload                                                                  | supported (tests)                              |
| 4.1.3 Status messages        | polite live regions for sync progress, copy, table sorting, tag lists, replay position                                                             | supported (tests)                              |

Known limitations: the iframe title and document language rely on the Forge host and the `locale` from the Forge context; the Replay animation is canvas-free SVG but still decorative motion for some users; a manual screen-reader pass has not been done.

## Keyboard map

| Context                                             | Keys                       | Action                                                        |
| --------------------------------------------------- | -------------------------- | ------------------------------------------------------------- |
| Tabs (Overview, Handoffs, Replay, Trends, Settings) | Left / Right, Home, End    | move between tabs (wraps); Tab enters the panel               |
| Flow map edges                                      | Arrow keys, Home, End      | move focus between edges (roving tabindex)                    |
| Flow map edge                                       | Enter or Space             | open edge details; Escape hides the tooltip                   |
| Edge drawer / dialogs                               | Tab, Shift+Tab, Escape     | focus trapped; Escape closes and returns focus to the trigger |
| Replay scrubber                                     | Left / Down, Right / Up    | minus / plus 1 hour                                           |
| Replay scrubber                                     | Page Down / Page Up        | minus / plus 1 day                                            |
| Replay scrubber                                     | Home / End                 | start / end                                                   |
| Tag list (agent accounts, lexicon)                  | Enter                      | add the typed value                                           |
| Tooltips                                            | Escape                     | dismiss                                                       |
| Tables                                              | Enter on a sortable header | sort; result is announced                                     |

## Reduced motion and forced colours

- `base.css` sets near-zero animation and transition durations under `prefers-reduced-motion: reduce`; Replay reads the query live (`useReducedMotion`) and does not auto-play.
- Under `forced-colors: active` focus uses the `Highlight` system colour and links `LinkText`; components restore borders that backgrounds would otherwise hide.
- Colour mode follows Atlassian's `data-color-mode` (`light`, `dark`, `auto`) and `prefers-color-scheme`, observed live.

## Manual screen-reader script

Run with NVDA + Firefox, VoiceOver + Safari, and (if available) JAWS + Chrome, light and dark mode, 200 % zoom.

1. Project page: the page title and the tab list are announced; "Overview, tab 1 of 5, selected". Arrow to Handoffs.
2. Overview: KPI values are read with labels and sample size n; the snapshot chip announces age; the stale or sample banner is announced once.
3. Flow map: Tab into the map, arrow between edges. Each edge announces rate, n, volume and rank. Enter opens the drawer: focus moves into it and Escape returns focus to the same edge.
4. Handoffs table: header sort announces direction; rows read in logical order.
5. Edge drawer: signals, learned checklist and evidence text are read; example keys are links.
6. Replay: Play announces state; the scrubber announces the date; arrow keys step; no sound or flashing; with reduced motion nothing animates.
7. Trends: chart has a name and a table or text alternative; the proof card says "association, not causation".
8. Settings: every field has a label and hint; submit a bad value and confirm the error is announced; save with a stale version and confirm the conflict banner is announced and reachable.
9. Issue panel (Guard): the tier, missing items and "Copy handoff note" are reachable; after copy, "Copied" is announced.
10. Record the reader, browser, result and any defects in the release notes.
