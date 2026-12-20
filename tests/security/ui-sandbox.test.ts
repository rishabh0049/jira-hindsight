/**
 * SEC-10 (XSS) and SEC-11 (iframe sandbox) for the Custom UI. Static analysis of `static/ui/src` (TypeScript AST, so
 * comments and strings cannot fool it) plus the active ESLint configuration. The rendering counterpart, which feeds
 * hostile strings into every component, is `static/ui/src/security/hostile.test.tsx`.
 *
 * Every rule has a positive control (a snippet that MUST be flagged), so a scanner that silently stops matching fails.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const UI_SRC = join(ROOT, 'static/ui/src');

// ───────────── scanner ─────────────

interface Violation {
  rule: string;
  line: number;
  text: string;
}

/** Names of the `@forge/bridge` exports the UI is allowed to use (SEC-11: nothing but the sanctioned bridge). */
const ALLOWED_BRIDGE_IMPORTS = new Set(['invoke', 'requestJira', 'view', 'router', 'events']);

const DOM_HTML_SINKS = new Set([
  'innerHTML',
  'outerHTML',
  'insertAdjacentHTML',
  'createContextualFragment',
  'srcdoc',
  'srcDoc',
  'dangerouslySetInnerHTML',
]);
/** Identifiers that must not appear at all. */
const FORBIDDEN_IDENTIFIERS: Readonly<Record<string, string>> = {
  DOMParser: 'xss-html-sink',
  postMessage: 'sec11-postmessage',
  onmessage: 'sec11-message-handler',
  MessageChannel: 'sec11-message-handler',
  BroadcastChannel: 'sec11-message-handler',
  XMLHttpRequest: 'no-egress',
  WebSocket: 'no-egress',
  EventSource: 'no-egress',
  sendBeacon: 'no-egress',
  importScripts: 'no-egress',
  Worker: 'no-worker',
  SharedWorker: 'no-worker',
  serviceWorker: 'no-worker',
};
const URL_ATTRIBUTES = new Set(['href', 'src', 'srcdoc', 'srcDoc', 'action', 'formAction']);
/** Intrinsic elements that load or execute something. The UI has no use for any of them. */
const FORBIDDEN_ELEMENTS = new Set([
  'script',
  'iframe',
  'frame',
  'object',
  'embed',
  'img',
  'video',
  'audio',
  'source',
  'link',
  'base',
]);
const GLOBAL_ROOTS = new Set(['window', 'globalThis', 'self', 'document', 'top', 'parent']);

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function isStringLike(node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

/** True only when a URL in `text` is hosted on w3.org, not when that name appears as a substring. */
function isW3OrgUrlSnippet(text: string): boolean {
  const match = /https?:\/\/[^\s"'<>]+/i.exec(text);
  if (match === null) return false;
  try {
    const host = new URL(match[0]).hostname.toLowerCase();
    return host === 'w3.org' || host === 'www.w3.org';
  } catch {
    return false;
  }
}

function jsxAttrString(attr: ts.JsxAttribute): string | null {
  const init = attr.initializer;
  if (init === undefined) return null;
  if (ts.isStringLiteral(init)) return init.text;
  if (ts.isJsxExpression(init) && init.expression && isStringLike(init.expression)) {
    return init.expression.text;
  }
  return null;
}

export function scanSource(fileName: string, source: string): Violation[] {
  const kind = fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.ES2022, true, kind);
  const out: Violation[] = [];
  const add = (rule: string, node: ts.Node): void => {
    out.push({ rule, line: lineOf(sf, node), text: node.getText(sf).slice(0, 80) });
  };

  const visit = (node: ts.Node): void => {
    // ── imports ──
    if (ts.isImportDeclaration(node) && isStringLike(node.moduleSpecifier)) {
      const mod = node.moduleSpecifier.text;
      if (mod === '@forge/bridge') {
        const bindings = node.importClause?.namedBindings;
        if (node.importClause?.name || (bindings && ts.isNamespaceImport(bindings))) {
          add('sec11-bridge-surface', node); // default / namespace imports hide what is used
        } else if (bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            if (!ALLOWED_BRIDGE_IMPORTS.has((el.propertyName ?? el.name).text)) {
              add('sec11-bridge-surface', el);
            }
          }
        }
      } else if (/^https?:/i.test(mod)) {
        add('no-egress', node);
      }
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const arg = node.arguments[0];
      if (arg === undefined || !isStringLike(arg) || /^https?:/i.test(arg.text)) {
        add('no-egress', node);
      }
    }

    // ── identifiers and property names ──
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      const name = node.text;
      if (DOM_HTML_SINKS.has(name)) add('xss-html-sink', node);
      const forbidden = FORBIDDEN_IDENTIFIERS[name];
      if (forbidden !== undefined && Object.hasOwn(FORBIDDEN_IDENTIFIERS, name)) {
        add(forbidden, node);
      }
    }

    // ── calls ──
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const arg0 = node.arguments[0];
      if (ts.isIdentifier(callee)) {
        if (callee.text === 'eval' || callee.text === 'Function') add('xss-eval', node);
        if (callee.text === 'fetch') add('no-egress', node);
        if (callee.text === 'open') add('sec11-window-open', node);
        if (
          (callee.text === 'setTimeout' || callee.text === 'setInterval') &&
          arg0 !== undefined &&
          (isStringLike(arg0) || ts.isTemplateExpression(arg0))
        ) {
          add('xss-eval', node);
        }
      }
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const owner = callee.expression;
        const ownerName = ts.isIdentifier(owner) ? owner.text : '';
        if (method === 'open' && GLOBAL_ROOTS.has(ownerName)) add('sec11-window-open', node);
        if ((method === 'write' || method === 'writeln') && ownerName === 'document') {
          add('xss-html-sink', node);
        }
        if (method === 'fetch' && GLOBAL_ROOTS.has(ownerName)) add('no-egress', node);
        if ((method === 'assign' || method === 'replace') && /location$/i.test(owner.getText(sf))) {
          add('sec11-top-navigation', node);
        }
        if (method === 'addEventListener' && arg0 !== undefined && isStringLike(arg0)) {
          if (arg0.text === 'message' || arg0.text === 'messageerror') {
            add('sec11-message-handler', node);
          }
        }
        if (method === 'setAttribute' && arg0 !== undefined && isStringLike(arg0)) {
          const attr = arg0.text.toLowerCase();
          if (attr.startsWith('on') || URL_ATTRIBUTES.has(arg0.text) || attr === 'style') {
            add('xss-attribute-sink', node);
          }
        }
      }
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === 'Function') add('xss-eval', node);
      if (node.expression.text === 'Image') add('no-egress', node);
    }

    // ── property access to the parent / top frame and location assignment ──
    if (ts.isPropertyAccessExpression(node)) {
      const owner = node.expression;
      const ownerName = ts.isIdentifier(owner) ? owner.text : '';
      if (
        GLOBAL_ROOTS.has(ownerName) &&
        (node.name.text === 'top' || node.name.text === 'parent' || node.name.text === 'opener')
      ) {
        add('sec11-top-navigation', node);
      }
      if (GLOBAL_ROOTS.has(ownerName) && node.name.text === 'frames') {
        add('sec11-top-navigation', node);
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      /(^|\.)(location|href)$/.test(node.left.getText(sf)) &&
      /location|top|parent|window/.test(node.left.getText(sf))
    ) {
      add('sec11-top-navigation', node);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = node.left.getText(sf);
      if (/\.on(message|error|load|click)$/.test(left) && /window|document/.test(left)) {
        add('sec11-message-handler', node);
      }
      if (/\.(innerHTML|outerHTML|srcdoc)$/.test(left)) add('xss-html-sink', node);
    }

    // ── JSX elements ──
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      if (FORBIDDEN_ELEMENTS.has(tag)) add('xss-element', node);
    }

    // ── JSX attributes ──
    if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(sf);
      const element = node.parent.parent;
      const tag =
        ts.isJsxOpeningElement(element) || ts.isJsxSelfClosingElement(element)
          ? element.tagName.getText(sf)
          : '';
      // `action`, `href` ... are only URL sinks on intrinsic (lower-case) elements; `<EmptyState action={..}>` is a prop.
      const intrinsic = /^[a-z]/.test(tag);
      if (name === 'dangerouslySetInnerHTML') add('xss-html-sink', node);
      if (intrinsic && /^on[a-z]/.test(name)) add('xss-attribute-sink', node); // lower-case DOM handlers; React uses onClick
      if (intrinsic && URL_ATTRIBUTES.has(name)) {
        // Only in-page fragments ("#id") are acceptable: every navigation goes through the bridge router.
        const value = jsxAttrString(node);
        if (!value?.startsWith('#')) add('xss-url-attribute', node);
      }
      if (intrinsic && name === 'target') {
        const value = jsxAttrString(node);
        const rel = ts.isJsxAttributes(node.parent)
          ? node.parent.properties.find(
              (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === 'rel',
            )
          : undefined;
        const relText = rel ? (jsxAttrString(rel) ?? '') : '';
        if (value !== '_blank' || !relText.includes('noopener')) add('sec11-top-navigation', node);
      }
    }

    // ── string literals: external URLs and javascript: ──
    if (isStringLike(node) || ts.isTemplateHead(node)) {
      const text = node.text;
      if (/^\s*javascript:/i.test(text)) add('xss-url-attribute', node);
      if (/^https?:\/\//i.test(text) && !/^https?:\/\/www\.w3\.org\//i.test(text)) {
        add('no-egress', node);
      }
      if (/\/browse\/|atlassian\.net/i.test(text)) add('untrusted-jira-url', node);
    }

    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function walk(dir: string, accept: (file: string) => boolean): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full, accept));
    else if (accept(full)) out.push(full);
  }
  return out;
}

