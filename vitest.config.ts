import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // Each database suite starts an isolated MongoDB. Bound local concurrency.
    maxWorkers: 2
  }
});
