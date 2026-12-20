/**
 * Live-Jira seeding for the API-level e2e tier (plan/08 §6.1). Creates issues in a DEDICATED TEST PROJECT through the Jira
 * Cloud REST API and performs real transitions / comments / edits so the pipeline sees every signal once:
 *   clean handoff · bounce · reopen · clarification question · scope edit · reassign · flag.
 *
 * Environment (process env ONLY — never read from files, never logged):
 *   JIRA_BASE_URL     https://<site>.atlassian.net
 *   JIRA_EMAIL, JIRA_API_TOKEN   Basic-auth identity that creates/transitions the issues (the "handoff actor")
 *   E2E_PROJECT_KEY   dedicated, otherwise EMPTY project (workflow needs "To Do", "In Progress", "Done")
 *   JIRA_EMAIL_B, JIRA_API_TOKEN_B   OPTIONAL second identity; it authors the clarification comment. Without it the
 *                     question is written by the handoff actor, which the product deliberately does not count (actor
 *                     comments never signal), and the expectations in tests/e2e/live adapt accordingly.
 *
 * CLI:  npx tsx scripts/seed-jira.ts                 seed, print the tracked issue ids
 *       npx tsx scripts/seed-jira.ts --cleanup 1,2   delete exactly those ids IF they are tagged seed issues of the test
 *                                                    project (anything else is refused)
 * Cleanup only ever deletes issues this module created (tracked ids) and re-verifies project + seed label first.
 */
import { isMainModule } from './lib/main';

export const SEED_LABEL = 'hindsight-e2e-seed';
export const ROLES = ['clean', 'bounce', 'reopen', 'clarify', 'scope', 'reassign', 'flag'] as const;
export type Role = (typeof ROLES)[number];

export interface SeedEnv {
  baseUrl: string;
  email: string;
  token: string;
  projectKey: string;
  emailB?: string;
  tokenB?: string;
}

export function readSeedEnv(env: NodeJS.ProcessEnv = process.env): SeedEnv | undefined {
  const baseUrl = env.JIRA_BASE_URL?.trim().replace(/\/+$/, '');
  const email = env.JIRA_EMAIL?.trim();
  const token = env.JIRA_API_TOKEN?.trim();
  const projectKey = env.E2E_PROJECT_KEY?.trim();
  if (!baseUrl || !email || !token || !projectKey) return undefined;
  if (!/^https:\/\/[^/\s]+$/.test(baseUrl)) return undefined;
  if (!/^[A-Z][A-Z0-9_]{1,9}$/.test(projectKey)) return undefined;
  const emailB = env.JIRA_EMAIL_B?.trim();
  const tokenB = env.JIRA_API_TOKEN_B?.trim();
  return {
    baseUrl,
    email,
    token,
    projectKey,
    ...(emailB && tokenB ? { emailB, tokenB } : {}),
  };
}

export interface SeededIssue {
  id: string;
  key: string;
  summary: string;
}

export interface SeedResult {
  /** Unique per run; embedded in every summary/comment so leaks can be detected. */
  tag: string;
  issues: Record<Role, SeededIssue>;
  /** True when a second identity authored the clarification comment (⇒ the clarify signal is counted). */
  secondActor: boolean;
  /** Every free-text string written to Jira (summaries, descriptions, comments) — must never appear in app output. */
  texts: string[];
  actor: { accountId: string; email: string; displayName: string };
}

