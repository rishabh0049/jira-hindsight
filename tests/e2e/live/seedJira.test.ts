/** Offline checks of scripts/seed-jira.ts with an injected fetch: no network, no credentials. */
import { describe, expect, it } from 'vitest';
import { JiraSeeder, SEED_LABEL, readSeedEnv } from '../../../scripts/seed-jira';
import type { FetchLike } from '../../../scripts/seed-jira';

const env = {
  baseUrl: 'https://example.invalid',
  email: 'a@example.invalid',
  token: 'tok',
  projectKey: 'E2E',
};

function fakeFetch(issues: Record<string, { project: string; labels: string[] }>): {
  f: FetchLike;
  deleted: string[];
  auth: Set<string | null>;
} {
  const deleted: string[] = [];
  const auth = new Set<string | null>();
  const f: FetchLike = (url, init) => {
    auth.add(new Headers(init.headers).get('authorization'));
    const path = url.replace(env.baseUrl, '');
    const id = /\/issue\/(\d+)/.exec(path)?.[1] ?? '';
    if (init.method === 'DELETE') {
      deleted.push(id);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    const rec = issues[id];
    if (rec === undefined) return Promise.resolve(new Response('{}', { status: 404 }));
    return Promise.resolve(
      new Response(
        JSON.stringify({ fields: { project: { key: rec.project }, labels: rec.labels } }),
        { status: 200 },
      ),
    );
  };
  return { f, deleted, auth };
}

describe('seed-jira (offline)', () => {
  it('readSeedEnv needs all vars, an https base URL and a valid project key', () => {
    expect(readSeedEnv({})).toBeUndefined();
    expect(
      readSeedEnv({
        JIRA_BASE_URL: 'http://x',
        JIRA_EMAIL: 'e',
        JIRA_API_TOKEN: 't',
        E2E_PROJECT_KEY: 'E2E',
      }),
    ).toBeUndefined();
    expect(
      readSeedEnv({
        JIRA_BASE_URL: 'https://x.invalid/',
        JIRA_EMAIL: 'e',
        JIRA_API_TOKEN: 't',
        E2E_PROJECT_KEY: 'bad key',
      }),
    ).toBeUndefined();
    expect(
      readSeedEnv({
        JIRA_BASE_URL: 'https://x.invalid/',
        JIRA_EMAIL: 'e',
        JIRA_API_TOKEN: 't',
        E2E_PROJECT_KEY: 'E2E',
      }),
    ).toMatchObject({ baseUrl: 'https://x.invalid', projectKey: 'E2E' });
  });

  it('cleanup deletes only tracked, verified seed issues of the test project', async () => {
    const { f, deleted, auth } = fakeFetch({
      '1': { project: 'E2E', labels: [SEED_LABEL] },
      '2': { project: 'OTHER', labels: [SEED_LABEL] },
      '3': { project: 'E2E', labels: ['manual'] },
      '4': { project: 'E2E', labels: [SEED_LABEL] },
    });
    const s = new JiraSeeder(env, f);
    for (const id of ['1', '2', '3']) s.tracked.set(id, `E2E-${id}`);
    const r = await s.cleanup(['1', '2', '3', '4', 'abc']);
    expect(deleted).toEqual(['1']);
    expect(r.deleted).toEqual(['1']);
    expect(r.refused.map((x) => x.id).sort()).toEqual(['2', '3', '4', 'abc']);
    expect([...s.tracked.keys()].sort()).toEqual(['2', '3']);
    // Basic auth is built from env in memory and is the only credential sent.
    expect([...auth]).toEqual([`Basic ${Buffer.from('a@example.invalid:tok').toString('base64')}`]);
  });

  it('refuses to edit an issue it did not create', async () => {
    const s = new JiraSeeder(env, () => Promise.resolve(new Response('{}', { status: 200 })));
    await expect(s.renameIssue({ id: '9', key: 'E2E-9', summary: 's' }, 'x')).rejects.toThrow(
      /did not create/,
    );
  });
});
