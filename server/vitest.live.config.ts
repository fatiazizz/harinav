import { defineConfig } from 'vitest/config';

// Live-provider tests: real Google (and later OpenAI) calls with the real keys
// in server/.env. Run only on purpose: `npm run test:live -w server`.
// They make a handful of paid calls and do not touch the database.
export default defineConfig({
  test: {
    env: { NODE_ENV: 'test', HARINAV_LIVE_TESTS: '1' },
    include: ['test/live/**/*.live.test.ts'],
    testTimeout: 20_000,
    fileParallelism: false,
  },
});
