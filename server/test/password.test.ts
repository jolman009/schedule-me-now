import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { passwordProblem, temporaryPassword } from '../src/passwords';

const app = createApp();
let sup = '';
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const login = (email: string, password: string) => request(app).post('/api/auth/login').send({ email, password });

beforeAll(async () => {
  sup = (await login('supervisor@example.com', 'password123')).body.token;
});

describe('password rules', () => {
  it('rejects short, common and email-based passwords', () => {
    expect(passwordProblem('short')).toMatch(/at least 10/);
    expect(passwordProblem('password123')).toMatch(/too common/);
    expect(passwordProblem('aaaaaaaaaaaa')).toMatch(/repeat/);
    expect(passwordProblem('quinn-likes-tea', 'quinn@example.com')).toMatch(/email name/);
    expect(passwordProblem('correct horse battery')).toBeNull();
  });

  it('temporary passwords are readable and unique', () => {
    const a = temporaryPassword();
    expect(a).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect(a).not.toMatch(/[01oil]/);
    expect(passwordProblem(a)).toBeNull();
    expect(new Set(Array.from({ length: 50 }, temporaryPassword)).size).toBe(50);
  });
});

describe('temporary password → forced change → normal access', () => {
  let workerId = '';
  let temp = '';
  const email = 'quinn.new@example.com';

  it('needs an email before a login can be created', async () => {
    const w = await request(app).post('/api/workers').set(as(sup)).send({ name: 'No Email Nora' });
    const res = await request(app).post(`/api/workers/${w.body.id}/temporary-password`).set(as(sup));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/email/);
  });

  it('creates a login with a one-time temporary password (supervisor only)', async () => {
    const w = await request(app).post('/api/workers').set(as(sup)).send({ name: 'Quinn New', email });
    workerId = w.body.id;
    const res = await request(app).post(`/api/workers/${workerId}/temporary-password`).set(as(sup));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ email, created: true });
    temp = res.body.temporaryPassword;

    const list = (await request(app).get('/api/workers').set(as(sup))).body;
    const row = list.find((x: { id: string }) => x.id === workerId);
    expect(row.user).toEqual({ email, mustChangePassword: true });
    expect(JSON.stringify(list)).not.toContain('passwordHash');

    const audit = (await request(app).get('/api/admin/audit').set(as(sup))).body;
    expect(audit[0].action).toBe('user.create');
    expect(JSON.stringify(audit[0])).not.toContain(temp);
  });

  it('blocks everything except changing the password until it is changed', async () => {
    const res = await login(email, temp);
    expect(res.status).toBe(200);
    expect(res.body.user.mustChangePassword).toBe(true);
    const t = res.body.token;
    const blocked = await request(app).get('/api/me/shifts').query({ from: new Date().toISOString(), to: new Date(Date.now() + 864e5).toISOString() }).set(as(t));
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await request(app).get('/api/auth/me').set(as(t))).status).toBe(200);
  });

  it('rejects a wrong current password, a weak new one, and reusing the old one', async () => {
    const t = (await login(email, temp)).body.token;
    const change = (currentPassword: string, newPassword: string) =>
      request(app).post('/api/auth/change-password').set(as(t)).send({ currentPassword, newPassword });
    expect((await change('wrong-password', 'a much better phrase')).body).toMatchObject({ field: 'currentPassword' });
    expect((await change(temp, 'password123')).body).toMatchObject({ field: 'newPassword' });
    expect((await change(temp, temp)).body.error).toMatch(/different/);
  });

  it('changing the password unlocks the account; the old password stops working', async () => {
    const t = (await login(email, temp)).body.token;
    const res = await request(app)
      .post('/api/auth/change-password')
      .set(as(t))
      .send({ currentPassword: temp, newPassword: 'blue kettle on the stove' });
    expect(res.status).toBe(200);
    expect(res.body.user.mustChangePassword).toBe(false);
    const fresh = res.body.token;
    const ok = await request(app).get('/api/me/shifts').query({ from: new Date().toISOString(), to: new Date(Date.now() + 864e5).toISOString() }).set(as(fresh));
    expect(ok.status).toBe(200);
    expect((await login(email, temp)).status).toBe(401);
    expect((await login(email, 'blue kettle on the stove')).status).toBe(200);
  });

  it('a supervisor reset forces another change and only workers can be reset by supervisors', async () => {
    const res = await request(app).post(`/api/workers/${workerId}/temporary-password`).set(as(sup));
    expect(res.body.created).toBe(false);
    expect((await login(email, 'blue kettle on the stove')).status).toBe(401);
    const again = await login(email, res.body.temporaryPassword);
    expect(again.body.user.mustChangePassword).toBe(true);
    // A worker can't reset anyone's password.
    const workerToken = (await login('ben@example.com', 'password123')).body.token;
    expect((await request(app).post(`/api/workers/${workerId}/temporary-password`).set(as(workerToken))).status).toBe(403);
  });
});
