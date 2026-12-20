# 04 — Core Domain & Algorithms (`src/core/**`, pure, deterministic)

All functions are pure: inputs → outputs; time via parameter `now: Ms`; no randomness except seeded PRNG in `sample/`. All time = epoch ms UTC. Ordering rule everywhere: sort by `(at, historyId numeric, index)`.

## 1. Types (zod-backed; brand IDs)

```ts
type Ms = number; type IssueId = string & {__b:'IssueId'}; type StageId = 'define'|'build'|'review'|'verify'|'release'|'done'|'agent';
type Signal = 'bounce'|'reopen'|'clarify'|'scope'|'reassign'|'blocked';
type FeatureId = 'description_ok'|'acceptance_criteria'|'estimate'|'component'|'fix_version'|'labels'|'issue_links'|'attachment'|'parent_link'|'assignee_set';

interface StatusInfo { id: string; name: string; category: 'new'|'indeterminate'|'done' }
interface ProjectSettings { version:number; stageRules: StageRule[]; statusOverrides: Record<statusId, StageId>; windowHours:number; lossThreshold:number; lookbackDays:number;
  issueTypes:{include:string[]}; agentAccountIds:string[]; extraLexicon:string[]; enabled:boolean; sampleMode:boolean }

// Output of normalisation (text discarded; actors transient tokens)
interface NormIssue { id:IssueId; key:string; typeName:string; createdAt:Ms; resolutionExcluded:boolean;
  statusEvents: StatusEvent[]; assigneeEvents: AssigneeEvent[]; scopeEvents: ScopeEvent[]; flagEvents: FlagEvent[];
  comments: CommentSig[]; features: Record<FeatureId, FeatureTimeline|undefined>; currentStatusId:string; initialStatusId:string }
interface StatusEvent { at:Ms; hid:number; actor:ActorTok; fromId:string; toId:string; resolutionAfter?:string|null }
interface AssigneeEvent { at:Ms; hid:number; actor:ActorTok; toId:ActorTok|null; toIsAgent:boolean }
interface ScopeEvent { at:Ms; hid:number; kind:'description'|'ac'|'summary'; fromLen:number; toLen:number }
interface FlagEvent { at:Ms; hid:number; set:boolean }
interface CommentSig { at:Ms; author:ActorTok; authorType:'atlassian'|'app'|'customer'|'unknown'; questions:number; isAgentAuthor:boolean }
type ActorTok = string; // HMAC(accountId, installSalt) truncated 8 bytes hex — in-memory/chunk-TTL only, never in published blocks

interface Instance { issueId:IssueId; at:Ms; from:StageId; to:StageId; closed:boolean; bulk:boolean; exposed:boolean;
  signals: Signal[]; questions:number; reassignCount:number; score:number /*0-100*/; present:number /*bitmask FeatureId*/; detect:number /*bitmask*/; bk?:string /*bulk token, chunk-only*/ }
```

## 2. Stage mapping (`stages/`)

`mapStatus(status, settings) → StageId`, precedence: (1) `statusOverrides[status.id]`; (2) first matching rule of default rules (case-insensitive on `name`, trimmed, unicode-normalised NFKC):

| Order | Regex (on normalised name) | Stage |
|---|---|---|
| 1 | `^(done|closed|resolved|complete(d)?|cancel(l)?ed|won'?t do|rejected|duplicate)$` | done |
| 2 | `release|deploy|staging|ready for (prod|launch)|launch|shipping` | release |
| 3 | `test|qa|verif|validat|uat|acceptance|ready for qa` | verify |
| 4 | `review|pr\b|peer|approval` | review |
| 5 | `in progress|doing|develop|implement|build|coding|wip|active` | build |
| 6 | `backlog|to ?do|open|new|triage|analys|refine|define|design|proposed|selected|ready for dev|icebox|reopened` | define |

(3) fallback by `category`: new→define, indeterminate→build, done→done; (4) mark status as **unmapped** (reported in settings). Stage order: define10<build20<review30<verify40<release50<done60. `agent` is virtual and only a *target*.
Terminal = `done`. A transition into `done` whose `resolutionAfter ∈ {"Won't Do","Duplicate","Cannot Reproduce","Rejected","Declined","Obsolete"}` (case-insens, configurable) is **excluded** (not a handoff).

## 3. Normalisation (`changelog/normalize.ts`) — the only place that sees free text

