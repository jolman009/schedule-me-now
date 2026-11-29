import { execSync } from 'node:child_process';

/** Fresh SQLite test DB: create schema and seed. Never touches dev.db. */
export default function setup() {
  const env = { ...process.env, DATABASE_URL: 'file:./test.db', NODE_ENV: 'test' };
  execSync('npx prisma db push --skip-generate', { env, stdio: 'ignore' });
  execSync('npx tsx prisma/seed.ts', { env, stdio: 'ignore' });
}
