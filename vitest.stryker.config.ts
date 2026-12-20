import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const r = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

/** Core-only Vitest config for Stryker. Full-suite dry runs fail: Forge's validator calls `process.chdir()`. */
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\//, replacement: r('./src/') },
      { find: /^@tests\//, replacement: r('./tests/') },
    ],
  },
  test: {
    environment: 'node',
    include: ['tests/unit/core/**/*.test.ts'],
    globals: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    clearMocks: true,
    restoreMocks: true,
  },
});
