/**
 * Bundle entry: esbuild turns this file into the generated `src/forge-entry.js` (decision D-7, strategy B).
 * Every function key in manifest.yml points at `forge-entry.<exportName>` for one of the exports below.
 */
export { e2eWebtrigger } from './e2eWebtrigger';
export { rovoRouter } from './rovoRouter';
export { scheduledSync } from './scheduledSync';
export { syncConsumer } from './syncConsumer';
export { uiResolver } from './uiResolver';
export { watchdog } from './watchdog';
