/**
 * "Delete this business": owner only, after typing the business name. Removes every sign-in
 * and every record of that business, and nothing of any other business.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { AuthAdminError, setAuthAdmin } from '../src/supabase';
import { demoToken, fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });

let owner = '';
let otherAdmin = '';
let workerToken = '';
let orgId = '';
let adminAuthId = '';
let workerAuthId = '';

/** Every table that belongs to a business, counted for one business. */
async function rowsFor(organizationId: string) {
  const where = { organizationId };
  const counts = await Promise.all([
    prisma.organization.count({ where: { id: organizationId } }),
    prisma.user.count({ where }),
    prisma.worker.count({ where }),
    prisma.availability.count({ where: { worker: where } }),
    prisma.timeOff.count({ where }),
    prisma.shiftTemplate.count({ where }),
    prisma.position.count({ where }),
    prisma.shift.count({ where }),
    prisma.assignment.count({ where }),
    prisma.auditLog.count({ where }),
    prisma.notification.count({ where }),
    prisma.setting.count({ where }),
    prisma.wageRate.count({ where }),
    prisma.holiday.count({ where }),
    prisma.timePunch.count({ where }),
    prisma.shiftRequest.count({ where }),
    prisma.alert.count({ where }),
    prisma.aiCall.count({ where }),
  ]);
  return counts.reduce((a, b) => a + b, 0);
}

beforeAll(async () => {
  fakeAdmin.addUser('doomed-owner', 'owner@doomed.example', true);
  owner = await tokenFor('doomed-owner', 'owner@doomed.example');
  const created = await request(app)
    .post('/api/auth/onboarding')
    .set(as(owner))
    .send({ businessName: 'Doomed  Diner', yourName: 'Dee Owner', timezone: 'America/Chicago', weekStartsOn: 7 });
  expect(created.status).toBe(201);
  orgId = (await prisma.user.findUniqueOrThrow({ where: { email: 'owner@doomed.example' } })).organizationId;

  // A second admin.
  expect((await request(app).post('/api/admin/users').set(as(owner)).send({ name: 'Al Admin', email: 'al@doomed.example' })).status).toBe(201);
  adminAuthId = fakeAdmin.invites.find((i) => i.email === 'al@doomed.example')!.id;
  otherAdmin = await tokenFor(adminAuthId, 'al@doomed.example');

  // A worker with a sign-in, a shift, a clock-in and time off.
  const w = (await request(app).post('/api/workers').set(as(owner)).send({ name: 'Wes Worker', email: 'wes@doomed.example' })).body;
  expect((await request(app).post(`/api/workers/${w.id}/invite`).set(as(owner))).status).toBe(201);
  workerAuthId = fakeAdmin.invites.find((i) => i.email === 'wes@doomed.example')!.id;
  workerToken = await tokenFor(workerAuthId, 'wes@doomed.example');
  const shift = (
    await request(app).post('/api/shifts').set(as(owner)).send({ name: 'Extra', startUtc: '2031-03-04T14:00:00Z', endUtc: '2031-03-04T22:00:00Z' })
  ).body;
  expect((await request(app).post(`/api/shifts/${shift.id}/assignments`).set(as(owner)).send({ workerId: w.id })).status).toBe(201);
  await prisma.timePunch.create({ data: { organizationId: orgId, workerId: w.id, type: 'CLOCK_IN', atUtc: new Date() } });
  await prisma.timeOff.create({
    data: { organizationId: orgId, workerId: w.id, startUtc: new Date('2031-05-01T05:00:00Z'), endUtc: new Date('2031-05-02T05:00:00Z') },
  });
});

afterEach(() => setAuthAdmin(fakeAdmin));

describe('delete this business', () => {
  it('only the owner can see the summary or delete', async () => {
    for (const t of [otherAdmin, workerToken]) {
      expect((await request(app).get('/api/admin/business-deletion').set(as(t))).status).toBe(403);
      expect((await request(app).post('/api/admin/delete-business').set(as(t)).send({ confirm: 'Doomed Diner' })).status).toBe(403);
    }
    // The demo business's admin isn't its owner here either way: it can't delete this business.
    const demo = await demoToken('supervisor');
    expect((await request(app).post('/api/admin/delete-business').set(as(demo)).send({ confirm: 'Doomed Diner' })).status).not.toBe(200);
  });

  it('shows what will be removed', async () => {
    const s = (await request(app).get('/api/admin/business-deletion').set(as(owner))).body;
    expect(s).toMatchObject({ businessName: 'Doomed  Diner', admins: 2, workers: 1, shifts: 1, timePunches: 1, timeOff: 1 });
  });

  it('refuses without the business name, and changes nothing', async () => {
    const before = await rowsFor(orgId);
    for (const confirm of ['', 'yes', 'Doomed', 'DELETE ALL DATA']) {
      expect((await request(app).post('/api/admin/delete-business').set(as(owner)).send({ confirm })).status).toBe(400);
    }
    expect((await request(app).post('/api/admin/delete-business').set(as(owner)).send({})).status).toBe(400);
    expect(await rowsFor(orgId)).toBe(before);
  });

  it('leaves the business whole if a sign-in cannot be removed, so it can be tried again', async () => {
    const before = await rowsFor(orgId);
    setAuthAdmin({
      ...fakeAdmin,
      inviteUser: fakeAdmin.inviteUser.bind(fakeAdmin),
      sendPasswordReset: fakeAdmin.sendPasswordReset.bind(fakeAdmin),
      getUser: fakeAdmin.getUser.bind(fakeAdmin),
      listUsers: fakeAdmin.listUsers.bind(fakeAdmin),
      deleteUser: async () => {
        throw new AuthAdminError("Couldn't delete the sign-in: Supabase is down", 'FAILED');
      },
    });
    const res = await request(app).post('/api/admin/delete-business').set(as(owner)).send({ confirm: 'Doomed Diner' });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await rowsFor(orgId)).toBe(before);
  });

  it('removes every sign-in and every record of the business, and nothing else', async () => {
    const demoBefore = await rowsFor('org_demo');
    // The name is matched ignoring case and extra spaces.
    const res = await request(app).post('/api/admin/delete-business').set(as(owner)).send({ confirm: '  doomed diner ' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: true });

    expect(await rowsFor(orgId)).toBe(0);
    expect(fakeAdmin.deleted).toEqual(expect.arrayContaining(['doomed-owner', adminAuthId, workerAuthId]));
    // Everyone is locked out at once.
    expect((await request(app).get('/api/workers').set(as(owner))).status).not.toBe(200);
    expect((await request(app).get('/api/workers').set(as(otherAdmin))).status).not.toBe(200);
    expect((await request(app).get('/api/me/shifts').query({ from: '2031-03-01T00:00:00Z', to: '2031-03-09T00:00:00Z' }).set(as(workerToken))).status).not.toBe(200);
    // The demo business is untouched.
    expect(await rowsFor('org_demo')).toBe(demoBefore);
  });
});
