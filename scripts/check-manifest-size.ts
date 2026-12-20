/**
 * Fails the build when manifest.yml approaches Forge's 200 KB limit.
 *   < 150 KB  ok   (working budget)
 *   ≥ 150 KB  warning (exit 0; exit 1 with --strict)
 *   ≥ 200 KB  hard failure (exit 1)
 * Usage: `npx tsx scripts/check-manifest-size.ts [path/to/manifest.yml] [--strict]`
 */
import { statSync } from 'node:fs';
import { DEFAULT_MANIFEST_PATH } from './lib/manifest';
import { isMainModule } from './lib/main';

export const MANIFEST_WARN_BYTES = 150 * 1024;
export const MANIFEST_FAIL_BYTES = 200 * 1024;

export type SizeStatus = 'ok' | 'warn' | 'fail';

export interface SizeVerdict {
  status: SizeStatus;
  bytes: number;
  message: string;
}

export function checkManifestSize(bytes: number): SizeVerdict {
  const kb = (bytes / 1024).toFixed(1);
  if (bytes >= MANIFEST_FAIL_BYTES) {
    return {
      status: 'fail',
      bytes,
      message: `manifest.yml is ${kb} KB: at or above the 200 KB hard limit`,
    };
  }
  if (bytes >= MANIFEST_WARN_BYTES) {
    return {
      status: 'warn',
      bytes,
      message: `manifest.yml is ${kb} KB: above the 150 KB working budget`,
    };
  }
  return { status: 'ok', bytes, message: `manifest.yml is ${kb} KB (budget 150 KB, limit 200 KB)` };
}

export function main(argv: readonly string[]): number {
  const strict = argv.includes('--strict');
  const path = argv.find((a) => !a.startsWith('--')) ?? DEFAULT_MANIFEST_PATH;
  let bytes: number;
  try {
    bytes = statSync(path).size;
  } catch {
    console.error(`check-manifest-size: cannot read ${path}`);
    return 2;
  }
  const verdict = checkManifestSize(bytes);
  if (verdict.status === 'fail') console.error(`FAIL ${verdict.message}`);
  else if (verdict.status === 'warn') console.warn(`WARN ${verdict.message}`);
  else console.log(`OK   ${verdict.message}`);
  if (verdict.status === 'fail' || (strict && verdict.status === 'warn')) return 1;
  return 0;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
