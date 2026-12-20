import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBackend, buildOptions, formatSize } from '../../../../scripts/build-backend';
import { main as cspMain, scanContent, scanDirectory } from '../../../../scripts/check-csp';
import { main as sizeMain } from '../../../../scripts/check-manifest-size';
import { ALLOWED_SCOPES, checkScopes, main as scopesMain } from '../../../../scripts/check-scopes';
import { isMainModule } from '../../../../scripts/lib/main';
import { REPO_ROOT, getPath, loadManifest, moduleList } from '../../../../scripts/lib/manifest';

const rules = (file: string, c: string): string[] => scanContent(file, c).map((v) => v.rule);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('check-csp scanContent', () => {
  it.each([
    ['inline script', 'a.html', '<html><script>alert(1)</script></html>', 'inline-script'],
    ['inline module script', 'a.html', '<script type="module">x()</script>', 'inline-script'],
    ['style tag', 'a.html', '<style>a{}</style>', 'style-tag'],
    ['style attribute', 'a.html', '<div class="a" style="color:red">', 'style-attribute'],
    ['event handler', 'a.html', '<button onclick="x()">', 'inline-event-handler'],
    ['eval', 'a.js', 'var a=eval("1")', 'eval'],
    ['new Function', 'a.js', 'var f=new Function("return 1")', 'new-function'],
    ['external url js', 'a.js', 'fetch("https://evil.example/x")', 'external-url'],
    [
      'external url css',
      'a.css',
      '@import url(https://fonts.googleapis.com/x.css);',
      'external-url',
    ],
    [
      'external script src',
      'a.html',
      '<script src="https://cdn.example/x.js"></script>',
      'external-url',
    ],
    ['svg script', 'a.svg', '<svg><script>1</script></svg>', 'inline-script'],
  ] as const)('flags %s', (_n, file, content, rule) => {
    expect(rules(file, content)).toContain(rule);
  });

  it('accepts clean output, local scripts, XML namespaces, React error decoder, and lookalikes', () => {
    expect(
      rules(
        'index.html',
        '<script type="module" src="./assets/a.js"></script><link rel="stylesheet" href="./a.css">',
      ),
    ).toEqual([]);
    expect(
      rules(
        'a.js',
        'x="http://www.w3.org/2000/svg";y="https://react.dev/errors/"+1;retrieval(1);medieval (2);o.eval(3)',
      ),
    ).toEqual([]);
    expect(rules('a.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>')).toEqual([]);
    expect(rules('a.js', 'const style="x"; el.style.setProperty("--a","1")')).toEqual([]);
  });

  it('reports line, column and a snippet', () => {
    const v = scanContent('a.html', 'ok\n<style>x</style>')[0];
    expect(v).toMatchObject({ rule: 'style-tag', line: 2, column: 1 });
    expect(v?.snippet).toContain('<style>');
  });
});

describe('check-csp directory scan and CLI', () => {
  it('scans recursively and exits 1 on violations, 0 when clean, 2 when missing/empty', () => {
    const root = mkdtempSync(join(tmpdir(), 'csp-'));
    mkdirSync(join(root, 'assets'));
    writeFileSync(join(root, 'index.html'), '<script src="./assets/a.js"></script>');
    writeFileSync(join(root, 'assets', 'a.js'), 'console.log(1)');
    writeFileSync(join(root, 'assets', 'logo.png'), 'ignored eval(1)');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(scanDirectory(root)).toMatchObject({ filesScanned: 2, violations: [] });
    expect(cspMain([root])).toBe(0);
    expect(log).toHaveBeenCalled();
    writeFileSync(join(root, 'assets', 'b.js'), 'eval("x")');
    expect(cspMain([root])).toBe(1);
    expect(err.mock.calls.flat().join('\n')).toContain('b.js:1');
    expect(cspMain([join(root, 'missing')])).toBe(2);
    expect(err.mock.calls.flat().join('\n')).toContain('npm run build:ui');
    const empty = mkdtempSync(join(tmpdir(), 'csp-empty-'));
    expect(cspMain([empty])).toBe(2);
  });
});

