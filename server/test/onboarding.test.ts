import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { config, prisma } from '../src/infra';
import { demoToken, fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('public config', () => {
  it('exposes only the public Supabase settings', async () => {
    const res = await request(app).get('/api/public-config');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['defaultTimezone', 'googleSignIn', 'supabasePublishableKey', 'supabaseUrl']);
    expect(JSON.stringify(res.body)).not.toMatch(/secret|service_role/i);
  });

  it('offers Google sign-in only when it is switched on', async () => {
    expect((await request(app).get('/api/public-config')).body.googleSignIn).toBe(false);
    config.googleSignIn = true;
    try {
      expect((await request(app).get('/api/public-config')).body.googleSignIn).toBe(true);
    } finally {
      config.googleSignIn = false;
    }
  });
});

describe('sign up → set up your business', () => {
  it('a verified person with no business is asked to set one up, and can reach nothing else', async () => {
    fakeAdmin.addUser('new-owner', 'pat@newshop.example');
    const t = await tokenFor('new-owner', 'pat@newshop.example');
    expect((await request(app).get('/api/auth/me').set(as(t))).body).toEqual({ user: null, email: 'pat@newshop.example', needsOnboarding: true });
    const blocked = await request(app).get('/api/workers').set(as(t));
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('NO_ORGANIZATION');
  });

  it('validates the business details', async () => {
    const t = await tokenFor('new-owner', 'pat@newshop.example');
    const bad = (body: object) => request(app).post('/api/auth/onboarding').set(as(t)).send(body);
    expect((await bad({ businessName: '', yourName: 'Pat', timezone: 'America/Chicago' })).status).toBe(400);
    expect((await bad({ businessName: 'Shop', yourName: 'Pat', timezone: 'Nowhere/Land' })).status).toBe(400);
    expect((await request(app).post('/api/auth/onboarding').send({ businessName: 'X', yourName: 'Y', timezone: 'UTC' })).status).toBe(401);
  });

  it('creates the business with the person as owner; doing it twice is refused', async () => {
    const t = await tokenFor('new-owner', 'pat@newshop.example');
    const res = await request(app)
      .post('/api/auth/onboarding')
      .set(as(t))
      .send({ businessName: '  New Shop  ', yourName: 'Pat Owner', timezone: 'America/Los_Angeles' });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ organizationName: 'New Shop', tz: 'America/Los_Angeles', isOwner: true, role: 'SUPERVISOR', name: 'Pat Owner' });
    expect((await request(app).get('/api/workers').set(as(t))).status).toBe(200);
    const again = await request(app).post('/api/auth/onboarding').set(as(t)).send({ businessName: 'Again', yourName: 'Pat', timezone: 'UTC' });
    expect(again.status).toBe(409);
  });

  it("can't take over an email that already belongs to another business", async () => {
    fakeAdmin.addUser('imposter', 'ben@example.com');
    const t = await tokenFor('imposter', 'ben@example.com');
    const res = await request(app).post('/api/auth/onboarding').set(as(t)).send({ businessName: 'Fake', yourName: 'Not Ben', timezone: 'UTC' });
    expect(res.status).toBe(409);
  });
});

describe('accounts from before the switch to email sign-in', () => {
  it('links on first sign-in only when Supabase confirms the same, verified email', async () => {
    // An admin account that existed before Supabase Auth (no authUserId yet).
    await prisma.user.create({
      data: { organizationId: 'org_demo', email: 'legacy.admin@example.com', name: 'Legacy Admin', role: 'SUPERVISOR' },
    });
    // Unverified email: not linked.
    fakeAdmin.addUser('legacy-unverified', 'legacy.admin@example.com', false);
    const unverified = await tokenFor('legacy-unverified', 'legacy.admin@example.com');
    expect((await request(app).get('/api/auth/me').set(as(unverified))).body.user).toBeNull();
    // A token for a Supabase user that doesn't exist (any more): refused, not linked.
    const forgedEmail = await tokenFor('nobody-knows-me', 'legacy.admin@example.com');
    expect((await request(app).get('/api/auth/me').set(as(forgedEmail))).status).toBe(401);
    expect((await prisma.user.findUniqueOrThrow({ where: { email: 'legacy.admin@example.com' } })).authUserId).toBeNull();
    // Verified: linked to the existing account and business.
    fakeAdmin.addUser('legacy-verified', 'legacy.admin@example.com', true);
    const verified = await tokenFor('legacy-verified', 'legacy.admin@example.com');
    const me = (await request(app).get('/api/auth/me').set(as(verified))).body.user;
    expect(me).toMatchObject({ email: 'legacy.admin@example.com', organizationName: 'Demo Business', role: 'SUPERVISOR' });
    const row = await prisma.user.findUniqueOrThrow({ where: { email: 'legacy.admin@example.com' } });
    expect(row.authUserId).toBe('legacy-verified');
  });
});

