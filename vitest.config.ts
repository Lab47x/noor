import { defineConfig } from 'vitest/config';

// Tests run in Node against a local Postgres (TEST_DATABASE_URL). Files share one database, so they run one at a time.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 60000,
  },
});
