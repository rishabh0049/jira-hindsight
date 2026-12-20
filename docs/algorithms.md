# Algorithms

Everything in `src/core` is pure and deterministic: no clock, no randomness, no I/O. Constants live in `src/shared/vocab.ts` (`CONSTANTS`). Every number in a worked example below was **computed by running the real functions** (not by hand); the goldens are also pinned in `tests/unit/core/**`.

| Step                      | Module                                            | Output                                                   |
| ------------------------- | ------------------------------------------------- | -------------------------------------------------------- |
| 1. Stage mapping          | `core/stages`                                     | Jira status id to stage                                  |
| 2. Normalisation          | `core/changelog/normalize.ts`                     | `NormIssue` (ids, counts, lengths, tokens; no free text) |
| 3. Feature reconstruction | `core/changelog/reconstruct.ts`                   | feature bitmasks at time T                               |
| 4. Handoff detection      | `core/handoff/detect.ts`                          | forward moves and agent assignments                      |
| 5. Windows and censoring  | `core/handoff/window.ts`                          | observation window, closed or pending                    |
| 6. Signals                | `core/handoff/signals.ts`                         | six loss signals per handoff                             |
| 7. Scoring                | `core/handoff/score.ts`                           | integer 0 to 100                                         |
| 8. Bulk exclusion, merge  | `core/handoff/bulk.ts`, `core/aggregate/merge.ts` | sticky `bulk` and `exposed`                              |
| 9. Aggregation            | `core/aggregate`                                  | edges, Wilson CIs, trends, proof                         |
| 10. Learned checklist     | `core/aggregate/checklist.ts`                     | z-test, Benjamini-Hochberg                               |
| 11. Brief                 | `core/guard`                                      | tier, missing items, note                                |
| 12. Codec                 | `core/codec`                                      | `h1.<crc32>.<base64>`                                    |
| 13. Sample generator      | `core/sample`                                     | deterministic demo project                               |

Global constants: window 72 h (1 to 336), loss threshold 25 (5 to 60), lookback 90 d (14 to 365), `MIN_SUPPORT` 15, FDR q 0.10, `MIN_RISK_DIFFERENCE` 0.10, bulk = 20 moves by one actor in 60 s, 25,000 issues per project, 50 issues per chunk, 32 shards, at most 5 questions counted, at most 1,000 histories per issue, at most 5 example keys shown.

## 1. Stage mapping

Stages in order: `define` 10, `build` 20, `review` 30, `verify` 40, `release` 50, `done` 60. `agent` is virtual and only ever a handoff **target**.

Precedence per status: (1) admin override by status **id**; (2) first matching name rule; (3) status category (`new` to define, `indeterminate` to build, `done` to done), flagged _unmapped_. Names are normalised: NFKC, trimmed, lower-cased, typographic apostrophes folded, whitespace collapsed.

