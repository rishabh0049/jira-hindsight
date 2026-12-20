/**
 * Runs Forge's own manifest validator (`@forge/manifest`, the engine behind `forge lint`) offline, so a manifest
 * that Forge would reject fails CI instead of failing the first `forge deploy`. `@forge/manifest` 13.11 only checks
 * the manifest itself (schema, module rules, `prompts/…` and `skills/…` files), NOT that handler files or resource
 * directories exist (the CLI does that at deploy), so {@link checkBuildArtifacts} adds that check here: the CLI entry
 * point therefore has to run AFTER `npm run build`. `runForgeValidator` alone does not need the build.
 *
 * KNOWN SCHEMA LAG: the published `@forge/manifest` JSON schema (13.11.x) has no `app.rovo` property and sets
 * `additionalProperties: false`, but the Forge CLI accepts `app.rovo` and requires it from 2027-01-05 for apps that
 * define `rovo:skill` / `rovo:mcp` (community thread "@forge/manifest schema has no app.rovo, but the CLI now asks
 * for it"). That single error is tolerated, and `app.rovo` is validated here against the documented limits instead.
 * Remove `KNOWN_SCHEMA_LAG` once a published schema includes `rovo`.
 * Usage: `npx tsx scripts/check-forge-manifest.ts`
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { validate } from '@forge/manifest';
import { REPO_ROOT, getPath, isRecord, loadManifest, moduleList } from './lib/manifest';
import type { ManifestDoc } from './lib/manifest';
import { isMainModule } from './lib/main';

export const KNOWN_SCHEMA_LAG = "app should NOT have additional property 'rovo'";

export interface ForgeIssue {
  message: string;
  level?: string;
  line?: number;
}

/** Drops the one tolerated schema-lag error, and only when `app.rovo` is present (otherwise it cannot occur). */
export function filterKnownSchemaLag(
  issues: readonly ForgeIssue[],
  doc: ManifestDoc,
): { remaining: ForgeIssue[]; ignored: ForgeIssue[] } {
  const hasRovo = isRecord(getPath(doc, 'app', 'rovo'));
  const remaining: ForgeIssue[] = [];
  const ignored: ForgeIssue[] = [];
  for (const issue of issues) {
    (hasRovo && issue.message === KNOWN_SCHEMA_LAG ? ignored : remaining).push(issue);
  }
  return { remaining, ignored };
}

/** `app.rovo` limits from the Forge docs (tag ≤ 8, description ≤ 100, keywords combined ≤ 50) + when it is mandatory. */
export function checkAppRovo(doc: ManifestDoc): string[] {
  const violations: string[] = [];
  const modules = getPath(doc, 'modules');
  const needsRovo = isRecord(modules) && ('rovo:skill' in modules || 'rovo:mcp' in modules);
  const rovo = getPath(doc, 'app', 'rovo');
  if (rovo === undefined) {
    if (needsRovo) violations.push('app.rovo is required when rovo:skill or rovo:mcp is defined');
    return violations;
  }
  if (!isRecord(rovo)) return ['app.rovo must be a mapping'];
  const { tag, description, keywords } = rovo;
  if (typeof tag !== 'string' || tag.length < 1 || tag.length > 8)
    violations.push('app.rovo.tag must be a string of 1-8 characters');
  else if (!/^[a-z0-9]+$/.test(tag))
    violations.push('app.rovo.tag must be lowercase letters/digits (it prefixes skill names)');
  if (typeof description !== 'string' || description.length < 1 || description.length > 100)
    violations.push('app.rovo.description must be a string of 1-100 characters');
  if (
    !Array.isArray(keywords) ||
    keywords.length === 0 ||
    !keywords.every((k) => typeof k === 'string')
  )
    violations.push('app.rovo.keywords must be a non-empty list of strings');
  else if (keywords.join('').length > 50)
    violations.push('app.rovo.keywords combined length must be at most 50 characters');
  return violations;
}

const HANDLER_EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx'] as const;

/**
 * Every function `handler` (`<file>.<export>`) must resolve to `src/<file>.<ext>` and every resource `path` to an
 * existing directory, exactly what `forge deploy` needs. `exists` is injectable so tests need no files on disk.
 */
export function checkBuildArtifacts(
  doc: ManifestDoc,
  exists: (relativePath: string) => boolean = (p) => existsSync(resolve(REPO_ROOT, p)),
): string[] {
  const violations: string[] = [];
  for (const fn of moduleList(doc, 'function')) {
    const handler = typeof fn.handler === 'string' ? fn.handler : '';
    const file = handler.slice(0, Math.max(0, handler.lastIndexOf('.')));
    if (file === '' || !HANDLER_EXTENSIONS.some((ext) => exists(`src/${file}${ext}`))) {
      violations.push(
        `function "${String(fn.key)}": handler "${handler}" does not resolve to src/${file === '' ? '<file>' : file}.{js,ts,…} (run \`npm run build\`?)`,
      );
    }
  }
  const resources = doc.resources;
  for (const r of Array.isArray(resources) ? (resources as unknown[]) : []) {
    if (!isRecord(r)) continue;
    const path = typeof r.path === 'string' ? r.path : '';
    if (path === '' || !exists(path)) {
      violations.push(
        `resource "${String(r.key)}": path "${path}" does not exist (run \`npm run build\`?)`,
      );
    }
  }
  return violations;
}

/**
 * Runs Forge's validator. The published `@forge/manifest` `validate()` always reads `./manifest.yml` from cwd
 * (passing YAML text is not enough), so this function cds to the repo root for the call and restores cwd after.
 */
export async function runForgeValidator(): Promise<{
  violations: string[];
  ignored: ForgeIssue[];
}> {
  const previous = process.cwd();
  process.chdir(REPO_ROOT);
  try {
    const doc = loadManifest().doc;
    const result = await validate(false, undefined);
    const issues: ForgeIssue[] = (result.errors ?? []).map((e) => ({
      message: e.message,
      level: e.level,
      ...(e.line === undefined ? {} : { line: e.line }),
    }));
    const { remaining, ignored } = filterKnownSchemaLag(issues, doc);
    const violations = [
      ...remaining.map((i) => `forge validator (${i.level ?? 'error'}): ${i.message}`),
      ...checkAppRovo(doc),
    ];
    // A failed run with no readable error would otherwise look green.
    if (!result.success && remaining.length === 0 && ignored.length === 0)
      violations.push('forge validator reported failure without any error detail');
    return { violations, ignored };
  } finally {
    process.chdir(previous);
  }
}

if (isMainModule(import.meta.url)) {
  runForgeValidator().then(
    async ({ violations, ignored }) => {
      for (const i of ignored)
        console.warn(`[check-forge-manifest] tolerated (schema lag): ${i.message}`);
      const all = [...violations, ...checkBuildArtifacts(loadManifest().doc)];
      if (all.length > 0) {
        for (const v of all) console.error(`[check-forge-manifest] ${v}`);
        process.exit(1);
      }
      console.log('[check-forge-manifest] manifest.yml passes the Forge validator');
    },
    (error: unknown) => {
      console.error('[check-forge-manifest] validator crashed', {
        error: error instanceof Error ? error.message : String(error),
      });
      process.exit(1);
    },
  );
}
