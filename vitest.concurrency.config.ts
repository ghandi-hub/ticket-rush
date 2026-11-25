import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/concurrency/**/*.test.ts'],
    testTimeout: 90_000,
    hookTimeout: 30_000,
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    fileParallelism: false,
  },
});
