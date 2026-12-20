/**
 * Hexagonal layering (plan/03 §3), enforced in CI via `npm run lint:layers`.
 *
 *   handlers ──► app (use-cases, ports) ──► core (pure domain)
 *   adapters ──► app/ports + core            ▲
 *   shared   ──► core (type-only)            └── imports nothing outward, no Forge SDK, no Node I/O
 *   static/ui ──► src/shared ONLY
 */
const NODE_BUILTINS =
  '^(node:)?(assert|async_hooks|buffer|child_process|cluster|console|constants|crypto|dgram|dns|domain|events|fs|http|http2|https|module|net|os|path|perf_hooks|process|punycode|querystring|readline|repl|stream|string_decoder|sys|timers|tls|tty|url|util|v8|vm|worker_threads|zlib)($|/)';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies make layering and testing impossible.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'core-is-pure',
      severity: 'error',
      comment:
        'core must not import app/adapters/handlers/ui (it MAY import the dependency-free shared leaf).',
      from: { path: '^src/core' },
      to: { path: '^(src/(app|adapters|handlers)|static/ui)' },
    },
    {
      name: 'core-no-io',
      severity: 'error',
      comment: 'core has no Forge SDK and no Node I/O (inject codecs/clock/hash through ports).',
      from: { path: '^src/core' },
      to: { path: ['^@forge/', NODE_BUILTINS], dependencyTypes: ['npm', 'core'] },
    },
    {
      name: 'app-no-outward',
      severity: 'error',
      comment: 'app depends on core and its own ports only.',
      from: { path: '^src/app' },
      to: { path: '^(src/(adapters|handlers)|static/ui)' },
    },
    {
      name: 'app-no-forge-or-io',
      severity: 'error',
      comment: 'app talks to the world through ports only.',
      from: { path: '^src/app' },
      to: { path: ['^@forge/', NODE_BUILTINS], dependencyTypes: ['npm', 'core'] },
    },
    {
      name: 'adapters-not-handlers',
      severity: 'error',
      from: { path: '^src/adapters' },
      to: { path: '^(src/handlers|static/ui)' },
    },
    {
      name: 'only-forge-adapters-import-forge',
      severity: 'error',
      comment: '@forge/* may only be imported by src/adapters/forge and src/handlers.',
      from: { path: '^src', pathNot: '^src/(adapters/forge|handlers)/' },
      to: { path: '^@forge/', dependencyTypes: ['npm', 'npm-dev'] },
    },
    {
      name: 'shared-is-a-leaf',
      severity: 'error',
      comment:
        'shared is consumed by the UI bundle and by every backend layer: it imports nothing from src/ (zod only).',
      from: { path: '^src/shared' },
      to: {
        path: ['^src/(core|app|adapters|handlers)', '^@forge/', NODE_BUILTINS],
        dependencyTypes: ['local', 'npm', 'core'],
      },
    },
    {
      name: 'ui-only-imports-shared',
      severity: 'error',
      comment:
        'The Custom UI may import src/shared (the typed contract) and nothing else under src/.',
      from: { path: '^static/ui/src' },
      to: { path: '^src/', pathNot: '^src/shared/' },
    },
    {
      name: 'ui-no-backend-packages',
      severity: 'error',
      from: { path: '^static/ui/src' },
      to: { path: ['^@forge/(api|kvs|events|resolver)'] },
    },
    {
      name: 'no-test-code-in-prod',
      severity: 'error',
      from: { path: '^(src|static/ui/src)', pathNot: '\\.test\\.(ts|tsx)$' },
      to: { path: '^tests/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    exclude: { path: '(^|/)(node_modules|coverage|dist|build)/|\\.d\\.ts$|src/forge-entry\\.js$' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types'],
    },
  },
};
