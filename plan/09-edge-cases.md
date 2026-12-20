# 09 — Edge-Case Register

Every row has expected behaviour and a test. Test IDs: `U-`=unit, `I-`=integration, `FT-`=fault, `UI-`=UI, `E-`=e2e, `SEC-`=security. Add rows as new cases are found; **never delete a row without a replacement**.

## A. Data & Jira semantics
| ID | Case | Expected behaviour | Test |
|----|------|--------------------|------|
| EC-01 | Project with 0 issues / no eligible issues | Snapshot published with empty edges; UI empty state with guidance | I-sync-empty, UI-empty |
| EC-02 | Issue with no changelog | No handoffs; counted as analysed | U-detect-nochange |
| EC-03 | Status renamed/merged/deleted after use | Map by **status id** + current status list; unknown id → category fallback; surfaced as unmapped | U-stage-unknown |
| EC-04 | Workflow changed mid-life (different status sets) | Stage mapping by id across workflows; no crash | U-detect-workflowchange |
| EC-05 | Issue moved between projects (key/project change) | Attributed to current project; pre-move events with foreign statuses mapped via fallback; flagged `moved` and pre-move handoffs excluded | U-detect-moved |
| EC-06 | Events with identical timestamps | Order by `(at, historyId)`; deterministic | U-order-tie |
| EC-07 | Ping-pong (forward/back repeatedly) | Each forward = new instance; windows truncated by next forward; bounce counted per window | U-detect-pingpong |
| EC-08 | Window not closed (recent handoff) | `pending`; excluded from rates; shown count | U-window-pending |
| EC-09 | Reopen of Done, multiple times | First reopen per window = `reopen`; later forward again = new instance | U-sig-reopen |
| EC-10 | Bulk board cleanup (≥20 moves by one actor in 60 s) | Instances `bulk` (sticky), excluded from rates/learning/replay | U-bulk, I-bulk-incremental |
| EC-11 | Issue created directly in later stage | No handoff from creation | U-detect-create |
| EC-12 | Resolution "Won't Do/Duplicate/…" on done | Excluded from handoffs | U-detect-resolution |
| EC-13 | Epics, sub-tasks, other types | Default include Story/Task/Bug/Improvement; others via settings | U-types |
| EC-14 | Team-managed vs company-managed field differences | Missing field ⇒ feature `detect=0` (not "missing") | U-feature-detect |
| EC-15 | Custom field renamed/deleted | Use `fieldId`, fallback name; deleted ⇒ undetectable | U-feature-field |
| EC-16 | Huge changelog (>1000 histories) | Newest 1000 processed, `truncated` flag, still valid | U-normalize-trunc |
| EC-17 | ADF comments nested; code blocks/quotes/URLs with `?` | Stripped before question counting | U-clarify-adf |
| EC-18 | Restricted/hidden comments | Not visible ⇒ not counted; documented under-count | I-comments-restricted |
| EC-19 | Customer (JSM) authored comments | Excluded from clarify by default | U-sig-customer |
| EC-20 | Bot/automation comments | Excluded, except agent authors on `→agent` edges | U-sig-bot-agent |
| EC-21 | Handoff actor comments on own handoff | Excluded (`author ≠ actor`) | U-sig-actor |
| EC-22 | Non-English/sarcastic comments | `?` heuristic + pluggable lexicon; limitation documented | U-clarify-i18n |
| EC-23 | Description edited by import/bulk | Requires length delta threshold; tiny edits ignored | U-sig-scope |
| EC-24 | Assignee null→x / x→null / deactivated users | Counted as assignee events; tokens only | U-sig-reassign |
| EC-25 | Agent identity ambiguous (S5) | `accountType==='app'` OR configured list; unit tests both | U-agent-detect |
| EC-26 | Flag field name differences | Match by name `Flagged` & `fieldtype`; absent ⇒ blocked undetectable | U-sig-flag |
| EC-27 | Deleted issues / issues moved out | Incremental can't see; weekly full sync clears | I-full-weekly |
| EC-28 | Jira search eventual consistency | 1 h overlap on incremental discover | I-discover-overlap |
| EC-29 | JQL timezone ambiguity | Only relative durations (`-Nd`, `-Nh`) used | U-jql-build |
| EC-30 | Projects where app user can't browse | `PROJECT_INACCESSIBLE` with remedy; previous snapshot retained | FT-11 |
| EC-31 | Weekend/holiday windows | Wall-clock windows (documented); business-hours calendar is v2 | docs |
| EC-32 | Leap days/DST | UTC epoch everywhere; weekly buckets Monday UTC | U-trends-dst |