Inputs: Jira issue JSON (fields) + changelog histories + comments. Steps:
1. Parse `created` timestamps (`2026-01-05T10:15:30.123+0000`) → epoch ms; `hid = Number(history.id)`.
2. Build events from changelog `items` by `fieldId`/`field`: `status` (from/to are status IDs), `assignee` (from/to accountIds), `description`, `summary`, AC custom field, `Flagged`, `resolution`, multi-value fields (`Component`, `Fix Version`, `labels`, `Link`, `Attachment`, `Parent`/`IssueParentAssociation`/`Epic Link`), estimate fields.
3. Description/AC/summary events: compute `fromLen`/`toLen` from `fromString`/`toString` (trim, ADF-rendered text), plus `fromHasAC`/`toHasAC` regex flags (`/acceptance criteria|\bgiven\b.+\bwhen\b.+\bthen\b|definition of done/is`). **Discard strings immediately.**
4. Actors → `ActorTok`; agent detection: `accountType==='app'` OR accountId ∈ `agentAccountIds` (S5 refines).
5. Comments (`fields.comment.comments` or comment API): ADF → plain text (walk nodes; skip `codeBlock`, `blockquote`, `inlineCard` URLs) → `questions = countQuestions(text)` → **drop text**. Restricted/hidden comments are simply absent. `authorType` from `author.accountType`.
6. Features timelines (see §4). 
7. Cap: if `histories.length > 1000` → process newest 1000 and set `truncated`; `initialStatusId` = first status event's `fromId` or current status if none.
8. Output `NormIssue` (no strings except `key`, type name, resolution token).

### `countQuestions(text)` (`text/clarify.ts`)
Strip URLs, inline code, fenced code; split into sentences on `[.!?？؟\n]+`; a sentence counts if it ends with `?`/`？`/`؟` (or contains `¿`) **or** matches lexicon (`/\b(clarif(y|ication)|unclear|not clear|what do you mean|(could|can) you (confirm|explain|share)|any (update|info)|which (one|env|version)|do we have|where (is|are)|how should|not sure|confused|missing)\b/i` + `extraLexicon`). Return `min(5, count)`. Locale hook `Lexicon` interface; English default. Known limits documented (non-English, sarcasm).

## 4. Feature timelines & state reconstruction (`changelog/reconstruct.ts`)

`presentAt(feature, T) → boolean|undefined` (undefined = not detectable). Strategies:

| Feature | Detectable when | Present at T |
|---|---|---|
| `description_ok` | always | `lenAt(T) ≥ 80` where `lenAt` uses description events: if an event with `at ≤ T` exists → `toLen` of the last such; else if events exist after T → `fromLen` of the first of them; else current length |
| `acceptance_criteria` | AC custom field exists **or** always via description regex | AC field non-empty at T (same last-≤T lookup on field events) **OR** description-has-AC at T (event `toHasAC`/`fromHasAC` lookup; current flag if no events) |
| `estimate` | story-points/estimate field exists | non-null at T (event lookup on that field; else current) |
| `assignee_set` | always | assignee timeline lookup |
| `component`, `fix_version`, `issue_links`, `attachment`, `labels` | always | count-based: `count(T) = current − Σadds(after T) + Σremoves(after T)`, clamped ≥0; present iff `count(T) ≥ 1` (labels: token count from `toString`/`fromString` timeline) |
| `parent_link` | project has parent/epic concept (current or any event) | `parent` timeline lookup (set/unset) |

`detect` bitmask = features detectable for the issue; `present` bitmask = present subset. Features with prevalence <5% or >95% in a project's instances are **excluded from learning** per edge at aggregation (degenerate) with reason surfaced.

Invariant (property test P-REC): applying a generated forward sequence of edits to a model and then reconstructing at random T equals the model state at T.

## 5. Handoff detection (`handoff/detect.ts`)

```
stageAt(T): last status event ≤ T → map(toId); else map(initialStatusId)
instances = []
for e in statusEvents (sorted):
  sf = map(e.fromId); st = map(e.toId)
  if sf == st: continue                         // intra-stage move
  if order(st) > order(sf):                     // FORWARD
     if st == done and e.resolutionAfter ∈ EXCL: continue
     instances.push({at:e.at, from:sf, to:st, actor:e.actor})
for a in assigneeEvents where a.toIsAgent:
  instances.push({at:a.at, from:stageAt(a.at), to:'agent', actor:a.actor})
```
- Creation straight into a later stage is **not** a handoff (no prior event).
- Skipped stages are kept as-is (`define>verify` = "skipped build/review").
- **Bulk exclusion:** `bk = HMAC(actor, floor(at/BULK_MOVE_SEC·1000))` per instance (chunk-only token); finalizer counts tokens across all chunks of the run; any token with count ≥ `BULK_MOVE_N` ⇒ `bulk=true` on those instances. `bulk` is **sticky** (OR-merged with previously stored value on incremental reprocess). Bulk instances are stored but excluded from rates, learning and replay.
- `nextForwardAt(i)` = `at` of the next forward instance on the same issue (any edge), else ∞.

