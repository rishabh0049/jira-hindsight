// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import security from 'eslint-plugin-security';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

const PII_LOG_ARGS =
  'CallExpression[callee.object.name="logger"] > ObjectExpression > Property[key.name=/^(fields|comment|comments|description|summary|body|accountId|displayName|emailAddress)$/]';

export default tseslint.config(
  {
    ignores: [
      'node_modules/**',
      'coverage/**',
      'dist/**',
      'reports/**',
      '.forge/**',
      '.stryker-tmp/**',
      'static/ui/build/**',
      'static/ui/build-harness/**',
      'static/ui/coverage/**',
      'src/forge-entry.js',
      'playwright-report/**',
      'test-results/**',
      'tests/fixtures/**',
      'PLAN.md',
      'plan/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  security.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: {
          allowDefaultProject: ['*.mjs', '*.cjs'],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true, allowBoolean: true },
      ],
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      // Result<T,E> discipline: never drop a promise or a Result on the floor.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      eqeqeq: ['error', 'always'],
      'no-console': 'error',
      'no-restricted-syntax': [
        'error',
        { selector: PII_LOG_ARGS, message: 'Do not log issue fields/comments/PII.' },
      ],
      // object-injection false-positives on typed Record lookups are noisy; we validate keys at boundaries.
      'security/detect-object-injection': 'off',
    },
  },
  // ---- Determinism: core and app never read the wall clock or randomness directly. ----
  {
    files: ['src/core/**/*.ts', 'src/app/**/*.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'Date', property: 'now', message: 'Inject ClockPort / pass `now` explicitly.' },
        {
          object: 'Math',
          property: 'random',
          message: 'Use the seeded PRNG (core/sample/prng) or inject randomness.',
        },
        { object: 'performance', property: 'now', message: 'Inject ClockPort.' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: PII_LOG_ARGS, message: 'Do not log issue fields/comments/PII.' },
        {
          selector: 'NewExpression[callee.name="Date"][arguments.length=0]',
          message: 'new Date() reads the wall clock. Inject ClockPort.',
        },
      ],
    },
  },
  // ---- Only the Forge logger adapter may touch console. ----
  {
    files: ['src/adapters/forge/logger.ts', 'scripts/**/*.ts', 'tests/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  // ---- Tests and scripts: pragmatic relaxations (production code stays strict). ----
  {
    files: ['tests/**/*.ts', 'scripts/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-confusing-void-expression': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/unbound-method': 'off',
      'security/detect-non-literal-fs-filename': 'off',
      'security/detect-non-literal-regexp': 'off',
    },
  },
  // ---- Custom UI (React): a11y + hooks + no dangerouslySetInnerHTML. ----
  {
    files: ['static/ui/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      ...jsxA11y.flatConfigs.strict.rules,
      'no-restricted-syntax': [
        'error',
        {
          selector: 'JSXAttribute[name.name="dangerouslySetInnerHTML"]',
          message: 'dangerouslySetInnerHTML is banned (XSS / CSP).',
        },
        {
          selector: 'CallExpression[callee.name="eval"]',
          message: 'eval is banned (CSP).',
        },
        {
          selector: 'NewExpression[callee.name="Function"]',
          message: 'new Function is banned (CSP).',
        },
      ],
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } },
      ],
    },
  },
  {
    files: ['static/ui/**/*.{ts,tsx}'],
    plugins: { 'jsx-a11y': jsxA11y },
  },
  {
    files: ['static/ui/tests/**/*.{ts,tsx}', 'static/ui/src/**/*.test.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    files: ['**/*.mjs', '**/*.cjs'],
    ...tseslint.configs.disableTypeChecked,
  },
);
