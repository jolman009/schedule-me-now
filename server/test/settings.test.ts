import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { assertSettings, checkSettings } from '../src/settings';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';

afterAll(() => prisma.$disconnect());

/** A legacy Supabase key: a JWT whose payload carries the given role. */
const legacyKey = (role: string) =>
  ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ role })).toString('base64url'), 'sig'].join('.');

const good = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://u:p@pooler.supabase.com:6543/postgres?pgbouncer=true',
  DIRECT_URL: 'postgresql://u:p@pooler.supabase.com:5432/postgres',
  SUPABASE_URL: 'https://abcd.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abc',
  SUPABASE_SECRET_KEY: 'sb_secret_abc',
  APP_URL: 'https://schedule-me-now.vercel.app',
  CORS_ORIGIN: 'https://stratos-workforce.vercel.app, https://schedule-me-now.vercel.app',
  SITE_TZ: 'America/Chicago',
  PORT: '80',
};

describe('start-up settings check', () => {
  it('accepts a complete production setup', () => {
    expect(checkSettings(good)).toEqual({ errors: [], warnings: [] });
  });

  it('names each missing required setting', () => {
    const { errors } = checkSettings({ NODE_ENV: 'production' });
    for (const name of ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY', 'APP_URL', 'CORS_ORIGIN']) {
      expect(errors.some((e) => e.startsWith(name))).toBe(true);
    }
  });

  it('lets local development leave APP_URL and CORS_ORIGIN at their defaults', () => {
    const { APP_URL: _a, CORS_ORIGIN: _c, ...rest } = good;
    expect(checkSettings({ ...rest, NODE_ENV: 'development' }).errors).toEqual([]);
  });

  it('only warns about a missing DIRECT_URL, and only outside production', () => {
    const { DIRECT_URL: _d, ...rest } = good;
    const local = checkSettings({ ...rest, NODE_ENV: 'development' });
    expect(local.errors).toEqual([]);
    expect(local.warnings[0]).toMatch(/^DIRECT_URL/);
    // In production migrations run from GitHub Actions, so the live server doesn't need it.
    expect(checkSettings(rest)).toEqual({ errors: [], warnings: [] });
  });

  it('warns when SYSTEM_ADMIN_EMAIL isn’t one email address', () => {
    expect(checkSettings({ ...good, SYSTEM_ADMIN_EMAIL: 'me@example.com' }).warnings).toEqual([]);
    for (const v of ['me', 'a@example.com, b@example.com']) {
      expect(checkSettings({ ...good, SYSTEM_ADMIN_EMAIL: v }).warnings[0]).toMatch(/^SYSTEM_ADMIN_EMAIL/);
    }
  });

  it('warns when GOOGLE_SIGN_IN isn’t true or false', () => {
    for (const v of ['true', 'false']) expect(checkSettings({ ...good, GOOGLE_SIGN_IN: v })).toEqual({ errors: [], warnings: [] });
    for (const v of ['1', 'yes', 'TRUE']) {
      expect(checkSettings({ ...good, GOOGLE_SIGN_IN: v }).warnings[0]).toMatch(/^GOOGLE_SIGN_IN/);
    }
  });

  it('refuses a secret key in the publishable slot, and the reverse', () => {
    expect(checkSettings({ ...good, SUPABASE_PUBLISHABLE_KEY: 'sb_secret_x' }).errors[0]).toMatch(/SECRET key/);
    expect(checkSettings({ ...good, SUPABASE_PUBLISHABLE_KEY: legacyKey('service_role') }).errors[0]).toMatch(/SECRET key/);
    expect(checkSettings({ ...good, SUPABASE_SECRET_KEY: 'sb_publishable_x' }).errors[0]).toMatch(/publishable key/);
    expect(checkSettings({ ...good, SUPABASE_SECRET_KEY: legacyKey('anon') }).errors[0]).toMatch(/publishable key/);
    // Legacy keys in the right slots are fine.
    expect(
      checkSettings({ ...good, SUPABASE_PUBLISHABLE_KEY: legacyKey('anon'), SUPABASE_SECRET_KEY: legacyKey('service_role') }).errors,
    ).toEqual([]);
  });

  it('catches malformed values', () => {
    const bad = (patch: Record<string, string>) => checkSettings({ ...good, ...patch }).errors;
    expect(bad({ DATABASE_URL: 'mysql://x' })[0]).toMatch(/^DATABASE_URL/);
    expect(bad({ SUPABASE_URL: 'https://abcd.supabase.co/rest/v1' })[0]).toMatch(/nothing after the domain/);
    expect(bad({ SUPABASE_URL: 'http://abcd.supabase.co' })[0]).toMatch(/https/);
    expect(bad({ APP_URL: 'http://schedule-me-now.vercel.app' })[0]).toMatch(/https/);
    expect(bad({ APP_URL: 'https://localhost:5173' })[0]).toMatch(/localhost/);
    expect(bad({ CORS_ORIGIN: '*' })[0]).toMatch(/not be \*/);
    expect(bad({ CORS_ORIGIN: 'https://stratos-workforce.vercel.app/' })[0]).toMatch(/plain site address/);
    expect(bad({ PORT: 'eighty' })[0]).toMatch(/^PORT/);
    expect(bad({ SITE_TZ: 'Central' })[0]).toMatch(/^SITE_TZ/);
    expect(bad({ NOTIFY_QUIET: 'yes' })[0]).toMatch(/^NOTIFY_QUIET/);
    expect(bad({ SUPABASE_JWT_SECRET: 'short' })[0]).toMatch(/^SUPABASE_JWT_SECRET/);
  });

  it('never prints a secret value', () => {
    const r = checkSettings({ ...good, SUPABASE_PUBLISHABLE_KEY: 'sb_secret_TOPSECRET', DATABASE_URL: 'mysql://u:TOPSECRET@h/db' });
    expect(JSON.stringify(r)).not.toContain('TOPSECRET');
  });

  it('stops the server when something is wrong', () => {
    const codes: number[] = [];
    const exit = ((code: number) => {
      codes.push(code);
    }) as (code: number) => never;
    const { error, warn } = console;
    console.error = () => {};
    console.warn = () => {};
    try {
      assertSettings({ NODE_ENV: 'production' }, exit);
      assertSettings(good, exit);
    } finally {
      Object.assign(console, { error, warn });
    }
    expect(codes).toEqual([1]);
  });
});

describe('health check', () => {
  const app = createApp();

  it('is quick by default and checks the database with ?db=1', async () => {
    const quick = await request(app).get('/api/health');
    expect(quick.status).toBe(200);
    expect(quick.body.db).toBeUndefined();

    const deep = await request(app).get('/api/health?db=1');
    expect(deep.status).toBe(200);
    expect(deep.body).toMatchObject({ ok: true, db: 'ok' });
  });
});