## 6. Windows, censoring & signals (`handoff/window.ts`, `signals.ts`)

```
windowEnd(i) = min(i.at + W, nextForwardAt(i))
closed(i)    = now ≥ windowEnd(i)
```
Instances with `closed=false` are **pending**: stored (so they close on later syncs), excluded from every rate.
Signals use events with `i.at < t ≤ windowEnd(i)` (strictly after the handoff event; same-history events at `i.at` belong to the handoff itself):

| Signal | Rule |
|---|---|
| `bounce` | a status event with `order(map(toId)) < order(i.to)` (for `→agent`: `< order(stageAt(i.at))`) that is **not** a reopen |
| `reopen` | `i.to == done` and an event moves from `done` to non-done |
| `clarify` | Σ`questions` over comments with `author ≠ i.actor`, `authorType ∈ {atlassian}` (+ agent authors **only** for `→agent` edges), within window; `q = min(5, Σ)` |
| `scope` | a description/AC event with `|toLen − fromLen| ≥ max(20, 0.1·fromLen)`, or any summary change |
| `reassign` | number `n` of assignee events in window excluding the handoff's own assignment event |
| `blocked` | a flag event with `set=true` |

`bounce` and `reopen` are mutually exclusive per instance (reopen wins when applicable).

## 7. Scoring (`handoff/score.ts`)

```
w_bounce  = bounce ? .35 : 0
w_reopen  = reopen ? .35 : 0                   (only one of the two applies)
w_clarify = q≥1 ? min(.25, .15 + .05*(q-1)) : 0
w_scope   = scope ? .15 : 0
w_reassign= n≥2 ? .15 : n==1 ? .10 : 0
w_blocked = blocked ? .10 : 0
score     = round(100 * min(1, Σ w))          // integer 0..100
isLoss    = closed && !bulk && score ≥ lossThreshold
```
Golden cases (unit tests G-SC-*): `{}`→0; `{clarify q=1}`→15 (not loss); `{clarify q=1, scope}`→30 (loss); `{bounce}`→35; `{reopen, clarify q=3, scope, reassign n=2, blocked}`→100; `{clarify q=2, scope, reassign n=1}` → .20+.15+.10 = 45.

## 8. Aggregation (`aggregate/`)

Eligible set `E(edge)` = instances of the edge with `closed && !bulk && at ≥ now − lookback`.
Per edge: `n=|E|`, `k=#isLoss`, `rate=k/n`, `ci=wilson(k,n)`, `meanScore`, per-signal rates `(#signal)/n`, `pending` count, `volumePerWeek`, `trend` (rate over last 30 d vs previous 60 d, with n each; hidden if n<MIN_SUPPORT).
Overall: pooled over all eligible instances. **Hotspot rank** = `n × meanScore` descending, tie → `rate` desc, then edgeId asc. Edges with `n < MIN_SUPPORT` are grouped under "Low-volume edges".

### Wilson 95% (z=1.96)
`p̂=k/n; d=1+z²/n; c=(p̂+z²/(2n))/d; h=z·√(p̂(1−p̂)/n + z²/(4n²))/d; ci=[c−h, c+h]`; `n=0 → null`. **Golden:** k=5,n=20 → [0.1118, 0.4687] (±1e-4).

