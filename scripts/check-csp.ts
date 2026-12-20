/**
 * Static CSP guard for the Custom UI build (`static/ui/build`). Atlassian blocks unsafe CSP, and inline styles/scripts
 * or eval would make the app ineligible for Runs on Atlassian, so CI fails on:
 *   - inline `<script>` (no `src`)                  - `<style>` tags and `style="…"` attributes
 *   - inline event handlers (`onclick=` …)           - `eval(` and `new Function(`
 *   - external `http(s)://` URLs (XML namespaces on www.w3.org and React's error-decoder string are allowed)
 * Usage: `npx tsx scripts/check-csp.ts [build-dir]` (default `static/ui/build`). Exit 1 on violations, 2 when the build
 * directory is missing.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { REPO_ROOT } from './lib/manifest';
import { isMainModule } from './lib/main';

export const DEFAULT_BUILD_DIR = resolve(REPO_ROOT, 'static/ui/build');
const SCANNED_EXTENSIONS = new Set(['.html', '.htm', '.js', '.mjs', '.cjs', '.css', '.svg']);

/**
 * URLs that appear only as inert string literals. Everything else is a violation.
 *  - www.w3.org: XML/SVG/XHTML namespaces (e.g. `http://www.w3.org/2000/svg`) are identifiers, never fetched.
 *  - react.dev/errors: the production error-decoder message React/ReactDOM embeds in a string.
 *  - json-schema.org: `$schema` identifier strings inside zod's JSON-schema generator (never fetched).
 *  - iframe-resizer.com, go.atlassian.com, developer.atlassian.com: documentation links inside vendored
 *    library warning messages (@forge/bridge, iframe-resizer); they are printed, never requested.
 *  - `http://[` / `https://${`: a URL-regex fragment (zod) and a template literal (@forge/bridge router) — not URLs.
 */
export const ALLOWED_URL_PATTERNS: readonly RegExp[] = [
  /^https?:\/\/www\.w3\.org\//i,
  /^https?:\/\/react\.dev\/errors\b/i,
  /^https?:\/\/reactjs\.org\/docs\/error-decoder\.html/i,
  /^https?:\/\/json-schema\.org\//i,
  /^https?:\/\/iframe-resizer\.com\//i,
  /^https?:\/\/go\.atlassian\.com\//i,
  /^https?:\/\/developer\.atlassian\.com\//i,
  /^https?:\/\/\[/i,
  /^https?:\/\/\$\{/i,
];

export type CspRule =
  | 'inline-script'
  | 'style-tag'
  | 'style-attribute'
  | 'inline-event-handler'
  | 'eval'
  | 'new-function'
  | 'external-url';

export interface CspViolation {
  file: string;
  rule: CspRule;
  /** 1-based line (minified bundles are one line, so `column` is the useful locator). */
  line: number;
  column: number;
  snippet: string;
}

function locate(content: string, index: number): { line: number; column: number } {
  let line = 1;
  let lastBreak = -1;
  for (let i = 0; i < index; i += 1) {
    if (content.charCodeAt(i) === 10) {
      line += 1;
      lastBreak = i;
    }
  }
  return { line, column: index - lastBreak };
}

function snippetAt(content: string, index: number, length: number): string {
  const from = Math.max(0, index - 20);
  return content
    .slice(from, index + Math.min(length, 60) + 20)
    .replace(/\s+/g, ' ')
    .trim();
}

interface Pattern {
  rule: CspRule;
  re: RegExp;
  /** File kinds the pattern applies to. */
  kinds: readonly ('markup' | 'script' | 'style')[];
  /** Return false to ignore a match. */
  accept?: (match: RegExpExecArray) => boolean;
}

const PATTERNS: readonly Pattern[] = [
  {
    rule: 'inline-script',
    // <script ...> with no src attribute inside the same tag.
    re: /<script\b(?![^>]*\bsrc\s*=)[^>]*>/gi,
    kinds: ['markup'],
  },
  { rule: 'style-tag', re: /<style\b/gi, kinds: ['markup'] },
  { rule: 'style-attribute', re: /<[a-z][^<>]*\sstyle\s*=/gi, kinds: ['markup'] },
  { rule: 'inline-event-handler', re: /<[a-z][^<>]*\son[a-z]{3,}\s*=/gi, kinds: ['markup'] },
  { rule: 'eval', re: /(?<![\w$.])eval\s*\(/g, kinds: ['script', 'markup'] },
  { rule: 'new-function', re: /\bnew\s+Function\s*\(/g, kinds: ['script', 'markup'] },
  {
    rule: 'external-url',
    re: /https?:\/\/[^\s"'`)<>\\]+/gi,
    kinds: ['markup', 'script', 'style'],
    accept: (m) => !ALLOWED_URL_PATTERNS.some((p) => p.test(m[0])),
  },
];

function kindOf(file: string): 'markup' | 'script' | 'style' {
  switch (extname(file).toLowerCase()) {
    case '.html':
    case '.htm':
    case '.svg':
      return 'markup';
    case '.css':
      return 'style';
    default:
      return 'script';
  }
}

/** Scans one file's content. Pure. */
export function scanContent(file: string, content: string): CspViolation[] {
  const kind = kindOf(file);
  const out: CspViolation[] = [];
  for (const p of PATTERNS) {
    if (!p.kinds.includes(kind)) continue;
    const re = new RegExp(p.re.source, p.re.flags);
    for (let m = re.exec(content); m !== null; m = re.exec(content)) {
      if (m[0] === '') {
        re.lastIndex += 1;
        continue;
      }
      if (p.accept && !p.accept(m)) continue;
      out.push({
        file,
        rule: p.rule,
        ...locate(content, m.index),
        snippet: snippetAt(content, m.index, m[0].length),
      });
    }
  }
  return out;
}

function listFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) files.push(...listFiles(full));
    else if (SCANNED_EXTENSIONS.has(extname(name).toLowerCase())) files.push(full);
  }
  return files;
}

export interface DirectoryScan {
  filesScanned: number;
  violations: CspViolation[];
}

/** Scans every html/js/css/svg file under `dir`. Throws if `dir` does not exist. */
export function scanDirectory(dir: string): DirectoryScan {
  const files = listFiles(dir);
  const violations: CspViolation[] = [];
  for (const file of files) {
    violations.push(...scanContent(relative(dir, file), readFileSync(file, 'utf8')));
  }
  return { filesScanned: files.length, violations };
}

export function main(argv: readonly string[]): number {
  const dir = resolve(argv.find((a) => !a.startsWith('--')) ?? DEFAULT_BUILD_DIR);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    console.error(`check-csp: build directory not found: ${dir}`);
    console.error(
      'Build the Custom UI first:  npm run build:ui   (or: npm --prefix static/ui run build)',
    );
    return 2;
  }
  const { filesScanned, violations } = scanDirectory(dir);
  if (filesScanned === 0) {
    console.error(`check-csp: no html/js/css/svg files under ${dir}; was the UI built?`);
    return 2;
  }
  if (violations.length === 0) {
    console.log(
      `OK   CSP scan clean (${filesScanned} files in ${relative(REPO_ROOT, dir) || dir})`,
    );
    return 0;
  }
  console.error(`FAIL ${violations.length} CSP violation(s) in ${filesScanned} files:`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}:${v.column}  [${v.rule}]  ${v.snippet}`);
  }
  return 1;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
