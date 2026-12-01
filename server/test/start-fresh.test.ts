import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { execSync } from 'node:child_process';
import { createApp } from '../src/app';
import { demoToken, fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
let sup = '';

beforeAll(async () => {
  sup = await demoToken('supervisor');
});

// "Start fresh" wipes the test database; put the demo data back for the other test files.
afterAll(() => {
  execSync('npx tsx prisma/seed.ts', { env: process.env, stdio: 'ignore' });
});

describe('delete a worker permanently', () => {
  it('warns about the gap their upcoming shift leaves, then removes them and their sign-in', async () => {
    const w = (await request(app).post('/api/workers').set(as(sup)).send({ name: 'Temp Tess', email: 'tess@example.com' })).body;
    expect((await request(app).post(`/api/workers/${w.id}/invite`).set(as(sup))).status).toBe(201);
    const tessAuthId = fakeAdmin.invites.find((i) => i.email === 'tess@example.com')!.id;
    const tessToken = await tokenFor(tessAuthId, 'tess@example.com');
    expect((await request(app).get('/api/me/shifts').query({ from: '2030-01-01T00:00:00Z', to: '2030-01-02T00:00:00Z' }).set(as(tessToken))).status).toBe(200);

    // An extra shift far in the future that only Tess covers.
    const shift = (
      await request(app).post('/api/shifts').set(as(sup)).send({ name: 'Extra', startUtc: '2030-01-08T14:00:00Z', endUtc: '2030-01-08T22:00:00Z' })
    ).body;
    expect((await request(app).post(`/api/shifts/${shift.id}/assignments`).set(as(sup)).send({ workerId: w.id })).status).toBe(201);

    const warn = await request(app).delete(`/api/workers/${w.id}/permanent`).set(as(sup));
    expect(warn.status).toBe(409);
    expect(warn.body.code).toBe('GAP_WARNING');
    expect(warn.body.gaps[0].minutes).toBe(480);

    const res = await request(app).delete(`/api/workers/${w.id}/permanent`).query({ force: 'true' }).set(as(sup));
    expect(res.body).toEqual({ deleted: true, openedShifts: 1 });

    const workers = (await request(app).get('/api/workers').set(as(sup))).body;
    expect(workers.find((x: { id: string }) => x.id === w.id)).toBeUndefined();
    expect(fakeAdmin.deleted).toContain(tessAuthId); // Supabase sign-in removed
    expect((await request(app).get('/api/me/shifts').query({ from: '2030-01-01T00:00:00Z', to: '2030-01-02T00:00:00Z' }).set(as(tessToken))).status).toBe(403); // locked out at once
    const shifts = (await request(app).get('/api/shifts').query({ from: '2030-01-08T00:00:00Z', to: '2030-01-09T00:00:00Z' }).set(as(sup))).body;
    expect(shifts[0].assignments).toEqual([]); // now an OPEN shift

    const audit = (await request(app).get('/api/admin/audit').set(as(sup))).body;
    expect(audit[0]).toMatchObject({ action: 'worker.delete' });
    expect(audit[0].summary).toMatch(/Temp Tess.*1 upcoming shift/);
  });

  it('a worker with no upcoming shifts is deleted without a warning; workers cannot delete', async () => {
    const w = (await request(app).post('/api/workers').set(as(sup)).send({ name: 'Never Scheduled' })).body;
    const ben = await demoToken('ben');
    expect((await request(app).delete(`/api/workers/${w.id}/permanent`).set(as(ben))).status).toBe(403);
    expect((await request(app).delete(`/api/workers/${w.id}/permanent`).set(as(sup))).body).toEqual({ deleted: true, openedShifts: 0 });
  });
});

describe('start fresh', () => {
  let me = '';

  beforeAll(async () => {
    // Act as a real (non-demo) admin, the way the owner would.
    const created = await request(app).post('/api/admin/users').set(as(sup)).send({ name: 'Owner One', email: 'owner.one@example.com' });
    expect(created.status).toBe(201);
    const id = fakeAdmin.invites.find((i) => i.email === 'owner.one@example.com')!.id;
    me = await tokenFor(id, 'owner.one@example.com');
  });

  it('shows what would be removed before anything happens', async () => {
    const s = (await request(app).get('/api/admin/data-summary').set(as(me))).body;
    expect(s.workers).toBeGreaterThanOrEqual(8);
    expect(s.shifts).toBeGreaterThan(30);
    expect(s).toMatchObject({ demoAdminWillBeRemoved: true, demoDataPresent: true });
  });

  it('refuses without the exact confirmation phrase', async () => {
    expect((await request(app).post('/api/admin/reset-data').set(as(me)).send({ confirm: 'yes' })).status).toBe(400);
    expect((await request(app).post('/api/admin/reset-data').set(as(me)).send({})).status).toBe(400);
    expect((await request(app).get('/api/admin/data-summary').set(as(me))).body.workers).toBeGreaterThanOrEqual(8);
  });

  it('removes all roster data and the demo admin, keeps admins, templates and rules', async () => {
    const templatesBefore = (await request(app).get('/api/templates').set(as(me))).body.templates.length;
    const res = await request(app).post('/api/admin/reset-data').set(as(me)).send({ confirm: 'DELETE ALL DATA' });
    expect(res.status).toBe(200);
    expect(res.body.removed.demoAdmin).toBe(1);
    expect(res.body.removed.workers).toBeGreaterThanOrEqual(8);

    const s = (await request(app).get('/api/admin/data-summary').set(as(me))).body;
    expect(s).toMatchObject({ workers: 0, workerLogins: 0, shifts: 0, assignments: 0, timeOff: 0, notifications: 0, demoAdminWillBeRemoved: false, demoDataPresent: false });
    expect((await request(app).get('/api/templates').set(as(me))).body.templates.length).toBe(templatesBefore);
    expect((await request(app).get('/api/admin/settings').set(as(me))).status).toBe(200);
    const admins = (await request(app).get('/api/admin/users').set(as(me))).body.map((u: { email: string }) => u.email);
    expect(admins).toContain('owner.one@example.com');
    expect(admins).not.toContain('supervisor@example.com');

    // The demo admin and demo workers are gone from the business; their Supabase sign-ins were deleted.
    expect(fakeAdmin.deleted).toEqual(expect.arrayContaining(['demo-auth-supervisor', 'demo-auth-ben']));
    expect((await request(app).get('/api/me/shifts').query({ from: '2030-01-01T00:00:00Z', to: '2030-01-02T00:00:00Z' }).set(as(await demoToken('ben')))).status).toBe(403);
    // The demo admin owned the business, so ownership passed to the admin who started fresh.
    expect((await request(app).get('/api/auth/me').set(as(me))).body.user.isOwner).toBe(true);
    expect((await request(app).get('/api/workers').set(as(sup))).status).toBe(403); // demo admin's session is dead

    // Recorded in the audit log, by the owner.
    const audit = (await request(app).get('/api/admin/audit').set(as(me))).body;
    expect(audit[0]).toMatchObject({ action: 'data.reset', userEmail: 'owner.one@example.com' });

    // An empty week can be generated from the kept templates.
    const monday = '2030-01-07';
    const gen = await request(app).post(`/api/weeks/${monday}/generate`).set(as(me));
    expect(gen.body.created).toBe(templatesBefore);
  });
});
