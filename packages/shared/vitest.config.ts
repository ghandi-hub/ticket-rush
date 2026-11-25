import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The compiled dist/ output contains .test.js artifacts that Vitest cannot
    // load as CommonJS; only run the TypeScript sources.
    include: ['src/**/*.test.ts'],
    exclude: ['dist/**', 'node_modules/**'],
  },
});