describe('inviting a worker', () => {
  it('sends an invitation; once accepted they see only their own shifts', async () => {
    const sup = await demoToken('supervisor');
    const w = (await request(app).post('/api/workers').set(as(sup)).send({ name: 'Ivy Invite', email: 'Ivy@Example.com' })).body;
    const res = await request(app).post(`/api/workers/${w.id}/invite`).set(as(sup));
    expect(res.body).toEqual({ email: 'ivy@example.com', invited: true });
    expect((await request(app).post(`/api/workers/${w.id}/invite`).set(as(sup))).status).toBe(409); // already invited

    const id = fakeAdmin.invites.find((i) => i.email === 'ivy@example.com')!.id;
    const ivy = await tokenFor(id, 'ivy@example.com');
    expect((await request(app).get('/api/auth/me').set(as(ivy))).body.user).toMatchObject({ role: 'WORKER', workerId: w.id });
    expect((await request(app).get('/api/me/shifts').query({ from: '2030-01-01T00:00:00Z', to: '2030-02-01T00:00:00Z' }).set(as(ivy))).status).toBe(200);
    expect((await request(app).get('/api/workers').set(as(ivy))).status).toBe(403);

    const list = (await request(app).get('/api/workers').set(as(sup))).body;
    expect(list.find((x: { id: string }) => x.id === w.id).user).toEqual({ email: 'ivy@example.com' });

    // Reset email, then removing the sign-in (the worker stays on the roster).
    expect((await request(app).post(`/api/workers/${w.id}/send-password-reset`).set(as(sup))).body).toEqual({ email: 'ivy@example.com', sent: true });
    expect((await request(app).delete(`/api/workers/${w.id}/sign-in`).set(as(sup))).status).toBe(204);
    expect(fakeAdmin.deleted).toContain(id);
    expect((await request(app).get('/api/me/shifts').query({ from: '2030-01-01T00:00:00Z', to: '2030-02-01T00:00:00Z' }).set(as(ivy))).status).toBe(403);
    const after = (await request(app).get('/api/workers').set(as(sup))).body;
    expect(after.find((x: { id: string }) => x.id === w.id).user).toBeNull();

    // Her old token still verifies until it expires, but she can't use it to start a business.
    expect((await request(app).get('/api/auth/me').set(as(ivy))).status).toBe(401);
    const sneaky = await request(app).post('/api/auth/onboarding').set(as(ivy)).send({ businessName: 'Ivy Co', yourName: 'Ivy', timezone: 'UTC' });
    expect(sneaky.status).toBe(401);
    expect(await prisma.organization.findFirst({ where: { name: 'Ivy Co' } })).toBeNull();
  });

  it('needs an email address, and refuses one another sign-in already uses', async () => {
    const sup = await demoToken('supervisor');
    const noEmail = (await request(app).post('/api/workers').set(as(sup)).send({ name: 'No Email' })).body;
    expect((await request(app).post(`/api/workers/${noEmail.id}/invite`).set(as(sup))).status).toBe(400);
    const dup = (await request(app).post('/api/workers').set(as(sup)).send({ name: 'Dup', email: 'alice@example.com' })).body;
    expect((await request(app).post(`/api/workers/${dup.id}/invite`).set(as(sup))).status).toBe(409);
  });
});
