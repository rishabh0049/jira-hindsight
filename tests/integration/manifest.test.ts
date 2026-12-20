import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { SchemaValidator } from '@forge/manifest';
import { describe, expect, it } from 'vitest';
import * as handlers from '@/handlers';
import { SYNC_QUEUE_KEY } from '@/adapters/forge/queue';
import { checkManifestSize } from '../../scripts/check-manifest-size';
import {
  KNOWN_SCHEMA_LAG,
  checkAppRovo,
  checkBuildArtifacts,
  filterKnownSchemaLag,
  runForgeValidator,
} from '../../scripts/check-forge-manifest';
import { checkScopes } from '../../scripts/check-scopes';
import {
  REPO_ROOT,
  getPath,
  loadManifest,
  moduleList,
  parseManifest,
} from '../../scripts/lib/manifest';

const m = loadManifest();
const doc = m.doc;
const fns = moduleList(doc, 'function');
const actions = moduleList(doc, 'action');
const actionKeys = actions.map((a) => String(a.key));
const resources = doc.resources as Record<string, unknown>[];
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

describe('manifest.yml', () => {
  it('parses and has the required modules', () => {
    for (const k of [
      'jira:projectPage',
      'jira:issuePanel',
      'rovo:agent',
      'rovo:skill',
      'rovo:mcp',
      'action',
      'consumer',
      'scheduledTrigger',
      'function',
    ]) {
      expect(moduleList(doc, k).length, k).toBeGreaterThan(0);
    }
    expect(actions).toHaveLength(4);
  });

  it('strict parse rejects duplicate keys', () => {
    expect(() => parseManifest('a: 1\na: 2\n')).toThrow();
    expect(() => parseManifest('- 1\n')).toThrow();
  });

  it('scopes are exactly the allowlist; no licensing/external/unsafe/remotes', () => {
    expect(checkScopes(doc)).toEqual([]);
    expect(strs(getPath(doc, 'permissions', 'scopes')).sort()).toEqual([
      'read:jira-work',
      'storage:app',
    ]);
    expect(getPath(doc, 'permissions', 'external')).toBeUndefined();
    expect(JSON.stringify(doc)).not.toMatch(/licensing|unsafe-inline|unsafe-eval/);
  });

  it('EC-69: adding a scope is caught by the allowlist check', () => {
    const bad = parseManifest(
      m.text.replace('- storage:app', '- storage:app\n    - write:jira-work'),
    );
    expect(checkScopes(bad).join()).toContain('write:jira-work');
  });

  it('size is under the 150 KB budget', () => {
    expect(checkManifestSize(m.bytes).status).toBe('ok');
    expect(checkManifestSize(150 * 1024).status).toBe('warn');
    expect(checkManifestSize(200 * 1024).status).toBe('fail');
  });

  it('every function handler resolves to an export of src/handlers/index.ts; keys <= 23 chars', () => {
    for (const f of fns) {
      const key = String(f.key);
      expect(key.length, key).toBeLessThanOrEqual(23);
      const [file, exportName] = String(f.handler).split('.');
      expect(file).toBe('forge-entry');
      expect(typeof (handlers as Record<string, unknown>)[exportName ?? ''], key).toBe('function');
    }
  });

  it('timeoutSeconds only on consumer/scheduled functions, within 1..900', () => {
    const allowed = new Set(
      [...moduleList(doc, 'consumer'), ...moduleList(doc, 'scheduledTrigger')].map((x) =>
        String(x.function),
      ),
    );
    for (const f of fns) {
      if (f.timeoutSeconds === undefined) continue;
      expect(allowed.has(String(f.key)), String(f.key)).toBe(true);
      expect(f.timeoutSeconds).toBeGreaterThanOrEqual(1);
      expect(f.timeoutSeconds).toBeLessThanOrEqual(900);
    }
  });

  it('every module function reference exists', () => {
    const keys = new Set(fns.map((f) => String(f.key)));
    const refs = [
      ...actions.map((a) => String(a.function)),
      ...moduleList(doc, 'consumer').map((c) => String(c.function)),
      ...moduleList(doc, 'scheduledTrigger').map((c) => String(c.function)),
      ...moduleList(doc, 'webtrigger').map((c) => String(c.function)),
      ...[...moduleList(doc, 'jira:projectPage'), ...moduleList(doc, 'jira:issuePanel')].map((c) =>
        String(getPath(c, 'resolver', 'function')),
      ),
    ];
    for (const r of refs) expect(keys.has(r), r).toBe(true);
  });

  it('consumer queue equals the adapter queue key', () => {
    expect(moduleList(doc, 'consumer')[0]?.queue).toBe(SYNC_QUEUE_KEY);
  });

  it('resources exist (or are the known UI build output) and keys <= 23 chars', () => {
    for (const r of resources) {
      expect(String(r.key).length).toBeLessThanOrEqual(23);
      const path = String(r.path);
      if (path === 'static/ui/build') continue;
      expect(existsSync(resolve(REPO_ROOT, path)), path).toBe(true);
    }
    const keys = new Set(resources.map((r) => String(r.key)));
    for (const mod of [
      ...moduleList(doc, 'jira:projectPage'),
      ...moduleList(doc, 'jira:issuePanel'),
    ]) {
      expect(keys.has(String(mod.resource))).toBe(true);
    }
  });

  it('icons referenced in the manifest exist in static/ui/public', () => {
    const panel = moduleList(doc, 'jira:issuePanel')[0];
    expect(existsSync(resolve(REPO_ROOT, 'static/ui/public', String(panel?.icon)))).toBe(true);
    const agent = moduleList(doc, 'rovo:agent')[0];
    const rel = String(agent?.icon).split(';')[1] ?? '';
    expect(existsSync(resolve(REPO_ROOT, 'static/ui/public', rel))).toBe(true);
  });

  it('agent prompt resolves to prompts/agent.md and is under 2 KB', () => {
    const agent = moduleList(doc, 'rovo:agent')[0];
    const [, spec] = String(agent?.prompt).split('resource:');
    const [rkey, rel] = (spec ?? '').split(';');
    const res = resources.find((r) => r.key === rkey);
    const file = resolve(REPO_ROOT, String(res?.path), rel ?? '');
    expect(statSync(file).size).toBeLessThan(2048);
    expect(readFileSync(file, 'utf8')).toContain('call get-handoff-brief');
  });

  it('agent/mcp/skill cross-references point at existing actions and skills', () => {
    const agent = moduleList(doc, 'rovo:agent')[0];
    for (const a of strs(agent?.actions)) expect(actionKeys).toContain(a);
    for (const a of strs(moduleList(doc, 'rovo:mcp')[0]?.tools)) expect(actionKeys).toContain(a);
    expect(moduleList(doc, 'rovo:mcp')).toHaveLength(1);
    expect(String(moduleList(doc, 'rovo:mcp')[0]?.name).length).toBeLessThanOrEqual(30);
    expect(String(agent?.name).length).toBeLessThanOrEqual(30);
    const skills = moduleList(doc, 'rovo:skill');
    for (const s of strs(agent?.skills)) expect(skills.map((x) => x.key)).toContain(s);
    for (const s of skills) {
      for (const t of strs(getPath(s, 'dependencies', 'tools'))) expect(actionKeys).toContain(t);
      const dir = String(getPath(s, 'source', 'dir'));
      const md = readFileSync(resolve(REPO_ROOT, dir, 'SKILL.md'), 'utf8');
      const fm = /^---\n([\s\S]*?)\n---/.exec(md)?.[1] ?? '';
      const name = /^name:\s*(.+)$/m.exec(fm)?.[1]?.trim();
      expect(name).toBe(dir.split('/').pop());
      expect(name).toMatch(/^[a-z0-9-]+$/);
      expect(name?.length).toBeLessThanOrEqual(55);
      const allowed = (/^allowed-tools:\s*(.+)$/m.exec(fm)?.[1] ?? '').split(/\s+/);
      for (const t of strs(getPath(s, 'dependencies', 'tools'))) expect(allowed).toContain(t);
      expect(md.split('\n').length).toBeLessThanOrEqual(500);
    }
  });

  it('all actions are GET, share one function, and describe every input', () => {
    for (const a of actions) {
      expect(a.actionVerb).toBe('GET');
      expect(a.function).toBe('rovo-router');
      // The Forge schema rejects action descriptions over 255 characters (found by `npm run check:forge`).
      expect(String(a.description).length).toBeGreaterThan(50);
      expect(String(a.description).length).toBeLessThanOrEqual(255);
      for (const inp of Object.values(a.inputs as Record<string, Record<string, unknown>>)) {
        expect(['string', 'integer', 'number', 'boolean']).toContain(inp.type);
        expect(typeof inp.required).toBe('boolean');
        expect(String(inp.description).length).toBeGreaterThan(10);
      }
    }
  });

  it('app.rovo constraints (tag <= 8, description <= 100, keywords combined <= 50)', () => {
    const rovo = getPath(doc, 'app', 'rovo') as {
      tag: string;
      description: string;
      keywords: string[];
    };
    expect(rovo.tag.length).toBeLessThanOrEqual(8);
    expect(rovo.description.length).toBeLessThanOrEqual(100);
    expect(rovo.keywords.join('').length).toBeLessThanOrEqual(50);
  });

  it('app.rovo is valid, and is mandatory when rovo:skill / rovo:mcp are defined', () => {
    expect(checkAppRovo(doc)).toEqual([]);
    const { rovo: _omit, ...appWithoutRovo } = doc.app as Record<string, unknown>;
    expect(checkAppRovo({ ...doc, app: appWithoutRovo }).join()).toContain('app.rovo is required');
    expect(
      checkAppRovo({ ...doc, app: { ...appWithoutRovo, rovo: { tag: 'toolongtag1' } } }).length,
    ).toBeGreaterThan(2);
    expect(
      checkAppRovo({ app: { rovo: { tag: 'ok', description: 'd', keywords: ['x'.repeat(51)] } } }),
    ).toEqual(['app.rovo.keywords combined length must be at most 50 characters']);
    expect(checkAppRovo({ modules: { 'jira:projectPage': [] }, app: {} })).toEqual([]);
  });

  it('only the known app.rovo schema-lag error is tolerated by the Forge validator wrapper', () => {
    const lag = { message: KNOWN_SCHEMA_LAG, level: 'error' };
    const real = { message: 'action property description must NOT have more than 255 characters' };
    expect(filterKnownSchemaLag([lag, real], doc)).toEqual({ remaining: [real], ignored: [lag] });
    // Without app.rovo that message cannot be schema lag, so it is not ignored.
    expect(filterKnownSchemaLag([lag], { app: {} }).remaining).toEqual([lag]);
  });

  it('runtime and app id placeholder', () => {
    expect(getPath(doc, 'app', 'runtime', 'name')).toBe('nodejs24.x');
    expect(String(getPath(doc, 'app', 'id'))).toMatch(/^ari:cloud:ecosystem::app\/[0-9a-f-]{36}$/);
  });

  it('EC-68 / ADR-0017: default manifest has no web trigger (Runs on Atlassian); handler still 404s without E2E_TOKEN', async () => {
    expect(moduleList(doc, 'webtrigger')).toEqual([]);
    expect(fns.map((f) => String(f.key))).not.toContain('e2e-webtrigger');
    expect((await handlers.e2eWebtrigger({ method: 'GET', path: '/health' })).statusCode).toBe(404);
  });

  it('ADR-0017: development e2e overlay adds a v2 dynamic web trigger and the matching function', async () => {
    const e2e = loadManifest(resolve(REPO_ROOT, 'manifest.e2e.yml'));
    const w = moduleList(e2e.doc, 'webtrigger')[0];
    expect(w).toMatchObject({
      key: 'e2e-hooks',
      function: 'e2e-webtrigger',
      urlFormat: 'v2',
      response: { type: 'dynamic' },
    });
    expect(moduleList(e2e.doc, 'function').map((f) => String(f.key))).toContain('e2e-webtrigger');
    expect(checkScopes(e2e.doc).join('\n')).toMatch(/dynamic or untyped/);
  });
});

