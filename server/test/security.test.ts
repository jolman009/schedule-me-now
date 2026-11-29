import { afterAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/infra';

afterAll(() => prisma.$disconnect());

describe('Supabase lockdown', () => {
  it('every table in the public schema has Row Level Security enabled', async () => {
    // Supabase exposes public tables through its REST API with the public anon key.
    // RLS with no policies blocks that API; Prisma (the table owner) is unaffected.
    const rows = await prisma.$queryRaw<{ tablename: string; rowsecurity: boolean }[]>`
      SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public'`;
    expect(rows.length).toBeGreaterThanOrEqual(10);
    const open = rows.filter((r) => !r.rowsecurity).map((r) => r.tablename);
    expect(open, `Enable RLS on: ${open.join(', ')}`).toEqual([]);
  });
});
