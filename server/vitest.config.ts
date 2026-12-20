import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // NODE_ENV=test makes the app use DB_TEST_NAME and silences logs.
    env: { NODE_ENV: 'test' },
    globalSetup: ['./test/globalSetup.ts'],
    include: ['test/**/*.test.ts'],
    exclude: ['test/live/**'], // live-provider tests run only via `npm run test:live`
    // Integration tests share one database, so run files one at a time.
    fileParallelism: false,
  },
});
