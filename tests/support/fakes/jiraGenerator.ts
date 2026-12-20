/**
 * Seeded generator of realistic Jira activity for `JiraWorld.generate()`.
 *
 * Every issue gets a plausible lifecycle (Backlog/To Do → In Progress → In Review → [QA] → [Ready for Release] → Done)
 * with log-normal dwell times. Most handoffs are clean; a configurable minority attract the loss signals the product
 * detects: bounces, reopens, clarification questions, scope edits, reassignments and blocked flags. Also planted:
 * a no-acceptance-criteria risk multiplier, AI-agent handoffs, bulk moves (≥ 20 issues by one actor within a minute),
 * customer comments, "noise" (questions inside code blocks/quotes, tiny edits) and events outside the 72 h window.
 *
 * All events are planned first and applied in global chronological order, so history ids increase with time across
 * the whole site (as in real Jira). Events after `endAt` are censored, producing pending (open-window) handoffs.
 * Same seed + same options ⇒ byte-identical `world.toJSON()`.
 */
import type { Ms } from '@/core/types';
import type { Actor, JiraWorld, WorldIssue } from '../jiraWorld';
import { adf, questionText, statementText } from './adf';
import { Rng } from './prng';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

export interface GenerateRates {
  /** Per forward handoff: sent back to the previous stage within the window. */
  bounce: number;
  /** Per transition into Done: moved out of Done again within the window. */
  reopen: number;
  clarify: number;
  scope: number;
  reassign: number;
  blocked: number;
}

export interface GenerateOptions {
  seed: number;
  /** Total issues to create (epics, bulk-episode issues and AI-agent issues are part of this count). */
  issues: number;
  /** Project key (default: the world's first project). */
  project?: string;
  /** Creation window length in days (default 60). */
  spanDays?: number;
  /** Start of the creation window (default `endAt − spanDays`). */
  startAt?: Ms;
  /** "Present": events after this instant are not generated (default `world.now`). */
  endAt?: Ms;
  rates?: Partial<GenerateRates>;
  /** Signal-probability multiplier for issues that have no acceptance criteria at handoff (default 2). */
  noAcRiskMultiplier?: number;
  /** Number of bulk-move episodes (default `floor(issues / 150)`). */
  bulkEpisodes?: number;
  /** Issues moved per episode (default 24; ≥ 20 trips the bulk detector). */
  bulkSize?: number;
  /** Fraction of issues handed to the AI agent mid-build (default 0.08). */
  agentShare?: number;
  /** Fraction of issues that are Epics (default 0.04). */
  epicShare?: number;
}

export interface GenerateSummary {
  issues: number;
  ids: string[];
  histories: number;
  comments: number;
  bulkIssueIds: string[];
  /** Signals/features actually planted (after censoring). */
  planted: {
    bounce: number;
    reopen: number;
    clarify: number;
    scope: number;
    reassign: number;
    blocked: number;
    agentHandoffs: number;
    bulkMoves: number;
    customerComments: number;
    noiseComments: number;
  };
}

const DEFAULT_RATES: GenerateRates = {
  bounce: 0.08,
  reopen: 0.05,
  clarify: 0.1,
  scope: 0.06,
  reassign: 0.08,
  blocked: 0.04,
};

const NOUNS = [
  'checkout',
  'search',
  'onboarding',
  'billing',
  'dashboard',
  'export',
  'login',
  'notifications',
  'profile',
  'reports',
  'webhooks',
  'permissions',
];
const VERBS = [
  'Implement',
  'Fix',
  'Refactor',
  'Add',
  'Improve',
  'Document',
  'Migrate',
  'Investigate',
];
const WORDS = [
  'the',
  'user',
  'should',
  'be',
  'able',
  'to',
  'update',
  'settings',
  'from',
  'page',
  'and',
  'see',
  'a',
  'confirmation',
  'message',
  'when',
  'saved',
  'with',
  'valid',
  'data',
  'service',
  'returns',
  'error',
  'for',
  'missing',
  'fields',
  'metrics',
  'are',
  'logged',
  'on',
  'each',
  'request',
];
const COMPONENTS = ['Backend', 'Frontend', 'Infra', 'Docs'];

interface Planned {
  at: Ms;
  order: number;
  run: () => void;
}

