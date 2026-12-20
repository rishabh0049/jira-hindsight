import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** True when the module at `importMetaUrl` is the process entry point (`tsx scripts/x.ts`), false when imported. */
export function isMainModule(importMetaUrl: string): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(importMetaUrl));
  } catch {
    return false;
  }
}