const isTestFile = (f: string): boolean => /\.test\.tsx?$/.test(f) || f.includes('/security/');
const productionSources = walk(UI_SRC, (f) => /\.tsx?$/.test(f) && !isTestFile(f));

// ───────────── positive controls ─────────────

describe('scanner positive controls (a rule that cannot fire is worthless)', () => {
  const cases: [rule: string, code: string][] = [
    ['xss-html-sink', 'const a = <div dangerouslySetInnerHTML={{ __html: x }} />;'],
    ['xss-html-sink', 'el.innerHTML = x;'],
    ['xss-html-sink', 'el.insertAdjacentHTML("beforeend", x);'],
    ['xss-html-sink', 'document.write(x);'],
    ['xss-html-sink', 'new DOMParser().parseFromString(x, "text/html");'],
    ['xss-html-sink', 'const f = <iframe srcDoc={x} />;'],
    ['xss-eval', 'eval(x);'],
    ['xss-eval', 'new Function("return 1")();'],
    ['xss-eval', 'setTimeout("alert(1)", 0);'],
    ['xss-url-attribute', 'const a = <a href={url}>x</a>;'],
    ['xss-url-attribute', 'const a = <a href="javascript:alert(1)">x</a>;'],
    ['xss-url-attribute', 'const a = <img src="x" />;'],
    ['xss-element', 'const a = <iframe title="x" />;'],
    ['xss-element', 'const a = <script>1</script>;'],
    ['xss-url-attribute', 'const s = "javascript:alert(1)";'],
    ['xss-attribute-sink', 'el.setAttribute("onclick", x);'],
    ['xss-attribute-sink', 'el.setAttribute("href", x);'],
    ['sec11-window-open', 'window.open(url);'],
    ['sec11-window-open', 'open(url);'],
    ['sec11-postmessage', 'window.parent.postMessage(x, "*");'],
    ['sec11-message-handler', 'window.addEventListener("message", h);'],
    ['sec11-message-handler', 'window.onmessage = h;'],
    ['sec11-top-navigation', 'window.top.location.href = url;'],
    ['sec11-top-navigation', 'window.location.assign(url);'],
    ['sec11-top-navigation', 'location.replace(url);'],
    ['sec11-top-navigation', 'window.location.href = url;'],
    ['sec11-top-navigation', 'const a = <a target="_top" rel="noopener">x</a>;'],
    ['sec11-top-navigation', 'const a = <a target="_blank">x</a>;'],
    ['sec11-bridge-surface', 'import { requestConfluence } from "@forge/bridge";'],
    ['sec11-bridge-surface', 'import * as bridge from "@forge/bridge";'],
    ['no-egress', 'fetch("/x");'],
    ['no-egress', 'new XMLHttpRequest();'],
    ['no-egress', 'new WebSocket("wss://x");'],
    ['no-egress', 'const u = "https://evil.example/x.js";'],
    ['no-egress', 'void import("https://evil.example/x.js");'],
    ['no-worker', 'new Worker("w.js");'],
    ['untrusted-jira-url', 'const u = `/browse/${key}`;'],
  ];
  it.each(cases)('flags %s: %s', (rule, code) => {
    const rules = scanSource('probe.tsx', code).map((v) => v.rule);
    expect(rules).toContain(rule);
  });

  it('accepts the constructs the UI legitimately uses', () => {
    const ok = `
      import { invoke, requestJira, view, router } from '@forge/bridge';
      const a = <a href="#section">x</a>;
      const b = <a href="https://www.w3.org/2000/svg">x</a>;
      window.location.reload();
      const q = new URLSearchParams(window.location.search);
      await router.navigate({ target: 'module', moduleKey: 'm', projectKey: 'P' });
      await router.open(location);
      const link = <a target="_blank" rel="noopener noreferrer">x</a>;
      el.addEventListener('keydown', h);
      el.style.setProperty('--x', '1px');
    `;
    const violations = scanSource('ok.tsx', ok).filter(
      (v) => !(v.rule === 'xss-url-attribute' && isW3OrgUrlSnippet(v.text)),
    );
    // only the w3.org namespace URL attribute (never fetched) is excluded above; nothing else is flagged
    expect(violations.map((v) => `${v.rule}: ${v.text}`)).toEqual([]);
  });
});

