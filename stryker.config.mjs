// @ts-check
/**
 * Mutation testing for the pure domain core (NFR-09: score ≥ 80%). Nightly + before release.
 * `npm run test:mutation`. Reports: reports/mutation/index.html (+ mutation.json for bench:report).
 * @type {import('@stryker-mutator/api/core').PartialStrykerOptions}
 */
export default {
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.stryker.config.ts' },
  checkers: ['typescript'],
  tsconfigFile: 'tsconfig.json',
  mutate: [
    'src/core/**/*.ts',
    '!src/core/**/types.ts',
    '!src/core/index.ts',
    '!src/core/**/index.ts',
    '!src/core/raw.ts',
    '!src/core/result.ts',
    '!src/core/constants.ts',
  ],
  coverageAnalysis: 'perTest',
  ignoreStatic: true,
  thresholds: { high: 90, low: 80, break: 80 },
  reporters: ['clear-text', 'progress', 'html', 'json'],
  htmlReporter: { fileName: 'reports/mutation/index.html' },
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  tempDirName: '.stryker-tmp',
  cleanTempDir: true,
  timeoutMS: 20000,
  concurrency: 4,
};
