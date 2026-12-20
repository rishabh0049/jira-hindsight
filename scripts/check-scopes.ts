/**
 * Enforces the read-only, least-privilege, Runs-on-Atlassian-friendly manifest posture (plan/07 §1, D-2):
 *  - `permissions.scopes` is EXACTLY {read:jira-work, storage:app} (extend only via an ADR + explicit `--allow`);
 *  - no `permissions.external` (egress), no `permissions.content` / `styles` / `scripts` (unsafe-inline/eval);
 *  - no key or value containing `unsafe` anywhere; no `licensing` (an app with licensing cannot use sharing links);
 *  - no `remotes` / `remote` / `endpoint` (Forge Remote = off-platform egress).
 * Usage: `npx tsx scripts/check-scopes.ts [manifest.yml] [--allow read:jira-user]`
 */
import { DEFAULT_MANIFEST_PATH, getPath, isRecord, loadManifest } from './lib/manifest';
import type { ManifestDoc } from './lib/manifest';
import { isMainModule } from './lib/main';

export const ALLOWED_SCOPES: readonly string[] = ['read:jira-work', 'storage:app'];
const FORBIDDEN_KEYS = ['licensing', 'remotes', 'remote', 'endpoint'] as const;

export interface ScopeCheckOptions {
  /** Extra scopes permitted (and then required to be a subset of the declared ones is NOT enforced). */
  extraAllowed?: readonly string[];
}

function walk(
  node: unknown,
  path: string,
  visit: (path: string, key: string | undefined, value: unknown) => void,
): void {
  if (Array.isArray(node)) {
    (node as unknown[]).forEach((v, i) => {
      visit(`${path}[${i}]`, undefined, v);
      walk(v, `${path}[${i}]`, visit);
    });
  } else if (isRecord(node)) {
    for (const [k, v] of Object.entries(node)) {
      const p = path === '' ? k : `${path}.${k}`;
      visit(p, k, v);
      walk(v, p, visit);
    }
  }
}

/** Returns human-readable violations (empty ⇒ compliant). Pure. */
export function checkScopes(doc: ManifestDoc, options: ScopeCheckOptions = {}): string[] {
  const violations: string[] = [];
  const allowed = new Set([...ALLOWED_SCOPES, ...(options.extraAllowed ?? [])]);

  const scopes = getPath(doc, 'permissions', 'scopes');
  if (!Array.isArray(scopes)) {
    violations.push('permissions.scopes must be a list');
  } else {
    const declared = scopes.map(String);
    for (const s of declared) {
      if (!allowed.has(s))
        violations.push(`scope "${s}" is not in the allowlist (${[...allowed].join(', ')})`);
    }
    for (const required of ALLOWED_SCOPES) {
      if (!declared.includes(required)) violations.push(`required scope "${required}" is missing`);
    }
    if (new Set(declared).size !== declared.length)
      violations.push('permissions.scopes contains duplicates');
  }

  if (getPath(doc, 'permissions', 'external') !== undefined) {
    violations.push('permissions.external is forbidden (no egress: Runs on Atlassian)');
  }
  // Official RoA rule (developer.atlassian.com, 2026-12-15): dynamic web triggers (the default when `response.type`
  // is omitted) make the app ineligible. The development e2e overlay is checked separately.
  const webtriggers = getPath(doc, 'modules', 'webtrigger');
  if (Array.isArray(webtriggers)) {
    for (const [i, raw] of webtriggers.entries()) {
      const type = isRecord(raw) ? getPath(raw, 'response', 'type') : undefined;
      if (type !== 'static') {
        violations.push(
          `modules.webtrigger[${String(i)}] is dynamic or untyped (Runs on Atlassian requires type: static, or omit the module)`,
        );
      }
    }
  }
  const content = getPath(doc, 'permissions', 'content');
  if (content !== undefined) {
    violations.push(
      'permissions.content is forbidden (no unsafe-inline styles/scripts; keep CSP strict)',
    );
  }

  walk(doc, '', (path, key, value) => {
    if (key !== undefined && /unsafe/i.test(key))
      violations.push(`key "${path}" contains "unsafe"`);
    if (typeof value === 'string' && /unsafe-(inline|eval)/i.test(value)) {
      violations.push(`value at "${path}" enables ${value}`);
    }
    if (key !== undefined && /^(styles|scripts)$/.test(key) && path.startsWith('permissions')) {
      violations.push(`"${path}" is forbidden`);
    }
    if (key !== undefined && (FORBIDDEN_KEYS as readonly string[]).includes(key)) {
      violations.push(
        `"${path}" is forbidden (${key === 'licensing' ? 'blocks share-link installs' : 'off-platform egress'})`,
      );
    }
  });
  return [...new Set(violations)];
}

export function main(argv: readonly string[]): number {
  const extraAllowed: string[] = [];
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--allow') {
      const v = argv[i + 1];
      if (v !== undefined) extraAllowed.push(v);
      i += 1;
    } else if (a !== undefined && !a.startsWith('--')) {
      positional.push(a);
    }
  }
  let doc: ManifestDoc;
  try {
    doc = loadManifest(positional[0] ?? DEFAULT_MANIFEST_PATH).doc;
  } catch (err) {
    console.error(
      `check-scopes: cannot load manifest: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
    return 2;
  }
  const violations = checkScopes(doc, { extraAllowed });
  if (violations.length === 0) {
    console.log(`OK   scopes: ${ALLOWED_SCOPES.join(', ')} (read-only, no egress, no licensing)`);
    return 0;
  }
  console.error('FAIL manifest permission policy violated:');
  for (const v of violations) console.error(`  - ${v}`);
  return 1;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