// ───────────── the real UI sources ─────────────

describe('SEC-10 / SEC-11: static/ui/src (production sources)', () => {
  it('scans a meaningful number of files', () => {
    expect(productionSources.length).toBeGreaterThan(60);
  });

  it('has no XSS sinks, eval, executable URLs or untrusted Jira URLs', () => {
    const found = productionSources.flatMap((file) =>
      scanSource(file, readFileSync(file, 'utf8'))
        .filter((v) => v.rule.startsWith('xss-') || v.rule === 'untrusted-jira-url')
        .map((v) => `${relative(ROOT, file)}:${String(v.line)} [${v.rule}] ${v.text}`),
    );
    expect(found).toEqual([]);
  });

  it('SEC-11: no window.open, no postMessage / message handlers, no top or parent navigation, only the bridge', () => {
    const found = productionSources.flatMap((file) =>
      scanSource(file, readFileSync(file, 'utf8'))
        .filter((v) => v.rule.startsWith('sec11-'))
        .map((v) => `${relative(ROOT, file)}:${String(v.line)} [${v.rule}] ${v.text}`),
    );
    expect(found).toEqual([]);
  });

  it('no egress: no fetch / XHR / WebSocket / workers / external URLs; all data goes through the bridge', () => {
    const found = productionSources.flatMap((file) =>
      scanSource(file, readFileSync(file, 'utf8'))
        .filter((v) => v.rule === 'no-egress' || v.rule === 'no-worker')
        .map((v) => `${relative(ROOT, file)}:${String(v.line)} [${v.rule}] ${v.text}`),
    );
    expect(found).toEqual([]);
  });

  it('requestJira is called from exactly one module (lib/bridge.ts), which validates keys first', () => {
    const callers = productionSources.filter((f) =>
      /\brequestJira\s*\(/.test(readFileSync(f, 'utf8')),
    );
    expect(callers.map((f) => relative(UI_SRC, f))).toEqual(['lib/bridge.ts']);
    const bridge = readFileSync(join(UI_SRC, 'lib/bridge.ts'), 'utf8');
    // every path interpolation is either a validated key list or percent-encoded
    expect(bridge).toMatch(/\.filter\(\(k\) => ISSUE_KEY_RE\.test\(k\)\)/);
    expect(bridge).toMatch(/encodeURIComponent\(key\)/);
    expect(bridge).toMatch(/encodeURIComponent\(jql\)/);
  });

  it('the project-page module key used by "Open Hindsight" is the one in manifest.yml', () => {
    const model = readFileSync(join(UI_SRC, 'features/guard/guardModel.ts'), 'utf8');
    const used = /PROJECT_PAGE_MODULE_KEY\s*=\s*'([^']+)'/.exec(model)?.[1];
    const manifest = parseYaml(readFileSync(join(ROOT, 'manifest.yml'), 'utf8')) as {
      modules: Record<string, { key: string }[]>;
    };
    expect(used).toBeDefined();
    expect(manifest.modules['jira:projectPage']?.map((m) => m.key)).toContain(used);
  });
});

