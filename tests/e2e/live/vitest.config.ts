import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const r = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

/** Live tier (plan/08 §6.1): `npm run test:e2e:live`. Every live suite is skipped unless the env vars are exported. */
export default defineConfig({
  root: r('../../../'),
  resolve: {
    alias: [
      { find: /^@\//, replacement: r('../../../src/') },
      { find: /^@tests\//, replacement: r('../../../tests/') },
    ],
  },
  test: {
    environment: 'node',
    include: ['tests/e2e/live/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 360_000,
    hookTimeout: 360_000,
    globals: false,
  },
});