describe('check-scopes', () => {
  const base = () => structuredClone(loadManifest().doc);
  it('passes the real manifest', () => {
    expect(checkScopes(base())).toEqual([]);
    expect(ALLOWED_SCOPES).toHaveLength(2);
  });
  it.each([
    [
      'extra scope',
      (d: Record<string, unknown>) =>
        (d.permissions as { scopes: string[] }).scopes.push('write:jira-work'),
      'write:jira-work',
    ],
    [
      'missing scope',
      (d: Record<string, unknown>) => (d.permissions as { scopes: string[] }).scopes.pop(),
      'missing',
    ],
    [
      'external',
      (d: Record<string, unknown>) =>
        ((d.permissions as Record<string, unknown>).external = { fetch: { backend: ['x'] } }),
      'external',
    ],
    [
      'content styles',
      (d: Record<string, unknown>) =>
        ((d.permissions as Record<string, unknown>).content = { styles: ['unsafe-inline'] }),
      'unsafe',
    ],
    [
      'licensing',
      (d: Record<string, unknown>) =>
        ((d.app as Record<string, unknown>).licensing = { enabled: true }),
      'licensing',
    ],
    ['remotes', (d: Record<string, unknown>) => (d.remotes = [{ key: 'x' }]), 'remotes'],
    [
      'dynamic webtrigger',
      (d: Record<string, unknown>) => {
        const modules = d.modules as Record<string, unknown>;
        modules.webtrigger = [
          { key: 'e2e-hooks', function: 'e2e-webtrigger', response: { type: 'dynamic' } },
        ];
      },
      'dynamic or untyped',
    ],
    [
      'no scopes',
      (d: Record<string, unknown>) => delete (d.permissions as Record<string, unknown>).scopes,
      'must be a list',
    ],
    [
      'duplicate scope',
      (d: Record<string, unknown>) =>
        (d.permissions as { scopes: string[] }).scopes.push('storage:app'),
      'duplicates',
    ],
  ])('flags %s', (_n, mutate, text) => {
    const d = base();
    mutate(d);
    expect(checkScopes(d).join('\n')).toContain(text);
  });
  it('--allow extends the allowlist explicitly', () => {
    const d = base();
    (d.permissions as { scopes: string[] }).scopes.push('read:jira-user');
    expect(checkScopes(d).length).toBeGreaterThan(0);
    expect(checkScopes(d, { extraAllowed: ['read:jira-user'] })).toEqual([]);
  });
  it('CLI exit codes', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(scopesMain([])).toBe(0);
    expect(scopesMain(['--allow', 'read:jira-user'])).toBe(0);
    expect(scopesMain(['/nonexistent/manifest.yml'])).toBe(2);
    const dir = mkdtempSync(join(tmpdir(), 'mf-'));
    const bad = join(dir, 'm.yml');
    writeFileSync(bad, 'permissions:\n  scopes: [write:jira-work]\n');
    expect(scopesMain([bad])).toBe(1);
  });
});

describe('check-manifest-size CLI', () => {
  it('ok / warn / strict / fail / unreadable', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dir = mkdtempSync(join(tmpdir(), 'sz-'));
    const mk = (kb: number) => {
      const p = join(dir, `m${kb}.yml`);
      writeFileSync(p, 'x'.repeat(kb * 1024));
      return p;
    };
    expect(sizeMain([])).toBe(0);
    expect(sizeMain([mk(160)])).toBe(0);
    expect(sizeMain([mk(160), '--strict'])).toBe(1);
    expect(sizeMain([mk(201)])).toBe(1);
    expect(sizeMain([join(dir, 'nope.yml')])).toBe(2);
  });
});

describe('build-backend', () => {
  it('formats sizes and builds the options for node24 ESM with @forge external', () => {
    expect(formatSize(2048)).toBe('2.0 KB');
    expect(formatSize(3 * 1024 * 1024)).toBe('3.00 MB');
    expect(buildOptions()).toMatchObject({
      format: 'esm',
      platform: 'node',
      target: 'node24',
      external: ['@forge/*'],
      bundle: true,
    });
  });

  it('bundles the real handlers (all six exports, @forge not inlined) into a temp file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb-'));
    const out = join(dir, 'forge-entry.js');
    const r = await buildBackend(REPO_ROOT, { outfile: out, sourcemap: false });
    expect(r.ok).toBe(true);
    expect(existsSync(out)).toBe(true);
    const mod = (await import(/* @vite-ignore */ out)) as Record<string, unknown>;
    expect(Object.keys(mod).sort()).toEqual([
      'e2eWebtrigger',
      'rovoRouter',
      'scheduledSync',
      'syncConsumer',
      'uiResolver',
      'watchdog',
    ]);
  });

  it('bundles the adapters too: only @forge/* and node:* remain external', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb2-'));
    const entry = join(dir, 'entry.ts');
    writeFileSync(
      entry,
      `export { createAdapters } from ${JSON.stringify(join(REPO_ROOT, 'src/adapters/index.ts'))};`,
    );
    const r = await buildBackend(REPO_ROOT, {
      entryPoints: [entry],
      outfile: join(dir, 'o.js'),
      sourcemap: false,
    });
    expect(r.ok).toBe(true);
    const imports = Object.values(r.result?.metafile?.outputs ?? {}).flatMap((o) =>
      o.imports.map((i) => i.path),
    );
    expect(imports.every((p) => p.startsWith('@forge/') || p.startsWith('node:'))).toBe(true);
  });

  it('reports failures instead of throwing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb3-'));
    const entry = join(dir, 'bad.ts');
    writeFileSync(entry, 'import "./does-not-exist";');
    const r = await buildBackend(REPO_ROOT, { entryPoints: [entry], outfile: join(dir, 'o.js') });
    expect(r.ok).toBe(false);
    expect(r.errors.length).toBeGreaterThan(0);
  });
});

describe('lib', () => {
  it('manifest helpers tolerate missing paths', () => {
    const { doc } = loadManifest();
    expect(getPath(doc, 'nope', 'x')).toBeUndefined();
    expect(moduleList(doc, 'nope')).toEqual([]);
  });
  it('isMainModule is false when imported', () => {
    expect(isMainModule(import.meta.url)).toBe(false);
    expect(isMainModule('file:///nonexistent.ts')).toBe(false);
  });
});
