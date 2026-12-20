import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const r = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\//, replacement: r('./src/') },
      { find: /^@tests\//, replacement: r('./tests/') },
    ],
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Timing-sensitive perf budgets run alone (VITEST_PERF=1, `npm run test:perf`) so CPU contention cannot flake them.
    exclude: [
      'tests/e2e/**',
      'node_modules/**',
      ...(process.env.VITEST_PERF === '1' ? [] : ['tests/perf/**']),
    ],
    globals: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    clearMocks: true,
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/core/**/*.ts', 'src/app/**/*.ts', 'src/shared/**/*.ts'],
      exclude: ['src/**/*.d.ts', 'src/core/**/types.ts', 'src/core/index.ts', 'src/app/ports/**'],
      reporter: ['text-summary', 'lcov', 'json-summary'],
      reportsDirectory: 'coverage',
      // NFR-09: core >= 95% lines / 90% branches; app >= 90% lines.
      thresholds: {
        'src/core/**': { lines: 95, branches: 90 },
        'src/app/**': { lines: 90 },
      },
    },
  },
});
