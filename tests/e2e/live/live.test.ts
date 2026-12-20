/**
 * API-level LIVE e2e (plan/08 §6.1). Skipped unless every required variable is exported in YOUR shell (never read from files):
 *
 *   JIRA_BASE_URL       https://<site>.atlassian.net
 *   JIRA_EMAIL          Jira identity that creates/transitions the seeded issues
 *   JIRA_API_TOKEN      its API token
 *   E2E_PROJECT_KEY     dedicated, otherwise EMPTY test project (statuses: To Do, In Progress, Done; unassigned by default)
 *   E2E_WEBTRIGGER_URL  base URL of the deployed `e2e-hooks` web trigger (development environment only)
 *   E2E_TOKEN           value of the app's encrypted `E2E_TOKEN` variable (sent as header `x-hindsight-e2e`)
 *   optional: JIRA_EMAIL_B / JIRA_API_TOKEN_B (second identity authoring the clarification comment; without it the
 *             clarify signal is correctly NOT counted), E2E_CLOCK_OFFSET_HOURS (default 80, must exceed the 72 h window)
 *
 * Flow: POST /reset → POST /clock (+80 h so windows close) → POST /enable → seed → POST /sync → GET /snapshot → exact
 * assertions → idempotent second sync → extra edit → incremental sync. Seeded issues are deleted afterwards (tracked ids,
 * test project only) and the clock offset is reset to 0.
 *
 * Requires the development deploy of `manifest.e2e.yml` (dynamic web trigger). The default `manifest.yml` omits that
 * module so production stays eligible for Runs on Atlassian (ADR-0017).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JiraSeeder, readSeedEnv } from '../../../scripts/seed-jira';
import type { SeedResult } from '../../../scripts/seed-jira';

interface WtEnv {
  url: string;
  token: string;
}

function readWtEnv(env: NodeJS.ProcessEnv = process.env): WtEnv | undefined {
  const url = env.E2E_WEBTRIGGER_URL?.trim().replace(/\/+$/, '');
  const token = env.E2E_TOKEN;
  return url && token && url.startsWith('https://') ? { url, token } : undefined;
}

const seedEnv = readSeedEnv();
const wtEnv = readWtEnv();
const enabled = seedEnv !== undefined && wtEnv !== undefined;
const offsetHours = Number(process.env.E2E_CLOCK_OFFSET_HOURS ?? '80');

interface Edge {
  id: string;
  n: number;
  k: number;
  pending: number;
  signals: { signal: string; count: number }[];
}
interface Snap {
  manifest: {
    seq: number;
    runId: string;
    degraded: string[];
    coverage: { analyzed: number; eligible: number; pct: number };
  };
  agg: { overall: { n: number; k: number; pending: number }; edges: Edge[] };
}

describe.skipIf(!enabled)('live e2e: Jira → sync → snapshot (development site)', () => {
  // The describe body is evaluated even when skipped, so fall back to inert placeholders.
  const env = seedEnv ?? {
    baseUrl: 'https://skipped.invalid',
    email: '',
    token: '',
    projectKey: 'SKIP',
  };
  const wt = wtEnv ?? { url: 'https://skipped.invalid', token: '' };
  const project = env.projectKey;
  const seeder = new JiraSeeder(env);
  let seed: SeedResult;
  let first: Snap;
  const written: string[] = [];

  async function hook(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await fetch(`${wt.url}${path}`, {
      method,
      headers: {
        'x-hindsight-e2e': wt.token,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return {
      status: res.status,
      json: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
    };
  }

  async function snapshot(): Promise<Snap> {
    const r = await hook('GET', `/snapshot?projectKey=${project}`);
    expect(r.status, 'GET /snapshot').toBe(200);
    return r.json as unknown as Snap;
  }

  async function sync(): Promise<void> {
    const r = await hook('POST', '/sync', { projectKey: project });
    expect(r.status === 200 || r.status === 202, `POST /sync -> ${String(r.status)}`).toBe(true);
    if (r.status === 202) {
      // Run exceeded the hook's 55 s budget: poll until the snapshot of that run is published.
      const runId = r.json.runId as string;
      for (let i = 0; i < 90; i++) {
        await new Promise((res) => setTimeout(res, 5000));
        const s = await hook('GET', `/snapshot?projectKey=${project}`);
        if (s.status === 200 && (s.json as unknown as Snap).manifest.runId === runId) return;
      }
      throw new Error('sync did not finish in time');
    }
    expect(r.json.status).toBe('completed');
  }

  const edge = (s: Snap, id: string): Edge => {
    const e = s.agg.edges.find((x) => x.id === id);
    if (e === undefined) throw new Error(`edge ${id} missing`);
    return e;
  };
  const sig = (e: Edge, name: string): number =>
    e.signals.find((x) => x.signal === name)?.count ?? 0;

  beforeAll(async () => {
    expect(
      (await hook('GET', '/health')).status,
      'e2e hooks reachable (E2E_TOKEN set on the app?)',
    ).toBe(200);
    expect((await hook('POST', '/reset', { projectKey: project })).status, 'POST /reset').toBe(200);
    expect(
      (await hook('POST', '/clock', { offsetMs: offsetHours * 3_600_000 })).status,
      'POST /clock',
    ).toBe(200);
    const en = await hook('POST', '/enable', { projectKey: project });
    expect(en.status, 'POST /enable').toBe(200);
    await seeder.assertProjectEmpty();
    seed = await seeder.seed();
    written.push(...seed.texts);
  });

  afterAll(async () => {
    await hook('POST', '/clock', { offsetMs: 0 }).catch(() => undefined);
    // Deletes ONLY the issues this run created (tracked ids, test project, seed label).
    const r = await seeder.cleanup();
    expect(r.refused).toEqual([]);
  });

  it('first sync publishes exactly the seeded edges, signals and instances; coverage is 100%', async () => {
    await sync();
    first = await snapshot();
    const { manifest, agg } = first;
    expect(manifest.coverage).toEqual({ analyzed: 7, eligible: 7, pct: 100 });
    expect(manifest.degraded).toEqual([]);
    expect(agg.overall).toMatchObject({ n: 8, k: 2, pending: 0 });
    expect(agg.edges.map((e) => e.id).sort()).toEqual(['build>done', 'define>build']);

    const db = edge(first, 'define>build');
    expect(db).toMatchObject({ n: 7, k: 1, pending: 0 });
    expect(sig(db, 'bounce')).toBe(1);
    expect(sig(db, 'scope')).toBe(1);
    expect(sig(db, 'reassign')).toBe(1);
    expect(sig(db, 'blocked')).toBe(1);
    expect(sig(db, 'reopen')).toBe(0);
    expect(sig(db, 'clarify')).toBe(seed.secondActor ? 1 : 0);

    const bd = edge(first, 'build>done');
    expect(bd).toMatchObject({ n: 1, k: 1, pending: 0 });
    expect(sig(bd, 'reopen')).toBe(1);
  });

  it('stores and returns no free text, keys, emails or account ids', () => {
    const body = JSON.stringify(first);
    for (const t of written) expect(body).not.toContain(t);
    expect(body).not.toContain(seed.tag);
    expect(body).not.toContain(seed.actor.accountId);
    expect(body).not.toContain(seed.actor.email);
    if (seed.actor.displayName.length >= 4) expect(body).not.toContain(seed.actor.displayName);
    for (const i of Object.values(seed.issues)) expect(body).not.toContain(i.key);
    expect(body).not.toMatch(new RegExp(`\\b${project}-\\d+\\b`));
  });

  it('a second sync with no edits is idempotent', async () => {
    await sync();
    const second = await snapshot();
    expect(second.manifest.seq).toBeGreaterThan(first.manifest.seq);
    expect(second.manifest.coverage).toEqual(first.manifest.coverage);
    expect(second.agg.overall).toEqual(first.agg.overall);
    expect(second.agg.edges).toEqual(first.agg.edges);
  });

  it('an extra edit is picked up incrementally (scope signal on the clean handoff)', async () => {
    const before = await snapshot();
    written.push(await seeder.renameIssue(seed.issues.clean, 'extra edit'));
    await seeder.waitUntilSearchable();
    await sync();
    const after = await snapshot();
    expect(after.manifest.seq).toBeGreaterThan(before.manifest.seq);
    const db = edge(after, 'define>build');
    expect(db).toMatchObject({ n: 7, k: 1 });
    expect(sig(db, 'scope')).toBe(2);
    expect(after.agg.overall).toMatchObject({ n: 8, k: 2, pending: 0 });
    for (const t of written) expect(JSON.stringify(after)).not.toContain(t);
  });
});