Rules in order (first match wins): `done` is an anchored exact list (done, closed, resolved, complete(d), cancel(l)ed, won't do, rejected, duplicate); anchored `selected for development` or `ready for development` is define; then substring rules for release, verify, review (`\bpr\b` whole word), build, and last define (backlog, to do, open, new, triage, analys, refine, design, proposed, icebox, reopened ...).

| Status name                 | Stage        | Why                                       |
| --------------------------- | ------------ | ----------------------------------------- |
| In Progress                 | build        | rule build                                |
| Code Review                 | review       | contains `review`                         |
| QA Testing                  | verify       | contains `qa` / `test`                    |
| Selected for Development    | define       | anchored rule, beats `develop` in build   |
| Won’t Do (curly apostrophe) | done         | folded to `won't do`                      |
| Awaiting Approval           | review       | contains `approval`                       |
| Retest                      | verify       | substring `test` (documented quirk)       |
| Ready for Release           | release      | contains `release`                        |
| Blocked, Needs Info         | none by name | category fallback, reported as _unmapped_ |

With an override `{ "3": "review" }`, a catalogue `To Do, In Progress, Blocked, Peer Review, Done` maps to define, build, **review (override)**, review, done. Substring rules can misfire (for example `inactive` contains `active`); admins fix those per status in Settings.

## 2. Normalisation

`normalizeIssue(rawIssue, histories, comments, ctx)` is the only place that sees free text. It measures and discards:

| Input                 | Kept                                                       | Discarded |
| --------------------- | ---------------------------------------------------------- | --------- |
| description, AC field | length, "looks like acceptance criteria" flag              | text      |
| summary               | change events (lengths)                                    | text      |
| comment body (ADF)    | count of questions (0 to 5)                                | text      |
| accountId             | `ctx.tokenize` output (HMAC token), "is an app/agent" flag | id        |

Rules: events are ordered by (timestamp, numeric history id, index); duplicate history ids from page overlap are ignored; moved issues (project or key change) drop pre-move events and set `moved`; more than 1,000 histories keeps the newest and sets `truncated`; missing `created` falls back to the earliest activity. A question is counted per sentence that ends in `?`, `？`, `؟`, contains `¿`, or matches the clarification lexicon; code blocks, inline code and URLs are removed first, then the remaining text is NFKC-normalised so compatibility characters still match. `"Not sure about this. See https://x.y/z?a=b"` counts 1 (lexicon hit, URL ignored); `"Done."` counts 0; five distinct question-like sentences hit the cap of 5.

Agent identity: an assignee is an agent iff its accountId was ever seen with `accountType === "app"` or is in the admin list `agentAccountIds` (spike S5 may refine).

## 3. Feature reconstruction

"What did this issue look like at the handoff?" is answered from the current state plus the event log (no re-fetching).

| Timeline                                                     | State at T                                                                                      |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| length (description, AC)                                     | `toLen` of the last event with `at <= T`; else `fromLen` of the first later event; else current |
| presence (assignee, estimate, parent)                        | same rule on `toSet`/`fromSet`                                                                  |
| count (components, fix versions, labels, links, attachments) | `current - sum(delta of events with at > T)`, clamped to 0                                      |

An event at exactly T has already happened. A feature with no timeline is **undetectable** (bit absent from `detect`) and is never treated as "missing" (for example components in a project type that has none).

Ten features: `description_ok` (80+ characters), `acceptance_criteria` (AC field non-empty, or description has the phrase), `estimate`, `component`, `fix_version`, `labels`, `issue_links`, `attachment`, `parent_link`, `assignee_set`. Masks are u16 bitmasks over this order.

## 4. Handoff detection

- Forward status moves (`order(to) > order(from)`) are handoffs; backward and intra-stage moves are not. Skipped stages are kept (`define>verify`).
- Creation into a later stage is not a handoff (no prior status event).
- A move into `done` whose resolution is excluded (default: Won't Do, Duplicate, Cannot Reproduce, Rejected, Declined, Obsolete) is not a handoff.
- Assigning an issue to an agent is a handoff `<stage at that time> > agent`; never from `done`.
- Identity is `(issueId, at, from, to)`; duplicates are dropped; the output is sorted by `(at, from, to)`.

## 5. Windows and censoring

```
windowEnd(i) = min(i.at + W, nextHandoffAt(i))       closed(i) = now >= windowEnd(i)
```

`nextHandoffAt` is the next instance of the same issue (any edge) with a **strictly greater** `at`. Pending instances are stored (so they close on a later sync) but excluded from every rate. A stored pending instance is closed at merge time once `now >= min(at + W, next later handoff)`.

## 6. Signals

Events count only if `h.at < t <= windowEnd` (strictly after the handoff; the window end is inclusive).

| Signal     | Rule                                                                                                                                                                                |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bounce`   | status move to a stage earlier than the target (for `>agent`: earlier than the stage handed off from), not a reopen                                                                 |
| `reopen`   | target is `done` and a move leaves `done`; wins over bounce                                                                                                                         |
| `clarify`  | sum of questions in comments by `atlassian` authors other than the handoff actor (on `>agent` edges also agent authors; on other edges configured agents are excluded); capped at 5 |
| `scope`    | description or AC length change `>= max(20, 10 % of old length)` (integer test), or any summary change                                                                              |
| `reassign` | number of assignee events in the window; an assignee event exactly at the next handoff's instant belongs to that handoff                                                            |
| `blocked`  | a flag event with `set = true`                                                                                                                                                      |

## 7. Scoring

Integer percentage points (no float summation):

| Signal                   | Points                  |
| ------------------------ | ----------------------- |
| bounce or reopen (once)  | 35                      |
| clarify, q questions     | `min(25, 15 + 5·(q-1))` |
| scope                    | 15                      |
| reassign, n = 1 / n >= 2 | 10 / 15                 |
| blocked                  | 10                      |

`score = min(100, sum)`; loss event = closed, not bulk, `score >= lossThreshold` (default 25).

Golden cases (computed with `scoreInstance`; pinned as `G-SC-*`):

| Signals                                               | Score    | Loss at 25? |
| ----------------------------------------------------- | -------- | ----------- |
| none                                                  | 0        | no          |
| clarify q=1                                           | 15       | no          |
| clarify q=1 + scope                                   | 30       | yes         |
| bounce                                                | 35       | yes         |
| clarify q=2 + scope + reassign n=1                    | 45       | yes         |
| clarify q=5                                           | 25 (cap) | yes         |
| reopen + clarify q=3 + scope + reassign n=2 + blocked | 100      | yes         |

### Worked example A: one issue end to end

Issue `PROJ-1`, `T0 = 2026-01-05T10:00Z`, window 72 h. Changelog: at +24 h alice moves To Do to In Progress; at +30 h bob edits the description from 36 to 140 characters; at +30 h 1 min bob comments "Could you clarify the target? What do you mean by "fast"?"; at +40 h bob reassigns to carol; at +120 h alice moves In Progress to In Review.

| Step              | Result                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Normalise         | 2 status events; scope event `description 36 to 140`; comment with `questions = 2`, author type atlassian                      |
| Detect            | `define>build` at +24 h, `build>review` at +120 h                                                                              |
| Window of #1      | `min(24 + 72, 120) = 96 h` closed at `now = +400 h`                                                                            |
| Signals of #1     | clarify (q=2), scope (\|140-36\| = 104 >= max(20, 3.6)), reassign (n=1); bob is not the actor alice                            |
| Score of #1       | 20 + 15 + 10 = **45**, a loss                                                                                                  |
| Features at +24 h | present: labels, assignee_set; **missing**: description_ok (36 < 80), acceptance_criteria; undetectable: estimate, parent_link |
| #2 `build>review` | no signals, score 0; features present now include description_ok and acceptance_criteria                                       |

### Worked example B: bounce, truncation, reopen, exclusions

Same issue shape; at +24 h define to build, at +30 h back to define, at +36 h define to build again, at +50 h build to done (resolution Done), at +60 h reopened.

| Instance               | Window end                                                             | Signals                 | Score |
| ---------------------- | ---------------------------------------------------------------------- | ----------------------- | ----- |
| `define>build` @ +24 h | `min(96, 36) = 36 h` (cut by the next handoff)                         | bounce (the +30 h move) | 35    |
| `define>build` @ +36 h | `min(108, 50) = 50 h`                                                  | none                    | 0     |
| `build>done` @ +50 h   | `122 h`; at `now = +100 h` still **pending**, closed at `now = +200 h` | reopen (not bounce)     | 35    |

With resolution "Won't Do" the `build>done` move is not a handoff and only `define>build` remains. Assigning to an `app` account at +30 h yields an extra `build>agent` handoff at +30 h.

### Bulk exclusion and sticky merge

A chunk tags each instance with `bk = HMAC(salt, actor, floor(at / 60 s))` (16 hex characters, chunk-only). The finalizer sums tokens over **all** chunks; a token with at least 20 instances marks them `bulk` (excluded from rates, learning and replay). `bk` is stripped before publication. `bulk` and `exposed` are **sticky**: re-processing an issue keeps either flag once set. Example: stored `{bulk: true, exposed: true, score 35}` merged with a fresh `{score 50}` for the same `(issue, at, from, to)` gives `{bulk: true, exposed: true, score: 50}`.

## 8. Aggregation, Wilson, trends and proof

Eligible set per edge: `closed && !bulk && at >= now - lookback`. Per edge: `n`, `k` (losses), `rate = k/n`, mean score, per-signal rates, `pending`, volume per week, trend. Edges with `n < 15` are _low volume_ and unranked. **Hotspot rank** = descending `n × meanScore` (an exact integer, the score sum), then rate (integer cross-multiplication), then id.

### Wilson score interval (95 %, z = 1.959964)

`p = k/n; d = 1 + z²/n; c = (p + z²/2n)/d; h = z·sqrt(p(1-p)/n + z²/4n²)/d; CI = [c-h, c+h]`. `n = 0` gives no interval; `k = 0` and `k = n` pin the end point exactly.

| k / n   | Interval         |
| ------- | ---------------- |
| 5 / 20  | [0.1119, 0.4687] |
| 0 / 10  | [0, 0.2775]      |
| 10 / 10 | [0.7225, 1]      |
| 30 / 90 | [0.2445, 0.4358] |

### Weekly trends

Buckets are **Monday 00:00 UTC** (integer arithmetic on epoch milliseconds, immune to DST and host time zone): `2026-12-17T15:00Z` and `2026-12-14T00:00Z` fall in the week starting `2026-12-14`; `2026-12-13T23:59:59Z` in `2026-12-07`. At most 26 weeks. A week is _partial_ if `weekEnd + window > now` (some of its handoffs are still open). Edge trend compares the last 30 days with the previous 60 days and is hidden unless both arms have 15 or more instances.

### Proof (observational association, ADR-0011)

Only instances at or after the first-ever Guard exposure (`gi:{PK}`) are compared; both arms need 15 or more. Risk difference `kE/nE - kU/nU` with a **Newcombe hybrid-score interval** (method 10): `[d - sqrt((pE - lE)² + (uU - pU)²), d + sqrt((uE - pE)² + (pU - lU)²)]`, where `[l, u]` are Wilson bounds. Example: exposed 12 / 60 (20.0 %) vs unexposed 30 / 90 (33.3 %): `d = -0.1333`, 95 % interval `[-0.2644, 0.0142]`. The interval includes 0, so the UI shows the difference but no claim. It is always labelled _association, not causation_: viewers choose to open the Guard.

## 9. Learned checklist

Per edge, over eligible instances, for each feature **detectable** on the instance:

1. Count `nP, kP` (present) and `nM, kM` (missing); `k` counts losses.
2. Exclude **degenerate** features from the hypothesis family: undetectable (no instance), prevalence `nP/(nP+nM)` outside [0.05, 0.95], or `nP < 15` or `nM < 15`.
3. One-sided pooled two-proportion z-test, H1 "missing loses context more often": `p = (kP+kM)/(nP+nM); se = sqrt(p(1-p)(1/nP + 1/nM)); z = (rateM - rateP)/se; pval = 1 - Φ(z)`; `se = 0` gives `z = 0, pval = 1`.
4. **Benjamini-Hochberg** at q = 0.10 over the m tested features: sort p ascending, find the largest i with `p(i) <= q·i/m`, reject ranks 1..i.
5. Keep an item only if significant **and** risk difference `rateM - rateP >= 0.10`.
6. Risk ratio with continuity correction: `((kM + 0.5)/(nM + 1)) / ((kP + 0.5)/(nP + 1))`.
7. No kept item: the edge is **baseline** (generic checklist by target stage, labelled "not learned yet").

Z-test golden: `kP=10, nP=50, kM=20, nM=40` gives `z = 3.000`, `p = 0.001350`. BH golden: p = [.001, .01, .03, .04, .2], m = 5, q = .10: thresholds .02, .04, .06, .08, .10, so the first four are significant (rank 5: .2 > .10).

### Worked example C: learning one item

An edge `define>build` with 90 closed instances; features `description_ok` (D) and `estimate` (E) detectable everywhere, 8 others undetectable.

| D       | E       | n   | losses |
| ------- | ------- | --- | ------ |
| present | present | 25  | 5      |
| present | missing | 25  | 5      |
| missing | present | 20  | 10     |
| missing | missing | 20  | 10     |

`description_ok`: present 10 / 50 (20 %), missing 20 / 40 (50 %): `z = 3.0`, `p = 0.00135`, `RD = 0.30`, `RR = (20.5/41)/(10.5/51) = 2.4286`. `estimate`: 15 / 45 vs 15 / 45: `z = 0`, `p = 0.5`. Family m = 2 (8 features are degenerate: undetectable). BH: `p(1) = 0.00135 <= 0.10·1/2`, so D is kept; E is not. Evidence string: `Description (80+ characters) missing → 50% lost context vs 20% when present (n=20/40 vs 10/50)`. The compliant arm (no learned feature missing) is 10 / 50 = 20 %.

## 10. Brief and tiers

Next stage: define to build, build to review, review to verify, verify to release, release to done. A `done` or unmapped issue gets tier `None`. `target: 'agent'` builds the `<stage>>agent` brief, only when the project has agent accounts configured or the agent edge has 15 or more instances.

- Fewer than 15 instances on the edge, no digest, or a baseline checklist: tier **Baseline** (generic list for the target stage, `partial: true` when the digest is missing, no learned claims).
- Otherwise items are the learned features; the **estimate** is the highest `rateMissing` among learned features that are detectable and missing on this issue; if none are missing it is the compliant arm's rate (needs `n >= 15`). No estimate falls back to the edge rate, which is always **Low**.
- Tiers use exact integers (`est = a/b`, `edge = k/n`): **High** iff `5a >= 2b` and `2na >= 3kb` (est >= 0.40 and >= 1.5 × edge); **Medium** iff `5a >= b` and `5na >= 6kb` (est >= 0.20 and >= 1.2 × edge); otherwise **Low**.

Using example C (edge 30 / 90 = 33.3 %): issue missing a description: est 20 / 40 = 0.5, and `2·90·20 = 3600 >= 3·30·40 = 3600`, so **High**. Equality matters here: the integer test is exact, and a float `0.5 >= 1.5 × (30/90)` happens to hold (1.5 × 0.333… = 0.5) but would be fragile in general. Issue complete: compliant rate 10 / 50 = 20 %, below 1.2 × 33.3 %, so **Low**. Missing 12 / 40 (30 %) is below 1.5 × edge, so Low. Issue in `review` with no digest: **Baseline**, `partial: true`.

The copy-able note is a fixed template built only from stage labels, feature labels and tier names (anything else is ignored):

```
Handoff: Define → Build
Context-loss risk: High
Please add before handing over: Description (80+ characters)
```

Example issue keys are never stored in digests: digests hold at most 10 numeric ids per edge, resolved `asUser` at read time, at most 5 shown (ADR-0015).

## <a id="codec"></a>11. Codec

Wire format of every stored blob and block: `h1.<crc32 hex8 of the COMPRESSED bytes>.<base64(gzip(utf8(json)))>`. The checksum is verified **before** gunzip; any mismatch, bad prefix, unsupported version, oversize or malformed value is `CORRUPT_BLOCK`; an encoded value over 200 KiB is `STORAGE_LIMIT` (platform cap 240 KiB). Decompression is capped (8 MiB in the Node adapter). Shard = `fnv1a32(issueId) % 32`.

Instance blocks are columnar: `{ v, base, edges[], n, cols: { issue, at, edge, flags, score, q, re, present, detect } }`. `at` is a **millisecond** offset from `base = min(at)` (ADR-0016) so the instance identity survives the round trip. `flags` bits: closed 0, bulk 1, exposed 2, then the six signals in canonical order (bounce 3, reopen 4, clarify 5, scope 6, reassign 7, blocked 8).

Worked example: the three instances

| issue | at                       | edge         | signals                                      | score |
| ----- | ------------------------ | ------------ | -------------------------------------------- | ----- |
| 10001 | 2026-01-05T10:00:00.000Z | define>build | clarify, scope, reassign (q=2, re=1), closed | 45    |
| 10001 | +96 h                    | build>review | none, closed, exposed                        | 0     |
| 10002 | +123 ms                  | build>agent  | bounce, pending                              | 35    |

pack to

```json
{
  "v": 1,
  "base": 1767607200000,
  "edges": ["define>build", "build>review", "build>agent"],
  "n": 3,
  "cols": {
    "issue": [10001, 10001, 10002],
    "at": [0, 345600000, 123],
    "edge": [0, 1, 2],
    "flags": [225, 5, 8],
    "score": [45, 0, 35],
    "q": [2, 0, 0],
    "re": [1, 0, 0],
    "present": [528, 699, 3],
    "detect": [703, 703, 3]
  }
}
```

(`flags` 225 = closed + clarify + scope + reassign = 1 + 32 + 64 + 128; 5 = closed + exposed; 8 = bounce). gzip plus base64 gives a 272-character string beginning `h1.3d5c4172.H4sIAAAA…`. Decoding returns the same rows. Replacing the last six base64 characters yields `CORRUPT_BLOCK` (`checksum mismatch`) without touching gunzip. Shards of `10001`, `10002`, `10003`, `99999` are 15, 2, 21, 16.

## 12. Sample generator (demo / sample mode)

`generateSample(seed, now)` builds a seeded synthetic project (default seed 1337, 16 weeks, 1,200 handoffs: about 3 % pending, 2 % bulk) with **planted** effects so the statistics can be tested against ground truth: `logit P(loss) = logit(base_edge) + ln(OR)·[planted feature missing] + ln(0.65)·[Guard shown]`. PRNG is `mulberry32`; the same inputs give byte-identical JSON. Planted: `define>build` missing `acceptance_criteria` (OR 3), `review>verify` missing `attachment` (OR 2), `build>agent` missing `description_ok` (OR 2.6); Guard exposure ramps up from week 7 to a 60 % share with odds ratio 0.65. Sample mode flows through the same aggregators and DTOs as live data and never reads storage.

Output for `seed = 1337`, `now = 2026-12-17T12:00Z`: 1,200 handoffs, 1,164 closed, 36 pending, 24 bulk, 361 exposed; overall `n = 1,140`, `k = 318` (27.9 %).

| Edge           | n   | k   | Rate   | Rank | Checklist                                                                           |
| -------------- | --- | --- | ------ | ---- | ----------------------------------------------------------------------------------- |
| define>build   | 342 | 127 | 37.1 % | 1    | learned: `acceptance_criteria`, RR 2.08, RD 0.28, p 6.4e-8 (truth RR 1.93, RD 0.26) |
| build>agent    | 251 | 102 | 40.6 % | 2    | baseline                                                                            |
| review>verify  | 319 | 66  | 20.7 % | 3    | baseline                                                                            |
| build>review   | 137 | 17  | 12.4 % | 4    | baseline                                                                            |
| verify>release | 91  | 6   | 6.6 %  | 5    | baseline                                                                            |

Proof: exposed 87 / 332 (26.2 %) vs unexposed 99 / 334 (29.6 %), risk difference -0.034, interval [-0.102, 0.034] (includes 0).

> **Known issue.** The generator's output is **not invariant to `now`**: the same seed with `now = 2026-01-05T10:00Z` (the value the unit test pins) learns all three planted items and a different proof, while other `now` values learn fewer items and can even produce a spurious one. The table above is therefore valid for the stated `now` only; the claim in `core/sample/generator.ts` that seed 1337 "shows exactly the three planted learned items" holds only for the test's fixed `now`.
