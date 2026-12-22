/**
 * The System page's data: every account in every business, for the one person named in
 * SYSTEM_ADMIN_EMAIL. The only route that crosses businesses, so access is tested hardest.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { demoToken, fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (token: string) => request(app).get('/api/system/accounts').set(as(token));

type Account = { name: string; email: string; role: string; isOwner: boolean; invited: boolean; lastSignInAt: string | null };
type Body = { businesses: { name: string; accounts: Account[] }[]; noBusiness: { email: string }[] };

const SYSTEM = 'supervisor@example.com';
let system = '';
let rival = '';

beforeAll(async () => {
  system = await demoToken('supervisor');
  fakeAdmin.addUser('sys-rival-auth', 'owner@sys-rival.example', true);
  rival = await tokenFor('sys-rival-auth', 'owner@sys-rival.example');
  const r = await request(app).post('/api/auth/onboarding').set(as(rival)).send({ businessName: 'Sys Rival', yourName: 'Ria', timezone: 'America/Denver' });
  expect(r.status).toBe(201);
});

beforeEach(() => {
  process.env.SYSTEM_ADMIN_EMAIL = SYSTEM;
  fakeAdmin.addUser('demo-auth-supervisor', SYSTEM, true);
});
afterEach(() => {
  delete process.env.SYSTEM_ADMIN_EMAIL;
});

describe('who can open it', () => {
  it('lets in the person named in the setting, whatever its capitals or spaces', async () => {
    expect((await get(system)).status).toBe(200);
    process.env.SYSTEM_ADMIN_EMAIL = '  Supervisor@Example.com ';
    expect((await get(system)).status).toBe(200);
  });

  it('looks like an unknown address to workers and to other businesses’ owners', async () => {
    for (const token of [rival, await demoToken('alice')]) {
      const res = await get(token);
      const unknown = await request(app).get('/api/no-such-address').set(as(token));
      expect([403, 404]).toContain(res.status);
      expect([res.status, res.body]).toEqual([unknown.status, unknown.body]);
    }
    expect((await request(app).get('/api/system/accounts')).status).toBe(401);
  });

  it('is off for everyone when the setting is missing or blank', async () => {
    for (const v of [undefined, '', '  ']) {
      if (v === undefined) delete process.env.SYSTEM_ADMIN_EMAIL;
      else process.env.SYSTEM_ADMIN_EMAIL = v;
      expect((await get(system)).status).toBe(404);
    }
  });

  it('refuses an unverified email, a removed sign-in, and one whose email has since changed', async () => {
    fakeAdmin.addUser('demo-auth-supervisor', SYSTEM, false);
    expect((await get(system)).status).toBe(404);
    fakeAdmin.addUser('demo-auth-supervisor', 'moved@example.com', true);
    expect((await get(system)).status).toBe(404);
    fakeAdmin.users.delete('demo-auth-supervisor');
    expect((await get(system)).status).toBe(404);
  });

  it('refuses when Supabase can’t be reached to check', async () => {
    const real = fakeAdmin.getUser;
    fakeAdmin.getUser = async () => { throw new Error('down'); };
    try {
      expect((await get(system)).status).toBe(503);
    } finally {
      fakeAdmin.getUser = real;
    }
  });

  it('tells only that person’s browser to show the link', async () => {
    const me = async (t: string) => (await request(app).get('/api/auth/me').set(as(t))).body.user;
    expect((await me(system)).isSystemAdmin).toBe(true);
    expect(await me(rival)).not.toHaveProperty('isSystemAdmin');
  });

  it('shows the link straight after that person sets up their business, without a reload', async () => {
    process.env.SYSTEM_ADMIN_EMAIL = 'new@sys-fresh.example';
    const setUp = async (id: string, email: string) => {
      fakeAdmin.addUser(id, email, true);
      const res = await request(app)
        .post('/api/auth/onboarding')
        .set(as(await tokenFor(id, email)))
        .send({ businessName: 'Sys Fresh', yourName: 'Fay', timezone: 'America/Denver' });
      expect(res.status).toBe(201);
      return res.body.user;
    };
    expect((await setUp('sys-fresh-auth', 'new@sys-fresh.example')).isSystemAdmin).toBe(true);
    expect(await setUp('sys-other-auth', 'other@sys-fresh.example')).not.toHaveProperty('isSystemAdmin');
  });
});

describe('what it shows', () => {
  it('lists every business’s accounts with their last sign-in', async () => {
    fakeAdmin.users.get('sys-rival-auth')!.lastSignInAt = '2026-12-01T10:00:00.000Z';
    const body = (await get(system)).body as Body;
    const theirs = body.businesses.find((b) => b.name === 'Sys Rival')!;
    expect(theirs.accounts).toEqual([
      expect.objectContaining({ name: 'Ria', email: 'owner@sys-rival.example', role: 'SUPERVISOR', isOwner: true, lastSignInAt: '2026-12-01T10:00:00.000Z' }),
    ]);
    const total = body.businesses.reduce((n, b) => n + b.accounts.length, 0);
    expect(total).toBe(await prisma.user.count());
  });

  it('marks an invited worker who has never signed in', async () => {
    const w = await prisma.worker.create({ data: { organizationId: 'org_demo', name: 'Invited Ivy' } });
    fakeAdmin.users.set('sys-invited', { id: 'sys-invited', email: 'new@sys.example', emailConfirmed: false, invited: true, lastSignInAt: null });
    const u = await prisma.user.create({ data: { organizationId: 'org_demo', authUserId: 'sys-invited', email: 'new@sys.example', name: w.name, workerId: w.id } });
    try {
      const all = ((await get(system)).body as Body).businesses.flatMap((b) => b.accounts);
      expect(all.find((a) => a.email === 'new@sys.example')).toMatchObject({ role: 'WORKER', invited: true, lastSignInAt: null });
    } finally {
      await prisma.user.delete({ where: { id: u.id } });
      await prisma.worker.delete({ where: { id: w.id } });
      fakeAdmin.users.delete('sys-invited');
    }
  });

  it('lists sign-ups that never set up a business', async () => {
    fakeAdmin.addUser('sys-stray', 'stray@sys.example', true);
    const body = (await get(system)).body as Body;
    expect(body.noBusiness.map((a) => a.email)).toContain('stray@sys.example');
    expect(body.noBusiness.map((a) => a.email)).not.toContain('owner@sys-rival.example');
    fakeAdmin.users.delete('sys-stray');
  });

  it('never sends wages, phone numbers, notes or sign-in ids', async () => {
    const text = JSON.stringify((await get(system)).body);
    for (const word of ['phone', 'wage', 'cents', 'notes', 'reason', 'authUserId', 'passwordHash', 'sys-rival-auth']) expect(text).not.toContain(word);
  });

  it('is view-only', async () => {
    for (const m of ['post', 'put', 'patch', 'delete'] as const) {
      expect((await request(app)[m]('/api/system/accounts').set(as(system))).status).toBe(404);
    }
  });
});