/**
 * The same check `forge lint` / `forge deploy` run: Forge's OWN manifest schema and validators (@forge/manifest), not our
 * reading of the docs. Every Forge-side limit (action description <= 255, input counts/types, agent name <= 30,
 * conversation starter <= 85, timeoutSeconds, enums, ...) is enforced here, offline, without needing `npm run build`.
 */
describe('manifest.yml against the real Forge manifest schema (@forge/manifest)', () => {
  it('passes the full Forge validator (only the documented app.rovo schema lag is tolerated)', async () => {
    try {
      const cwd = process.cwd();
      process.chdir(cwd);
    } catch {
      // Vitest worker threads (Stryker dry runs) cannot chdir; `npm run check:forge` still runs this for real.
      return;
    }
    const { violations } = await runForgeValidator();
    expect(violations).toEqual([]);
  });

  it('e2e overlay parses and keeps the same scopes as the default manifest', () => {
    const e2e = loadManifest(resolve(REPO_ROOT, 'manifest.e2e.yml'));
    expect(strs(getPath(e2e.doc, 'permissions', 'scopes')).sort()).toEqual([
      'read:jira-work',
      'storage:app',
    ]);
    expect(getPath(e2e.doc, 'permissions', 'external')).toBeUndefined();
  });

  it('build artifacts: every handler file and resource dir the manifest names exists (after `npm run build`); the check bites', () => {
    const all = (): boolean => true;
    expect(checkBuildArtifacts(doc, all)).toEqual([]);
    const missing = checkBuildArtifacts(doc, () => false);
    expect(missing.length).toBe(fns.length + resources.length);
    expect(missing.join('\n')).toContain('forge-entry.uiResolver');
    expect(
      checkBuildArtifacts(
        { modules: { function: [{ key: 'f', handler: 'nodot' }] }, resources: [] },
        all,
      ),
    ).toHaveLength(1);
    // Real disk: the generated bundle and the Custom UI build are what `forge deploy` uploads.
    if (existsSync(resolve(REPO_ROOT, 'src/forge-entry.js'))) {
      expect(checkBuildArtifacts(doc).filter((v) => v.startsWith('function'))).toEqual([]);
    }
  });

  it('the schema check bites: an action description over 255 chars, an unknown action input type and a 31-char agent name are rejected', async () => {
    const schema = JSON.parse(
      readFileSync(
        resolve(REPO_ROOT, 'node_modules/@forge/manifest/out/schema/manifest-schema.json'),
        'utf8',
      ),
    ) as object;
    const validator = new SchemaValidator<unknown>(schema);
    const messagesFor = async (mutate: (d: Record<string, unknown>) => void): Promise<string> => {
      const copy = structuredClone(doc);
      delete (copy.app as Record<string, unknown>).rovo; // documented schema lag, validated by checkAppRovo
      mutate(copy);
      const r = await validator.validate({ yamlContent: copy, yamlContentByLine: [] });
      return (r.errors ?? []).map((e) => e.message).join('\n');
    };
    const actionsOf = (d: Record<string, unknown>): Record<string, unknown>[] =>
      (d.modules as Record<string, Record<string, unknown>[]>).action!;

    expect(await messagesFor(() => undefined)).toBe('');
    expect(await messagesFor((d) => (actionsOf(d)[0]!.description = 'x'.repeat(256)))).toContain(
      '255',
    );
    expect(
      await messagesFor((d) => {
        const inputs = actionsOf(d)[0]!.inputs as Record<string, Record<string, unknown>>;
        inputs.issueKey!.type = 'array';
      }),
    ).not.toBe('');
    expect(
      await messagesFor((d) => {
        const agents = (d.modules as Record<string, Record<string, unknown>[]>)['rovo:agent']!;
        agents[0]!.name = 'x'.repeat(31);
      }),
    ).not.toBe('');
  });
});