## B. Distributed/runtime
| ID | Case | Expected | Test |
|----|------|----------|------|
| EC-40 | Duplicate/out-of-order queue delivery | Idempotent chunks; identical snapshot | FT-01/02 |
| EC-41 | Two users click Sync / scheduler overlaps | One run; `ALREADY_RUNNING` | FT-05 |
| EC-42 | Function timeout approaching | Deadline-aware requeue | FT-12 |
| EC-43 | Rate-limit quota exhausted | Pause/resume; no data loss | FT-07 |
| EC-44 | Settings changed mid-run | Run pinned to hash; UI banner | FT-16 |
| EC-45 | Value size cap exceeded | `STORAGE_LIMIT`; nothing published | FT-15 |
| EC-46 | GC deletes keys during read | Re-read manifest once | FT-18 |
| EC-47 | Corrupt/unknown-version block | `CORRUPT_BLOCK`/`NOT_SYNCED`; old snapshot served | FT-13 |
| EC-48 | Crash between block write and publish | Old snapshot served; orphans GC'd | FT-04 |
| EC-49 | Scheduler duplicates | Lease dedupe | FT-05 |
| EC-50 | Queue event > 200 KB or push limits | Chunk sizing + batch splitting by bytes | U-queue-batch |
| EC-51 | Stuck run | Watchdog | FT-17 |
| EC-52 | 500 events/min push limit with many chunks | Staggered `delayInSeconds` | I-queue-stagger |

## C. Permissions, security, Rovo/MCP
| ID | Case | Expected | Test |
|----|------|----------|------|
| EC-60 | User without Browse requests analytics | `FORBIDDEN`, no data | SEC-04 |
| EC-61 | Examples include restricted issues | Dropped via asUser search | SEC-05 |
| EC-62 | Non-admin enable/save/purge | `FORBIDDEN` | SEC-08 |
| EC-63 | Hallucinated/invalid Rovo inputs | Structured `VALIDATION`; no crash | I-rovo-validate |
| EC-64 | Prompt-injection strings in ticket text | Never appear in tool outputs | SEC-06 |
| EC-65 | MCP external exposure disabled / consent missing | Clear remedy message; docs | I-rovo-remote |
| EC-66 | Oversized tool output | Truncated with flag ≤50 KB | I-rovo-size |
| EC-67 | Rovo unavailable on site | UI works; Rovo CTA hidden | UI-norovo |
| EC-68 | Webtrigger in production | 404 for all routes | SEC-09 |
| EC-69 | `forge install --upgrade` after scope change | Documented re-consent; scopes allowlist test | manifest test |
| EC-70 | Uninstall/reinstall | Fresh state; `NOT_SYNCED`; no crash on missing keys | I-reinstall |

## D. UI/UX
| ID | Case | Expected | Test |
|----|------|----------|------|
| EC-80 | Dark/light theme switch live | Tokens update; contrast AA | UI-theme |
| EC-81 | Reduced motion | No autoplay; step mode | UI-motion |
| EC-82 | Screen reader on flow map | Table alternative + labels | UI-axe |
| EC-83 | Clipboard blocked | Fallback textarea | UI-copy-fallback |
| EC-84 | Tiny viewport (panel 320 px) | Single column, no overflow | UI-responsive |
| EC-85 | Long stage/status names | Truncate with title/tooltips | UI-longnames |
| EC-86 | Locale/timezone differences | Formatting via context locale/timezone | UI-format |
| EC-87 | Sample vs live confusion | Persistent banner; never mixed | UI-sample |
| EC-88 | Stale snapshot (>24 h) | Stale chip + Sync CTA | UI-stale |
| EC-89 | CONFLICT on settings save | Reload CTA, no overwrite | UI-conflict |
| EC-90 | Browser Safari/Firefox iframe quirks | Cross-browser e2e | E-ui-matrix |
