/**
 * Bundles the backend (`src/handlers/index.ts`) into the generated, gitignored `src/forge-entry.js` (decision D-7,
 * strategy B). Manifest handlers are `forge-entry.<exportName>`.
 *   format esm · platform node · target node24 · `@forge/*` external (Forge provides/resolves them) · tsconfig paths
 * Usage: `npx tsx scripts/build-backend.ts`  (exit 1 on any esbuild error)
 */
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import type { BuildOptions, BuildResult } from 'esbuild';
import { REPO_ROOT } from './lib/manifest';
import { isMainModule } from './lib/main';

export const ENTRY_POINT = 'src/handlers/index.ts';
export const OUT_FILE = 'src/forge-entry.js';

export function buildOptions(
  root: string = REPO_ROOT,
  overrides: Partial<BuildOptions> = {},
): BuildOptions {
  return {
    absWorkingDir: root,
    entryPoints: [resolve(root, ENTRY_POINT)],
    outfile: resolve(root, OUT_FILE),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    external: ['@forge/*'],
    tsconfig: resolve(root, 'tsconfig.json'),
    sourcemap: true,
    sourcesContent: false,
    legalComments: 'none',
    logLevel: 'silent',
    metafile: true,
    ...overrides,
  };
}

export function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(2)} MB`
    : `${(bytes / 1024).toFixed(1)} KB`;
}

export interface BackendBuild {
  ok: boolean;
  outFile: string;
  bytes: number;
  errors: string[];
  warnings: string[];
  result?: BuildResult;
}

export async function buildBackend(
  root: string = REPO_ROOT,
  overrides: Partial<BuildOptions> = {},
): Promise<BackendBuild> {
  const options = buildOptions(root, overrides);
  const outFile = String(options.outfile);
  try {
    const result = await build(options);
    const bytes = statSync(outFile).size;
    return {
      ok: result.errors.length === 0,
      outFile,
      bytes,
      errors: result.errors.map(
        (e) => `${e.location?.file ?? ''}:${e.location?.line ?? 0} ${e.text}`,
      ),
      warnings: result.warnings.map((w) => w.text),
      result,
    };
  } catch (err) {
    const failure = err as {
      errors?: { text: string; location?: { file?: string; line?: number } | null }[];
    };
    const errors = failure.errors?.map(
      (e) => `${e.location?.file ?? ''}:${e.location?.line ?? 0} ${e.text}`,
    ) ?? [err instanceof Error ? err.message : 'unknown build error'];
    return { ok: false, outFile, bytes: 0, errors, warnings: [] };
  }
}

export async function main(): Promise<number> {
  const r = await buildBackend();
  for (const w of r.warnings) console.warn(`warning: ${w}`);
  if (!r.ok) {
    console.error('FAIL backend build failed:');
    for (const e of r.errors) console.error(`  ${e}`);
    return 1;
  }
  console.log(`OK   ${ENTRY_POINT} -> ${OUT_FILE} (${formatSize(r.bytes)})`);
  return 0;
}

if (isMainModule(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    },
  );
}
