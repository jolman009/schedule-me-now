import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const login = (email: string, password: string) => request(app).post('/api/auth/login').send({ email, password });
const changePassword = (token: string, currentPassword: string, newPassword: string) =>
  request(app).post('/api/auth/change-password').set(as(token)).send({ currentPassword, newPassword });

let demo = ''; // the seeded demo supervisor
let mainAdmin = ''; // a real admin created in these tests
let mainAdminId = '';

beforeAll(async () => {
  demo = (await login('supervisor@example.com', 'password123')).body.token;
});

describe('admin accounts', () => {
  it('a supervisor creates a new admin with a one-time temporary password', async () => {
    const res = await request(app).post('/api/admin/users').set(as(demo)).send({ name: 'Riley Owner', email: 'Riley.Owner@Example.com' });
    expect(res.status).toBe(201);
    expect(res.body.email).toBe('riley.owner@example.com'); // stored lower-case
    expect(res.body.admin.mustChangePassword).toBe(true);
    mainAdminId = res.body.admin.id;

    // First sign-in forces a password change, then full supervisor access.
    const first = await login('riley.owner@example.com', res.body.temporaryPassword);
    expect(first.body.user).toMatchObject({ role: 'SUPERVISOR', mustChangePassword: true });
    const changed = await changePassword(first.body.token, res.body.temporaryPassword, 'riley picks strong words');
    expect(changed.status).toBe(200);
    mainAdmin = changed.body.token;
    expect((await request(app).get('/api/workers').set(as(mainAdmin))).status).toBe(200);
  });

  it('lists admins without password hashes, marking which one is you', async () => {
    const res = await request(app).get('/api/admin/users').set(as(mainAdmin));
    const emails = res.body.map((u: { email: string }) => u.email);
    expect(emails).toEqual(expect.arrayContaining(['supervisor@example.com', 'riley.owner@example.com']));
    expect(res.body.find((u: { isYou: boolean }) => u.isYou).email).toBe('riley.owner@example.com');
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });

  it('refuses duplicate emails, self-reset, self-removal, and non-supervisors', async () => {
    expect((await request(app).post('/api/admin/users').set(as(mainAdmin)).send({ name: 'Dup', email: 'ben@example.com' })).status).toBe(409);
    expect((await request(app).post(`/api/admin/users/${mainAdminId}/temporary-password`).set(as(mainAdmin))).status).toBe(400);
    expect((await request(app).delete(`/api/admin/users/${mainAdminId}`).set(as(mainAdmin))).status).toBe(400);
    const worker = (await login('ben@example.com', 'password123')).body.token;
    expect((await request(app).get('/api/admin/users').set(as(worker))).status).toBe(403);
    expect((await request(app).post('/api/admin/users').set(as(worker)).send({ name: 'X', email: 'x@example.com' })).status).toBe(403);
  });

  it('resetting an admin password signs them out everywhere immediately', async () => {
    const c = await request(app).post('/api/admin/users').set(as(mainAdmin)).send({ name: 'Casey Temp', email: 'casey@example.com' });
    const first = await login('casey@example.com', c.body.temporaryPassword);
    const casey = (await changePassword(first.body.token, c.body.temporaryPassword, 'orange boats at noon')).body.token;
    expect((await request(app).get('/api/workers').set(as(casey))).status).toBe(200);

    const reset = await request(app).post(`/api/admin/users/${c.body.admin.id}/temporary-password`).set(as(mainAdmin));
    expect(reset.status).toBe(200);
    const after = await request(app).get('/api/workers').set(as(casey));
    expect(after.status).toBe(401);
    expect(after.body.error).toMatch(/password was changed/);
    expect((await login('casey@example.com', 'orange boats at noon')).status).toBe(401);
    expect((await login('casey@example.com', reset.body.temporaryPassword)).body.user.mustChangePassword).toBe(true);
  });

  it('changing your own password signs out your other sessions but keeps this one', async () => {
    const c = await request(app).post('/api/admin/users').set(as(mainAdmin)).send({ name: 'Drew Two', email: 'drew@example.com' });
    const t1 = (await login('drew@example.com', c.body.temporaryPassword)).body.token;
    const drewA = (await changePassword(t1, c.body.temporaryPassword, 'purple hills far away')).body.token;
    const drewB = (await login('drew@example.com', 'purple hills far away')).body.token; // second device
    const drewA2 = (await changePassword(drewA, 'purple hills far away', 'seven quiet lanterns')).body.token;
    expect((await request(app).get('/api/workers').set(as(drewA2))).status).toBe(200);
    expect((await request(app).get('/api/workers').set(as(drewB))).status).toBe(401);
  });

  it('removing an admin (like the demo account) signs them out immediately', async () => {
    const victim = await request(app).post('/api/admin/users').set(as(mainAdmin)).send({ name: 'Old Demo', email: 'old.demo@example.com' });
    const t = (await login('old.demo@example.com', victim.body.temporaryPassword)).body.token;
    const oldDemo = (await changePassword(t, victim.body.temporaryPassword, 'old demo long phrase')).body.token;

    const del = await request(app).delete(`/api/admin/users/${victim.body.admin.id}`).set(as(mainAdmin));
    expect(del.status).toBe(204);
    const after = await request(app).get('/api/workers').set(as(oldDemo));
    expect(after.status).toBe(401);
    expect(after.body.error).toMatch(/no longer exists/);
    expect((await login('old.demo@example.com', 'old demo long phrase')).status).toBe(401);

    const audit = (await request(app).get('/api/admin/audit').set(as(mainAdmin))).body;
    expect(audit[0]).toMatchObject({ action: 'admin.delete', userEmail: 'riley.owner@example.com' });
  });

  it('the seeded demo supervisor still works (other tests rely on it)', async () => {
    expect((await request(app).get('/api/workers').set(as(demo))).status).toBe(200);
  });
});
