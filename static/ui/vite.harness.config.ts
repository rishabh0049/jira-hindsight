import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const r = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

/**
 * Test harness build/serve: identical app, but `@forge/bridge` is aliased to a mock backed by sample DTOs
 * (tests/mocks/bridge.ts) so Playwright can drive the real UI outside Jira. Output: build-harness/.
 */
export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@forge/bridge': r('./tests/mocks/bridge.ts'),
      '@ui': r('./src'),
      '@shared': r('../../src/shared'),
    },
  },
  server: { host: '127.0.0.1', port: 4173, strictPort: true },
  preview: { host: '127.0.0.1' },
  build: {
    outDir: 'build-harness',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
});