export function generateIssues(world: JiraWorld, options: GenerateOptions): GenerateSummary {
  const rng = new Rng(options.seed);
  const firstProject = options.project ?? world.projects.keys().next().value;
  if (firstProject === undefined) throw new Error('generate: world has no projects');
  const projectKey: string = firstProject;
  const endAt = options.endAt ?? world.now;
  const spanDays = options.spanDays ?? 60;
  const startAt = options.startAt ?? endAt - spanDays * DAY;
  const rates: GenerateRates = { ...DEFAULT_RATES, ...options.rates };
  const noAcMult = options.noAcRiskMultiplier ?? 2;
  const agentShare = options.agentShare ?? 0.08;
  const bulkSize = options.bulkSize ?? 24;
  const hasAcField = world.fields.some((f) => f.id === 'customfield_10100');
  const { alice, bob, carol, dave, agent, customer } = world.people;
  const humans: readonly Actor[] = [alice, bob, carol, dave];

  const planned: Planned[] = [];
  let order = 0;
  const plan = (at: Ms, run: () => void): boolean => {
    if (at > endAt) return false;
    planned.push({ at, order: order++, run });
    return true;
  };
  const jitter = (base: Ms): Ms => base + rng.int(0, 59) * 1000 + rng.int(0, 999);
  const dwell = (): Ms =>
    Math.round(Math.min(200, Math.max(2, Math.exp(rng.normal(Math.log(16), 0.8)))) * HOUR);
  const other = (not: Actor): Actor =>
    rng.pick(humans.filter((h) => h.accountId !== not.accountId));

  const sentence = (minChars: number): string => {
    let out = '';
    while (out.length < minChars) out += `${out === '' ? '' : ' '}${rng.pick(WORDS)}`;
    return `${out.charAt(0).toUpperCase()}${out.slice(1)}.`;
  };
  const acText = (): string =>
    `Acceptance criteria:\n- Given a user, when they ${rng.pick(VERBS).toLowerCase()} ${rng.pick(NOUNS)}, then ${sentence(30)}`;

  const planted: GenerateSummary['planted'] = {
    bounce: 0,
    reopen: 0,
    clarify: 0,
    scope: 0,
    reassign: 0,
    blocked: 0,
    agentHandoffs: 0,
    bulkMoves: 0,
    customerComments: 0,
    noiseComments: 0,
  };
  const bulkIssueIds: string[] = [];
  const createdIds: string[] = [];

  // ───────────── sizing ─────────────
  const total = Math.max(0, Math.floor(options.issues));
  const epicCount =
    total === 0
      ? 0
      : Math.min(
          total,
          Math.max(total >= 25 ? 1 : 0, Math.round(total * (options.epicShare ?? 0.04))),
        );
  const spanOk = endAt - startAt >= 14 * DAY;
  const wantedEpisodes = options.bulkEpisodes ?? Math.floor(total / 150);
  const episodes = spanOk
    ? Math.min(wantedEpisodes, Math.floor((total - epicCount) / Math.max(1, bulkSize)))
    : 0;
  const bulkTotal = episodes * bulkSize;
  const regularCount = Math.max(0, total - epicCount - bulkTotal);

  interface Ref {
    issue?: WorldIssue;
  }
  const epics: { ref: Ref; createdAt: Ms }[] = [];

  // ───────────── epics ─────────────
  for (let i = 0; i < epicCount; i += 1) {
    const createdAt = jitter(startAt + Math.floor(rng.next() * 0.25 * (endAt - startAt)));
    const ref: Ref = {};
    const creator = rng.pick(humans);
    plan(createdAt, () => {
      ref.issue = world.createIssue({
        project: projectKey,
        type: 'Epic',
        status: 'In Progress',
        at: createdAt,
        summary: `Epic: ${rng.pick(NOUNS)} programme ${String(i + 1)}`,
        creator,
      });
      createdIds.push(ref.issue.id);
    });
    epics.push({ ref, createdAt });
  }

  // ───────────── regular issues ─────────────
  for (let n = 0; n < regularCount; n += 1) {
    planRegular();
  }

  function planRegular(): void {
    const type = rng.weighted<string>([
      ['Story', 0.42],
      ['Task', 0.28],
      ['Bug', 0.25],
      ['Sub-task', 0.05],
    ]);
    const createdAt = jitter(
      startAt + Math.floor(rng.next() * Math.max(HOUR, endAt - 2 * DAY - startAt)),
    );
    const creator = rng.pick(humans);
    const initialAssignee = rng.chance(0.9) ? rng.pick(humans) : null;
    const hasDesc = rng.chance(0.78);
    const descHasAc = hasDesc && rng.chance(0.3);
    const description = !hasDesc
      ? ''
      : `${sentence(rng.chance(0.75) ? rng.int(100, 400) : rng.int(20, 70))}${descHasAc ? `\n\n${acText()}` : ''}`;
    const acField = hasAcField && rng.chance(0.45) ? acText() : null;
    const noAc = !descHasAc && acField === null;
    const epicChoices = epics.filter((e) => e.createdAt < createdAt);
    const parentEpic =
      epicChoices.length > 0 && rng.chance(0.3) ? rng.pick(epicChoices) : undefined;
    const ref: Ref = {};
    const components = rng.chance(0.5) ? [rng.pick(COMPONENTS)] : [];
    const labels = rng.chance(0.4) ? [rng.pick(['bug', 'tech-debt', 'customer', 'quick-win'])] : [];
    const fixVersions = rng.chance(0.3) ? [rng.pick(['1.0', '1.1', '2.0'])] : [];
    const storyPoints = rng.chance(0.55) ? rng.pick([1, 2, 3, 5, 8, 13]) : null;
    const startBacklog = rng.chance(0.2);
    const summary = `${rng.pick(VERBS)} ${rng.pick(NOUNS)} ${rng.pick(['flow', 'API', 'view', 'job'])}`;

    plan(createdAt, () => {
      ref.issue = world.createIssue({
        project: projectKey,
        type,
        status: startBacklog ? 'Backlog' : 'To Do',
        at: createdAt,
        summary,
        description,
        acceptanceCriteria: acField,
        storyPoints,
        components,
        labels,
        fixVersions,
        parent: parentEpic?.ref.issue?.key ?? null,
        assignee: initialAssignee,
        creator,
      });
      createdIds.push(ref.issue.id);
    });
    const id = (): string => {
      if (ref.issue === undefined) throw new Error('generate: issue used before creation');
      return ref.issue.id;
    };
    const current = (): WorldIssue => {
      if (ref.issue === undefined) throw new Error('generate: issue used before creation');
      return ref.issue;
    };

    // early life: late additions of features, tiny edits (noise), customer comment, statements
    const early = createdAt + dwell();
    if (rng.chance(0.12)) {
      const at = jitter(createdAt + rng.int(5, 90) * MIN);
      const who = rng.pick(humans);
      const text = acText();
      plan(at, () => {
        if (hasAcField && current().acceptanceCriteria === null)
          world.editAcceptanceCriteria(id(), text, at, who);
        else world.editDescription(id(), `${current().description}\n\n${text}`.trim(), at, who);
      });
    }
    if (storyPoints === null && rng.chance(0.15)) {
      const at = jitter(createdAt + rng.int(5, 120) * MIN);
      const who = rng.pick(humans);
      const pts = rng.pick([2, 3, 5]);
      plan(at, () => world.setStoryPoints(id(), pts, at, who));
    }
    if (rng.chance(0.1)) {
      const at = jitter(createdAt + rng.int(5, 120) * MIN);
      const who = rng.pick(humans);
      const name = rng.pick(COMPONENTS);
      plan(at, () => {
        if (!current().components.includes(name)) world.addComponent(id(), name, at, who);
      });
    }
    if (rng.chance(0.1)) {
      const at = jitter(createdAt + rng.int(5, 120) * MIN);
      const who = rng.pick(humans);
      plan(at, () => world.addAttachment(id(), 'mockup.png', at, who));
    }
    if (rng.chance(0.1)) {
      const at = jitter(createdAt + rng.int(5, 120) * MIN);
      const who = rng.pick(humans);
      plan(at, () => world.addLabel(id(), 'triaged', at, who));
    }
    if (rng.chance(0.08)) {
      const at = jitter(createdAt + rng.int(5, 120) * MIN);
      const who = rng.pick(humans);
      plan(at, () => world.addLink(id(), current().key, at, who));
    }
    if (rng.chance(0.25)) {
      const at = jitter(early);
      const who = rng.pick(humans);
      plan(at, () => world.editDescription(id(), `${current().description}!`, at, who));
    }
    if (rng.chance(0.05)) {
      const at = jitter(createdAt + rng.int(1, 30) * HOUR);
      plan(at, () => {
        world.comment(id(), { at, author: customer, text: questionText(1, 3) });
        planted.customerComments += 1;
      });
    }
    if (rng.chance(0.3)) {
      const at = jitter(createdAt + rng.int(1, 40) * HOUR);
      const who = rng.pick(humans);
      const variant = rng.int(0, 3);
      plan(at, () => world.comment(id(), { at, author: who, text: statementText(variant) }));
    }

    // lifecycle
    const path: string[] = ['In Progress'];
    if (rng.chance(0.9)) path.push('In Review');
    if (rng.chance(0.5)) path.push('QA');
    if (rng.chance(0.15)) path.push('Ready for Release');
    if (rng.chance(0.85)) path.push('Done');

    let t = createdAt;
    let status = startBacklog ? 'Backlog' : 'To Do';
    if (startBacklog) {
      t = jitter(t + dwell());
      const at = t;
      const who = rng.pick(humans);
      if (!plan(at, () => world.transition(id(), 'To Do', at, who))) return;
      status = 'To Do';
    }

    let carry: Ms | undefined;
    for (const stage of path) {
      const forwardAt = jitter(t + (carry ?? dwell()));
      carry = undefined;
      const mover = rng.pick(humans);
      if (stage === 'In Progress' && initialAssignee === null) {
        if (!plan(forwardAt, () => world.assign(id(), mover, forwardAt, mover))) return;
      }
      const resolution =
        stage === 'Done'
          ? rng.chance(0.05)
            ? rng.pick(["Won't Do", 'Duplicate', 'Cannot Reproduce'])
            : 'Done'
          : undefined;
      if (
        !plan(forwardAt, () =>
          world.transition(
            id(),
            stage,
            forwardAt,
            mover,
            resolution === undefined ? {} : { resolution },
          ),
        )
      )
        return;
      const prev = status;
      status = stage;
      const result = handoff(stage, prev, forwardAt, mover, noAc, true);
      t = result.lastAt;
      carry = result.carry;

      if (stage === 'In Progress' && rng.chance(agentShare)) planAgent(forwardAt);
    }

    // handoff signal planner; returns the time of the last status event and an optional carried dwell
    function handoff(
      stage: string,
      prev: string,
      at: Ms,
      mover: Actor,
      risk: boolean,
      allowBounce: boolean,
    ): { lastAt: Ms; carry: Ms | undefined } {
      const nextDwell = dwell();
      const mult = risk ? noAcMult : 1;
      const maxInside = Math.min(60 * HOUR, nextDwell - 30 * MIN);
      const inside = (): Ms =>
        jitter(at + 20 * MIN + Math.floor(rng.next() * Math.max(MIN, maxInside - 20 * MIN)));
      const anywhere = (): Ms =>
        rng.chance(0.1) ? jitter(at + rng.int(75, 130) * HOUR) : inside();
      const p = (rate: number): boolean => rng.chance(Math.min(0.9, rate * mult));
      const receiver = other(mover);
      let lastAt = at;
      let carryOut: Ms | undefined = nextDwell;

      if (stage === 'Done') {
        if (p(rates.reopen) && maxInside > HOUR) {
          const tr = inside();
          const resolvedAt = tr;
          if (
            plan(tr, () => {
              world.transition(id(), 'In Progress', resolvedAt, receiver);
              planted.reopen += 1;
            })
          ) {
            lastAt = tr;
            if (rng.chance(0.75)) {
              const td = jitter(tr + dwell());
              plan(td, () => world.transition(id(), 'Done', td, mover));
              lastAt = td;
            }
            carryOut = undefined;
          }
        }
      } else if (allowBounce && p(rates.bounce) && maxInside > HOUR) {
        const tb = inside();
        if (
          plan(tb, () => {
            world.transition(id(), prev, tb, receiver);
            planted.bounce += 1;
          })
        ) {
          const tf = jitter(tb + dwell());
          const reMover = rng.pick(humans);
          if (plan(tf, () => world.transition(id(), stage, tf, reMover))) {
            const again = handoff(stage, prev, tf, reMover, risk, false);
            return { lastAt: again.lastAt, carry: again.carry };
          }
          return { lastAt: tb, carry: undefined };
        }
      }

      if (p(rates.clarify)) {
        const q = rng.int(1, 3);
        const tc = anywhere();
        const variant = rng.int(0, 6);
        plan(tc, () => {
          world.comment(id(), { at: tc, author: receiver, text: questionText(q, variant) });
          planted.clarify += 1;
        });
      }
      if (rng.chance(0.12)) {
        const tn = anywhere();
        plan(tn, () => {
          world.comment(id(), {
            at: tn,
            author: receiver,
            adf: adf.doc(
              adf.paragraph('Noted, thanks.'),
              adf.codeBlock('SELECT * FROM jobs WHERE enabled = ? AND owner = ?'),
              adf.blockquote(adf.paragraph('Was this ever shipped?')),
            ),
          });
          planted.noiseComments += 1;
        });
      }
      if (p(rates.scope)) {
        const ts = anywhere();
        const kind = rng.weighted<'description' | 'ac' | 'summary'>([
          ['description', 0.55],
          ['ac', 0.25],
          ['summary', 0.2],
        ]);
        const extra = sentence(40);
        plan(ts, () => {
          const issue = current();
          if (kind === 'summary')
            world.editSummary(id(), `${issue.summary} (revised)`, ts, receiver);
          else if (kind === 'ac' && issue.acceptanceCriteria !== null) {
            world.editAcceptanceCriteria(
              id(),
              `${issue.acceptanceCriteria}\n- ${extra}`,
              ts,
              receiver,
            );
          } else {
            const grow = Math.max(40, Math.ceil(issue.description.length * 0.2));
            world.editDescription(
              id(),
              `${issue.description} ${sentence(grow)}`.trim(),
              ts,
              receiver,
            );
          }
          planted.scope += 1;
        });
      }
      if (p(rates.reassign)) {
        const n = rng.chance(0.3) ? 2 : 1;
        for (let k = 0; k < n; k += 1) {
          const tr = anywhere();
          plan(tr, () => {
            const cur = current().assigneeId;
            const target = rng.pick(humans.filter((h) => h.accountId !== cur));
            world.assign(id(), target, tr, mover);
            planted.reassign += 1;
          });
        }
      }
      if (p(rates.blocked)) {
        const tf = anywhere();
        if (
          plan(tf, () => {
            world.flag(id(), tf, receiver, true);
            planted.blocked += 1;
          })
        ) {
          const tu = jitter(tf + rng.int(1, 30) * HOUR);
          plan(tu, () => {
            if (current().flagged) world.flag(id(), tu, receiver, false);
          });
        }
      }
      return { lastAt, carry: carryOut };
    }

    function planAgent(at: Ms): void {
      const ta = jitter(at + rng.int(30, 360) * MIN);
      const q = rng.chance(0.4) ? rng.int(1, 2) : 0;
      const who = rng.pick(humans);
      if (
        plan(ta, () => {
          world.assign(id(), agent, ta, who);
          planted.agentHandoffs += 1;
        })
      ) {
        const tc = jitter(ta + rng.int(10, 40) * MIN);
        plan(tc, () =>
          world.comment(id(), {
            at: tc,
            author: agent,
            text: q > 0 ? questionText(q, 5) : statementText(1),
          }),
        );
        const tb = jitter(ta + rng.int(2, 24) * HOUR);
        const back = rng.pick(humans);
        plan(tb, () => {
          if (current().assigneeId === agent.accountId) world.assign(id(), back, tb, back);
        });
      }
    }
  }

  // ───────────── bulk episodes ─────────────
  for (let e = 0; e < episodes; e += 1) {
    const episodeAt = jitter(
      startAt +
        10 * DAY +
        Math.floor(rng.next() * Math.max(DAY, endAt - 4 * DAY - (startAt + 10 * DAY))),
    );
    const refs: { issue?: WorldIssue }[] = [];
    for (let k = 0; k < bulkSize; k += 1) {
      const createdAt = jitter(episodeAt - rng.int(3, 10) * DAY);
      const ref: { issue?: WorldIssue } = {};
      refs.push(ref);
      const who = rng.pick(humans);
      plan(createdAt, () => {
        ref.issue = world.createIssue({
          project: projectKey,
          type: 'Task',
          status: 'To Do',
          at: createdAt,
          summary: `Stale ${rng.pick(NOUNS)} cleanup ${String(e)}-${String(k)}`,
          description: sentence(60),
          creator: who,
          assignee: who,
        });
        createdIds.push(ref.issue.id);
        bulkIssueIds.push(ref.issue.id);
      });
      const tp = jitter(createdAt + rng.int(2, 24) * HOUR);
      plan(tp, () => {
        if (ref.issue !== undefined) world.transition(ref.issue.id, 'In Progress', tp, who);
      });
    }
    plan(episodeAt, () => {
      const ids = refs.flatMap((r) => (r.issue === undefined ? [] : [r.issue.id]));
      world.bulkMove(carol, ids, 'Done', episodeAt);
      planted.bulkMoves += ids.length;
    });
  }

  // ───────────── apply in chronological order ─────────────
  planned.sort((a, b) => a.at - b.at || a.order - b.order);
  for (const p of planned) p.run();

  let histories = 0;
  let comments = 0;
  const idSet = new Set(createdIds);
  for (const issue of world.issues) {
    if (!idSet.has(issue.id)) continue;
    histories += issue.histories.length;
    comments += issue.comments.length;
  }
  return { issues: createdIds.length, ids: createdIds, histories, comments, bulkIssueIds, planted };
}