describe('CSP / hosting constraints of the UI sources', () => {
  it('index.html has no inline script, inline style or event-handler attributes', () => {
    const html = readFileSync(join(ROOT, 'static/ui/index.html'), 'utf8');
    for (const m of html.matchAll(/<script\b[^>]*>/gi)) expect(m[0]).toMatch(/\bsrc=/);
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/i);
  });

  it('stylesheets load nothing from the network (self-hosted fonts and images only)', () => {
    const cssFiles = walk(UI_SRC, (f) => f.endsWith('.css'));
    expect(cssFiles.length).toBeGreaterThan(20);
    for (const file of cssFiles) {
      const css = readFileSync(file, 'utf8');
      expect(css, relative(ROOT, file)).not.toMatch(/@import/i);
      const remote = [...css.matchAll(/url\(([^)]*)\)/g)].filter((m) =>
        /^\s*['"]?(https?:|\/\/)/i.test(m[1] ?? ''),
      );
      expect(
        remote.map((m) => m[0]),
        relative(ROOT, file),
      ).toEqual([]);
      expect(css, relative(ROOT, file)).not.toMatch(
        /expression\(|javascript:|(?<![\w-])behavior:/i,
      );
    }
    // no font files and no raster images shipped with the sources or in public/
    const assets = walk(join(ROOT, 'static/ui/public'), () => true).concat(
      walk(UI_SRC, (f) => /\.(woff2?|ttf|otf|eot|png|jpe?g|gif|webp|avif)$/i.test(f)),
    );
    expect(assets.filter((f) => !/\.svg$/i.test(f))).toEqual([]);
  });

  it('the Vite build keeps assets as files (no data: URI inlining) and uses a relative base', () => {
    const config = readFileSync(join(ROOT, 'static/ui/vite.config.ts'), 'utf8');
    expect(config).toMatch(/base:\s*'\.\/'/);
    expect(config).toMatch(/assetsInlineLimit:\s*0/);
    expect(config).toMatch(/modulePreload:\s*\{\s*polyfill:\s*false\s*\}/);
    expect(config).toMatch(/cssCodeSplit:\s*false/);
  });
});

