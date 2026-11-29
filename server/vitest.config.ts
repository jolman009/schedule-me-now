import { defineConfig } from 'vitest/config';

// Tests use their own database so they never touch dev or production data.
// Locally: the docker-compose Postgres. In CI: the Postgres service container.
const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/shifts_test';

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    env: { DATABASE_URL: TEST_DB, DIRECT_URL: TEST_DB, NODE_ENV: 'test', JWT_SECRET: 'test-secret' },
    fileParallelism: false,
    testTimeout: 20000,
  },
});