export interface CleanupResult {
  deleted: string[];
  refused: { id: string; reason: string }[];
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function adfDoc(text: string): Json {
  return {
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

export class JiraApiError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
  ) {
    // Never include response bodies: they can echo issue text.
    super(`Jira ${method} ${path} failed with HTTP ${String(status)}`);
    this.name = 'JiraApiError';
  }
}

interface Identity {
  auth: string;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class JiraSeeder {
  /** id → key of every issue THIS instance created. The only ids cleanup will ever touch. */
  readonly tracked = new Map<string, string>();
  private readonly a: Identity;
  private readonly b: Identity | undefined;
  private readonly doFetch: FetchLike;

  constructor(
    private readonly env: SeedEnv,
    doFetch?: FetchLike,
  ) {
    // Credentials live only in these closures (in memory); nothing else ever sees them.
    this.a = { auth: `Basic ${Buffer.from(`${env.email}:${env.token}`).toString('base64')}` };
    this.b =
      env.emailB !== undefined && env.tokenB !== undefined
        ? { auth: `Basic ${Buffer.from(`${env.emailB}:${env.tokenB}`).toString('base64')}` }
        : undefined;
    this.doFetch = doFetch ?? ((url, init) => fetch(url, init));
  }

  private async call(
    who: Identity,
    method: string,
    path: string,
    body?: unknown,
    okStatuses: readonly number[] = [200, 201, 204],
  ): Promise<{ status: number; json: unknown }> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.doFetch(`${this.env.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: who.auth,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (res.status === 429 && attempt < 4) {
        const wait = Number(res.headers.get('retry-after') ?? '2');
        await sleep((Number.isFinite(wait) ? Math.min(wait, 30) : 2) * 1000);
        continue;
      }
      if (!okStatuses.includes(res.status))
        throw new JiraApiError(method, path.split('?')[0] ?? path, res.status);
      const text = res.status === 204 ? '' : await res.text();
      return { status: res.status, json: text === '' ? undefined : (JSON.parse(text) as unknown) };
    }
  }

  async identity(): Promise<SeedResult['actor']> {
    const { json } = await this.call(this.a, 'GET', '/rest/api/3/myself');
    const accountId = isObj(json) ? str(json.accountId) : undefined;
    if (accountId === undefined) throw new Error('Jira /myself returned no accountId');
    return {
      accountId,
      email: this.env.email,
      displayName: (isObj(json) ? str(json.displayName) : undefined) ?? '',
    };
  }

  /** The project must contain no issues except ones this seeder tracks (the e2e asserts exact counts). */
  async assertProjectEmpty(): Promise<void> {
    const jql = `project = "${this.env.projectKey}" ORDER BY id ASC`;
    const { json } = await this.call(
      this.a,
      'GET',
      `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=50&fields=summary`,
    );
    const issues = isObj(json) && Array.isArray(json.issues) ? json.issues : [];
    const foreign = issues.filter((i) => !(isObj(i) && this.tracked.has(str(i.id) ?? '')));
    if (foreign.length > 0) {
      throw new Error(
        `Project ${this.env.projectKey} is not empty (${String(foreign.length)} foreign issue(s)); the live e2e needs a dedicated, empty project. Delete the leftovers in the Jira UI.`,
      );
    }
  }

  private async create(summary: string, description: string): Promise<SeededIssue> {
    const { json } = await this.call(this.a, 'POST', '/rest/api/3/issue', {
      fields: {
        project: { key: this.env.projectKey },
        issuetype: { name: 'Task' },
        summary,
        description: adfDoc(description),
        labels: [SEED_LABEL],
        assignee: null,
      },
    });
    const id = isObj(json) ? str(json.id) : undefined;
    const key = isObj(json) ? str(json.key) : undefined;
    if (id === undefined || key === undefined) throw new Error('Jira create returned no id/key');
    this.tracked.set(id, key);
    return { id, key, summary };
  }

  private async transition(key: string, toName: string): Promise<void> {
    const { json } = await this.call(this.a, 'GET', `/rest/api/3/issue/${key}/transitions`);
    const list = isObj(json) && Array.isArray(json.transitions) ? json.transitions : [];
    const t = list.find(
      (x): x is Json =>
        isObj(x) &&
        str(isObj(x.to) ? x.to.name : undefined)?.toLowerCase() === toName.toLowerCase(),
    );
    const id = t === undefined ? undefined : str(t.id);
    if (id === undefined) throw new Error(`No transition to "${toName}" is available for ${key}`);
    const path = `/rest/api/3/issue/${key}/transitions`;
    try {
      await this.call(this.a, 'POST', path, { transition: { id } });
    } catch (e) {
      // Some workflows require a resolution on the transition screen.
      if (e instanceof JiraApiError && e.status === 400 && toName.toLowerCase() === 'done') {
        await this.call(this.a, 'POST', path, {
          transition: { id },
          fields: { resolution: { name: 'Done' } },
        });
      } else throw e;
    }
  }

  private async comment(key: string, text: string, who: Identity): Promise<void> {
    await this.call(who, 'POST', `/rest/api/3/issue/${key}/comment`, { body: adfDoc(text) });
  }

  private async editFields(key: string, fields: Json): Promise<void> {
    await this.call(this.a, 'PUT', `/rest/api/3/issue/${key}`, { fields });
  }

  private async flaggedFieldId(): Promise<string> {
    const { json } = await this.call(this.a, 'GET', '/rest/api/3/field');
    const f = Array.isArray(json)
      ? json.find((x) => isObj(x) && str(x.name) === 'Flagged')
      : undefined;
    const id = isObj(f) ? str(f.id) : undefined;
    if (id === undefined) throw new Error('No "Flagged" field found on the site');
    return id;
  }

  private async assertUnassigned(key: string): Promise<void> {
    const { json } = await this.call(this.a, 'GET', `/rest/api/3/issue/${key}?fields=assignee`);
    const fields = isObj(json) && isObj(json.fields) ? json.fields : {};
    if (fields.assignee !== null && fields.assignee !== undefined) {
      throw new Error(
        'The test project auto-assigns new issues; enable "Unassigned" as the default assignee',
      );
    }
  }

  /** Creates every scenario issue and drives it through its real Jira history. Sequential on purpose (history order). */
  async seed(): Promise<SeedResult> {
    const tag = `HSE2E${Date.now().toString(36)}`;
    const actor = await this.identity();
    const texts: string[] = [];
    const make = async (role: Role, what: string): Promise<SeededIssue> => {
      const description = `${tag} ${role} description: ${what}`;
      const issue = await this.create(`${tag} ${role} item`, description);
      texts.push(issue.summary, description);
      return issue;
    };
    const issues = {} as Record<Role, SeededIssue>;
    for (const role of ROLES) issues[role] = await make(role, 'seeded by the live e2e');
    await this.assertUnassigned(issues.reassign.key);

    // 1. clean handoff: To Do -> In Progress, nothing else.
    await this.transition(issues.clean.key, 'In Progress');

    // 2. bounce: forward, then sent back to To Do.
    await this.transition(issues.bounce.key, 'In Progress');
    await this.transition(issues.bounce.key, 'To Do');

    // 3. reopen: forward, Done, reopened.
    await this.transition(issues.reopen.key, 'In Progress');
    await this.transition(issues.reopen.key, 'Done');
    await this.transition(issues.reopen.key, 'In Progress');

    // 4. clarification question (authored by a second identity when available).
    await this.transition(issues.clarify.key, 'In Progress');
    const question = `${tag} Which API version should this use?`;
    texts.push(question);
    await this.comment(issues.clarify.key, question, this.b ?? this.a);

    // 5. scope edit: the summary changes (any summary change is a scope signal).
    await this.transition(issues.scope.key, 'In Progress');
    const edited = `${tag} scope item (renamed)`;
    texts.push(edited);
    await this.editFields(issues.scope.key, { summary: edited });

    // 6. reassign: two assignee events after the handoff (assign, unassign).
    await this.transition(issues.reassign.key, 'In Progress');
    await this.call(this.a, 'PUT', `/rest/api/3/issue/${issues.reassign.key}/assignee`, {
      accountId: actor.accountId,
    });
    await this.call(this.a, 'PUT', `/rest/api/3/issue/${issues.reassign.key}/assignee`, {
      accountId: null,
    });

    // 7. flag (impediment).
    await this.transition(issues.flag.key, 'In Progress');
    await this.editFields(issues.flag.key, {
      [await this.flaggedFieldId()]: [{ value: 'Impediment' }],
    });

    await this.waitUntilSearchable();
    return { tag, issues, secondActor: this.b !== undefined, texts, actor };
  }

  /** An extra real edit used by the incremental-sync step. Returns the new summary (free text to scan for). */
  async renameIssue(issue: SeededIssue, suffix: string): Promise<string> {
    if (!this.tracked.has(issue.id))
      throw new Error('Refusing to edit an issue this seeder did not create');
    const summary = `${issue.summary} ${suffix}`;
    await this.editFields(issue.key, { summary });
    return summary;
  }

  /** Jira search is eventually consistent; discovery in the app uses it, so wait until every tracked issue is indexed. */
  async waitUntilSearchable(timeoutMs = 90_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const ids = [...this.tracked.keys()];
    while (Date.now() < deadline) {
      const jql = `id in (${ids.join(',')})`;
      const { json } = await this.call(
        this.a,
        'GET',
        `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=100&fields=summary`,
      );
      if (isObj(json) && Array.isArray(json.issues) && json.issues.length >= ids.length) return;
      await sleep(2000);
    }
    throw new Error('Seeded issues did not become searchable in time');
  }

  /** Deletes ONLY tracked ids, after re-verifying project and seed label. Everything else is refused, never touched. */
  async cleanup(ids: readonly string[] = [...this.tracked.keys()]): Promise<CleanupResult> {
    const out: CleanupResult = { deleted: [], refused: [] };
    for (const id of ids) {
      if (!/^\d+$/.test(id)) {
        out.refused.push({ id, reason: 'not a numeric issue id' });
        continue;
      }
      if (!this.tracked.has(id)) {
        out.refused.push({ id, reason: 'not created by this seeder' });
        continue;
      }
      let json: unknown;
      try {
        json = (await this.call(this.a, 'GET', `/rest/api/3/issue/${id}?fields=project,labels`))
          .json;
      } catch (e) {
        if (e instanceof JiraApiError && e.status === 404) {
          this.tracked.delete(id);
          continue; // already gone
        }
        throw e;
      }
      const fields = isObj(json) && isObj(json.fields) ? json.fields : {};
      const project = isObj(fields.project) ? str(fields.project.key) : undefined;
      const labels = Array.isArray(fields.labels) ? fields.labels : [];
      if (project !== this.env.projectKey) {
        out.refused.push({ id, reason: 'not in the e2e project' });
        continue;
      }
      if (!labels.includes(SEED_LABEL)) {
        out.refused.push({ id, reason: 'missing seed label' });
        continue;
      }
      await this.call(this.a, 'DELETE', `/rest/api/3/issue/${id}?deleteSubtasks=true`);
      this.tracked.delete(id);
      out.deleted.push(id);
    }
    return out;
  }
}

async function main(): Promise<number> {
  const env = readSeedEnv();
  if (env === undefined) {
    process.stderr.write(
      'Set JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN and E2E_PROJECT_KEY in your shell first.\n',
    );
    return 2;
  }
  const seeder = new JiraSeeder(env);
  const args = process.argv.slice(2);
  const ci = args.indexOf('--cleanup');
  if (ci >= 0) {
    // A fresh process has no tracked set: it may only delete ids that verify as seed issues of the test project.
    const ids = (args[ci + 1] ?? '').split(',').filter((s) => s !== '');
    for (const id of ids) seeder.tracked.set(id, '');
    const r = await seeder.cleanup(ids);
    process.stdout.write(`${JSON.stringify(r)}\n`);
    return r.refused.length > 0 ? 1 : 0;
  }
  await seeder.assertProjectEmpty();
  const r = await seeder.seed();
  process.stdout.write(
    `${JSON.stringify({ tag: r.tag, ids: Object.fromEntries(ROLES.map((x) => [x, r.issues[x].id])) })}\n`,
  );
  return 0;
}

if (isMainModule(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (e: unknown) => {
      process.stderr.write(
        `seed-jira failed: ${e instanceof Error ? e.message : 'unknown error'}\n`,
      );
      process.exit(1);
    },
  );
}