// ───────────── the active lint configuration really enforces it ─────────────

describe('ESLint enforces the same rules for the UI (react/no-danger equivalent)', () => {
  it('no-restricted-syntax is an error for dangerouslySetInnerHTML, eval and new Function; jsx-a11y is on', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const config = (await eslint.calculateConfigForFile(
      join(UI_SRC, 'features/guard/GuardPanel.tsx'),
    )) as { rules: Record<string, unknown> } | undefined;
    const restricted = config?.rules['no-restricted-syntax'] as unknown[] | undefined;
    expect(restricted?.[0], 'severity').toBe(2);
    const selectors = restricted?.slice(1).map((r) => (r as { selector: string }).selector) ?? [];
    expect(selectors.join('\n')).toContain('dangerouslySetInnerHTML');
    expect(selectors.join('\n')).toContain('callee.name="eval"');
    expect(selectors.join('\n')).toContain('callee.name="Function"');
    for (const rule of [
      'jsx-a11y/anchor-is-valid',
      'jsx-a11y/no-noninteractive-element-interactions',
    ]) {
      const level = config?.rules[rule] as unknown[] | string | number | undefined;
      const severity = Array.isArray(level) ? level[0] : level;
      expect([2, 'error'], rule).toContain(severity);
    }
  });
});
