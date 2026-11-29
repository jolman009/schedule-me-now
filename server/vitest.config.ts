import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    env: { DATABASE_URL: 'file:./test.db', NODE_ENV: 'test', JWT_SECRET: 'test-secret' },
    fileParallelism: false,
    testTimeout: 20000,
  },
});