### Learned checklist (`stats/`, `aggregate/checklist.ts`)
For each edge, features `f` with both groups ≥ `MIN_SUPPORT` among instances where `detect[f]` set:
- groups: *present* P (nP,kP), *missing* M (nM,kM); `rateP,rateM`; `RD=rateM−rateP`; `RR = ((kM+.5)/(nM+1)) / ((kP+.5)/(nP+1))` (continuity-corrected).
- one-sided two-proportion z-test: `p=(kP+kM)/(nP+nM); se=√(p(1−p)(1/nP+1/nM)); z=(rateM−rateP)/se; pval=1−Φ(z)` (se=0 ⇒ pval=1). Φ via `0.5·erfc(−z/√2)`; `erfc` implemented with Abramowitz–Stegun 7.1.26 refined to ≤1.5e-7 abs error (tested vs table). **Golden:** kP=10,nP=50; kM=20,nM=40 ⇒ z=3.0, pval=0.00135.
- **Benjamini–Hochberg** per edge family (m = #tested features): sort p ascending; largest i with `p(i) ≤ q·i/m` ⇒ first i rejected. **Golden:** p=[.001,.01,.03,.04,.2], m=5, q=.10 ⇒ first four significant.
- Keep item iff BH-significant **and** `RD ≥ 0.10`. Rank by `RD` desc, then `RR` desc, then feature id.
- Evidence string (deterministic): `"{label} missing → {round(rateM*100)}% lost context vs {round(rateP*100)}% when present (n={kM}/{nM} vs {kP}/{nP})"`.
- Also compute `rateCompliant` = loss rate among instances where **all learned items present** (nC,kC) and `rateAny` = overall edge rate.
- **Baseline fallback** when no learned items (insufficient data): static list by target stage, labelled "Baseline (not learned yet)": `*>build`: acceptance_criteria, description_ok, estimate, parent_link; `*>review`: description_ok, issue_links; `*>verify`: acceptance_criteria, description_ok, attachment; `*>release`: issue_links, fix_version; `*>agent`: description_ok, acceptance_criteria, issue_links, attachment; else description_ok.

### Trends & proof
- Weekly buckets: `weekStart = Monday 00:00 UTC` of `i.at`; per edge & overall `(n,k)`; a week is **complete** iff `weekEnd + W ≤ now` (else flagged `partial`, drawn hatched, excluded from comparisons).
- **Exposure comparison** (guard "proof"): restrict to instances with `at ≥ installAt` (first exposure ever in project); arms *exposed* vs *not exposed* (`exposed` sticky flag set at finalize from `exp:{issueId}` where `firstSeen ≤ i.at`); report rates, Wilson CIs, `RD` with Newcombe-style CI; show only if both arms ≥ `MIN_SUPPORT`; **always** labelled "association, not causation (self-selection possible)".

### Brief (`guard/`)
`buildBrief({issue, guardDigest, settings, now}) → Brief`:
1. `stage = map(currentStatus)`; `next = nextStage(stage)`: smallest order greater than current among {build,review,verify,release,done}; if current=`done` → `next=null` (brief: "Already done").
2. `edge = "{stage}>{next}"`; secondary edge `"{stage}>agent"` if `agentEdgeEnabled` (settings or ≥MIN_SUPPORT history).
3. For each learned item (else baseline items) compute `presentNow` from the issue's current fields (same feature evaluators on current state). `missing = items.filter(!present)` (non-detectable skipped).
4. Estimate (no model — observed frequencies only): if `missing.length>0` → `estimate = max over missing of rateM_i` (with its `nM`), else `estimate = rateCompliant` (nC). Also `edgeRate` for context.
5. Tier: **High** if `estimate ≥ max(0.40, 1.5·edgeRate)`; **Medium** if `estimate ≥ max(0.20, 1.2·edgeRate)`; else **Low**; **Unknown** if `edge.n < MIN_SUPPORT` (baseline mode; tier by missing count: ≥2 Medium, 1 Low-Medium…: document as `Baseline` badge not Low/High).
6. `commonSignals` = top 3 signal rates for edge; `examples` = ≤5 issue keys from digest (resolved by caller via asUser JQL — hidden ones dropped).
7. `handoffNote(brief, facts)` deterministic template — uses only structured facts (stage names, present/missing feature labels, numbers); **never includes ticket text**.

## 9. Sample-data generator (`sample/generator.ts`)

`generateSample(seed:number, now:Ms) → { instances: Instance[]; meta }` using `mulberry32(seed)`:
- 16 weeks, ~1,200 handoffs; edges and base loss probabilities: `define>build` .30, `build>review` .12, `review>verify` .18, `verify>release` .08, `build>agent` .34 (others none).
- Feature presence probs 40–85%; planted odds ratios: `acceptance_criteria` missing on `define>build` ×3.0; `description_ok` missing on `build>agent` ×2.6; `attachment` missing on `review>verify` ×2.0; others null effect.
- Guard exposure: from week 7 ramp 0→60% of handoffs exposed; exposed odds × 0.65.
- Signals sampled consistent with loss draw; `score` computed via the **same** `score()`; ~3% pending, ~2% bulk.
- Output flows through the same aggregators → UI is identical for sample vs live; banner differs.
- **Tests:** deterministic (same seed→byte-equal), recovered RR within ±25% of planted for planted features, no false items on null feature set (200 seeds, FDR ≤ q·(1+0.5)), exposure effect recovered (RD sign & CI excludes 0 with n as generated).

## 10. Codec (`codec/`)

- Instance → columnar arrays: `[issueNum, atSec(relative to base), edgeIdx, flags(u16: closed,bulk,exposed,bounce,reopen,clarify,scope,reassign,blocked), score, q, reassignCount, present(u16), detect(u16)]`.
- Block: `{v:1, base:atSec0, edges:[…], cols:{…}}` → `JSON.stringify` → `gzipSync` → base64 → string value (≤ ~200 KiB enforced; fail with `STORAGE_LIMIT`). Decode validated by zod + checksum (`crc32` in header). Round-trip property test P-CODEC; corruption test → `CORRUPT_BLOCK` (never crashes UI; triggers full resync suggestion).
- Shard = `fnv1a32(issueId) % 32`.
