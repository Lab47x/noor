import { defineConfig } from 'vitest/config';

// Tests run in Node against an in-memory PGlite started by test/global-setup.ts (or TEST_DATABASE_URL).
// Files share one database, so they run one at a time.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 60000,
  },
});
