import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { demoToken, fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
let demo = ''; // the seeded demo admin (owner of Demo Business)

beforeAll(async () => {
  demo = await demoToken('supervisor');
});

/** Invite an admin, then sign in as them with the Supabase id the invite created. */
async function inviteAdmin(name: string, email: string) {
  const res = await request(app).post('/api/admin/users').set(as(demo)).send({ name, email });
  expect(res.status).toBe(201);
  const invite = fakeAdmin.invites.find((i) => i.email === email.toLowerCase())!;
  return { res, token: await tokenFor(invite.id, email.toLowerCase()), authId: invite.id };
}

describe('admin accounts', () => {
  it('inviting an admin sends a Supabase invitation that leads back to the app', async () => {
    const { res, token } = await inviteAdmin('Riley Owner', 'Riley.Owner@Example.com');
    expect(res.body).toMatchObject({ email: 'riley.owner@example.com', invited: true });
    expect(res.body.admin).toMatchObject({ isOwner: false, hasSignIn: true });
    expect(fakeAdmin.invites.at(-1)!.redirectTo).toMatch(/\/accept-invite$/);
    // Once they accept and sign in, they're a full admin of the same business.
    const me = (await request(app).get('/api/auth/me').set(as(token))).body.user;
    expect(me).toMatchObject({ role: 'SUPERVISOR', organizationName: 'Demo Business' });
    expect((await request(app).get('/api/workers').set(as(token))).status).toBe(200);
  });

  it('lists admins without sign-in ids, marking you and the owner', async () => {
    const res = await request(app).get('/api/admin/users').set(as(demo));
    const me = res.body.find((u: { isYou: boolean }) => u.isYou);
    expect(me).toMatchObject({ email: 'supervisor@example.com', isOwner: true });
    expect(JSON.stringify(res.body)).not.toMatch(/authUserId|passwordHash|demo-auth/);
  });

  it('refuses duplicate emails, self-reset, removing yourself or the owner, and non-admins', async () => {
    const { token: riley } = await inviteAdmin('Second Admin', 'second.admin@example.com');
    expect((await request(app).post('/api/admin/users').set(as(demo)).send({ name: 'Dup', email: 'ben@example.com' })).status).toBe(409);
    const admins = (await request(app).get('/api/admin/users').set(as(demo))).body;
    const owner = admins.find((u: { isOwner: boolean }) => u.isOwner);
    expect((await request(app).post(`/api/admin/users/${owner.id}/send-password-reset`).set(as(demo))).status).toBe(400);
    expect((await request(app).delete(`/api/admin/users/${owner.id}`).set(as(demo))).status).toBe(400);
    const ownerRemoval = await request(app).delete(`/api/admin/users/${owner.id}`).set(as(riley));
    expect(ownerRemoval.status).toBe(400);
    expect(ownerRemoval.body.error).toMatch(/owner/);
    const ben = await demoToken('ben');
    expect((await request(app).get('/api/admin/users').set(as(ben))).status).toBe(403);
    expect((await request(app).post('/api/admin/users').set(as(ben)).send({ name: 'X', email: 'x@example.com' })).status).toBe(403);
  });

  it('sends a password-reset email to another admin', async () => {
    await inviteAdmin('Casey Temp', 'casey@example.com');
    const casey = (await request(app).get('/api/admin/users').set(as(demo))).body.find((u: { email: string }) => u.email === 'casey@example.com');
    const res = await request(app).post(`/api/admin/users/${casey.id}/send-password-reset`).set(as(demo));
    expect(res.body).toEqual({ email: 'casey@example.com', sent: true });
    expect(fakeAdmin.resets.at(-1)).toMatchObject({ email: 'casey@example.com' });
    expect(fakeAdmin.resets.at(-1)!.redirectTo).toMatch(/\/reset-password$/);
  });

  it('removing an admin deletes their Supabase sign-in and locks them out at once', async () => {
    const { token: oldDemo, authId } = await inviteAdmin('Old Demo', 'old.demo@example.com');
    expect((await request(app).get('/api/workers').set(as(oldDemo))).status).toBe(200);
    const target = (await request(app).get('/api/admin/users').set(as(demo))).body.find((u: { email: string }) => u.email === 'old.demo@example.com');
    expect((await request(app).delete(`/api/admin/users/${target.id}`).set(as(demo))).status).toBe(204);
    expect(fakeAdmin.deleted).toContain(authId);
    // Their still-valid token no longer reaches the business.
    const after = await request(app).get('/api/workers').set(as(oldDemo));
    expect(after.status).toBe(403);
    expect(after.body.code).toBe('NO_ORGANIZATION');
    const audit = (await request(app).get('/api/admin/audit').set(as(demo))).body;
    expect(audit[0]).toMatchObject({ action: 'admin.delete', userEmail: 'supervisor@example.com' });
  });
});

describe('business settings', () => {
  it('renames the business and changes its time zone (validated)', async () => {
    expect((await request(app).put('/api/admin/business').set(as(demo)).send({ timezone: 'Mars/Olympus' })).status).toBe(400);
    const res = await request(app).put('/api/admin/business').set(as(demo)).send({ name: 'Demo Diner', timezone: 'America/Denver' });
    expect(res.body).toMatchObject({ name: 'Demo Diner', timezone: 'America/Denver' });
    expect((await request(app).get('/api/auth/me').set(as(demo))).body.user).toMatchObject({ organizationName: 'Demo Diner', tz: 'America/Denver' });
    // Put it back for the other test files.
    await request(app).put('/api/admin/business').set(as(demo)).send({ name: 'Demo Business', timezone: 'America/Chicago' });
  });
});
