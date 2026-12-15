/**
 * Worker self-service from the Stratos Workforce app: time-off requests (and the admin's
 * approve/deny), in-app alerts, and the worker's own profile.
 * Uses its own business so the Demo Business schedule other tests rely on is untouched.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { addDays } from '@shift/core';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { loadWorkers, toProfile } from '../src/schedule';
import { demoToken, fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const TZ = 'America/Chicago';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });

let owner = '';
let worker = '';
let other = '';
let demoWorker = '';
let orgId = '';
const ids = { worker: '', otherWorker: '', request: '', shift: '' };

beforeAll(async () => {
  fakeAdmin.addUser('self-owner', 'owner@self.example', true);
  owner = await tokenFor('self-owner', 'owner@self.example');
  const created = await request(app)
    .post('/api/auth/onboarding')
    .set(as(owner))
    .send({ businessName: 'Self Serve Shop', yourName: 'Opal Owner', timezone: TZ });
  expect(created.status).toBe(201);
  orgId = created.body.user.organizationId;

  const mk = async (key: string, name: string) => {
    const w = await prisma.worker.create({ data: { organizationId: orgId, name, email: `${key}@self.example`, phone: '555-0100' } });
    await prisma.user.create({ data: { organizationId: orgId, authUserId: `self-${key}`, email: `${key}@self.example`, name, role: 'WORKER', workerId: w.id } });
    fakeAdmin.addUser(`self-${key}`, `${key}@self.example`, true);
    return w;
  };
  ids.worker = (await mk('wren', 'Wren Worker')).id;
  ids.otherWorker = (await mk('yuri', 'Yuri Other')).id;
  worker = await tokenFor('self-wren', 'wren@self.example');
  other = await tokenFor('self-yuri', 'yuri@self.example');
  demoWorker = await demoToken('ben');

  // Wren works a shift 10 days from now, inside the time off asked for below.
  const day = addDays(today(), 10, TZ);
  const start = new Date(`${day}T15:00:00Z`);
  const shift = await prisma.shift.create({
    data: { organizationId: orgId, name: 'Day', weekStart: day, localDate: day, startUtc: start, endUtc: new Date(start.getTime() + 8 * 3_600_000) },
  });
  ids.shift = shift.id;
  await prisma.assignment.create({ data: { organizationId: orgId, shiftId: shift.id, workerId: ids.worker } });
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
});

describe('time-off requests', () => {
  it('needs a signed-in worker', async () => {
    expect((await request(app).get('/api/me/time-off')).status).toBe(401);
    const res = await request(app).get('/api/me/time-off').set(as(owner));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NO_WORKER');
  });

  it('validates the request', async () => {
    const bad = async (body: object) => (await request(app).post('/api/me/time-off').set(as(worker)).send(body)).status;
    expect(await bad({ type: 'VACATION', startDate: '2026-13-01', endDate: '2026-13-02' })).toBe(400);
    expect(await bad({ type: 'VACATION', startDate: '2027-02-30', endDate: '2027-03-01' })).toBe(400);
    expect(await bad({ type: 'NAP', startDate: today(), endDate: today() })).toBe(400);
    expect(await bad({ type: 'VACATION', startDate: addDays(today(), 5, TZ), endDate: addDays(today(), 4, TZ) })).toBe(400);
    expect(await bad({ type: 'VACATION', startDate: addDays(today(), -60, TZ), endDate: addDays(today(), -59, TZ) })).toBe(422);
    expect(await bad({ type: 'VACATION', startDate: addDays(today(), 1, TZ), endDate: addDays(today(), 90, TZ) })).toBe(422);
  });

  it('is pending, tells admins, and does not block scheduling until approved', async () => {
    const res = await request(app)
      .post('/api/me/time-off')
      .set(as(worker))
      .send({ type: 'VACATION', startDate: addDays(today(), 9, TZ), endDate: addDays(today(), 11, TZ), notes: 'Family trip' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('PENDING');
    expect(res.body.startDate).toBe(addDays(today(), 9, TZ));
    expect(res.body.notes).toBe('Family trip');
    ids.request = res.body.id;

    const emails = await prisma.notification.findMany({ where: { organizationId: orgId, kind: 'TIME_OFF' } });
    expect(emails.map((e) => e.recipient)).toContain('owner@self.example');

    // Pending time off isn't used by the scheduler, and admins don't see it on the worker.
    const org = { organizationId: orgId, tz: TZ } as Parameters<typeof loadWorkers>[0];
    const wren = (await loadWorkers(org)).find((w) => w.id === ids.worker)!;
    expect(toProfile(wren).timeOff).toHaveLength(0);
    const list = await request(app).get('/api/workers').set(as(owner));
    expect(list.body.find((w: { id: string }) => w.id === ids.worker).timeOff).toHaveLength(0);
  });

  it('refuses an overlapping request', async () => {
    const res = await request(app)
      .post('/api/me/time-off')
      .set(as(worker))
      .send({ type: 'SICK', startDate: addDays(today(), 11, TZ), endDate: addDays(today(), 12, TZ) });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('OVERLAP');
  });

  it('lists only my own requests', async () => {
    const mine = await request(app).get('/api/me/time-off').set(as(worker));
    expect(mine.body.requests.map((r: { id: string }) => r.id)).toEqual([ids.request]);
    const theirs = await request(app).get('/api/me/time-off').set(as(other));
    expect(theirs.body.requests).toHaveLength(0);
    // Another worker (or another business) can't cancel it.
    expect((await request(app).post(`/api/me/time-off/${ids.request}/cancel`).set(as(other))).status).toBe(404);
    expect((await request(app).post(`/api/me/time-off/${ids.request}/cancel`).set(as(demoWorker))).status).toBe(404);
  });

  it('shows admins pending requests with the shifts they overlap; workers cannot decide', async () => {
    expect((await request(app).get('/api/time-off').set(as(worker))).status).toBe(403);
    expect((await request(app).post(`/api/time-off/${ids.request}/approve`).set(as(worker))).status).toBe(403);
    // The Demo Business admin can't see or decide another business's requests.
    const demoAdmin = await demoToken('supervisor');
    expect((await request(app).get('/api/time-off').set(as(demoAdmin))).body.requests.map((r: { id: string }) => r.id)).not.toContain(ids.request);
    expect((await request(app).post(`/api/time-off/${ids.request}/approve`).set(as(demoAdmin))).status).toBe(404);

    const res = await request(app).get('/api/time-off').query({ status: 'PENDING' }).set(as(owner));
    expect(res.status).toBe(200);
    expect(res.body.pending).toBe(1);
    const r = res.body.requests[0];
    expect(r.worker.name).toBe('Wren Worker');
    expect(r.conflicts.map((c: { id: string }) => c.id)).toEqual([ids.shift]);
  });

  it('approving blocks scheduling and alerts the worker', async () => {
    const res = await request(app).post(`/api/time-off/${ids.request}/approve`).set(as(owner)).send({ note: 'Enjoy!' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('APPROVED');
    expect(res.body.decidedBy).toBe('Opal Owner');

    const again = await request(app).post(`/api/time-off/${ids.request}/deny`).set(as(owner));
    expect(again.status).toBe(409);

    const org = { organizationId: orgId, tz: TZ } as Parameters<typeof loadWorkers>[0];
    const wren = (await loadWorkers(org)).find((w) => w.id === ids.worker)!;
    expect(toProfile(wren).timeOff).toHaveLength(1);

    const alerts = await request(app).get('/api/me/alerts').set(as(worker));
    expect(alerts.body.unread).toBe(1);
    expect(alerts.body.alerts[0]).toMatchObject({ kind: 'TIME_OFF_APPROVED', timeOffId: ids.request, read: false });
    expect(alerts.body.alerts[0].body).toContain('Enjoy!');

    const mine = await request(app).get('/api/me/time-off').set(as(worker));
    expect(mine.body.requests[0]).toMatchObject({ status: 'APPROVED', decidedBy: 'Opal Owner', decisionNote: 'Enjoy!', cancelledAt: null });
    expect(mine.body.requests[0].decidedAt).toBeTruthy();
    // Approving doesn't take the worker off their shift, so the app shows it with the request.
    expect(mine.body.requests[0].shifts.map((s: { id: string }) => s.id)).toEqual([ids.shift]);
  });

  it('a worker can cancel approved time off that has not started, and admins hear about it', async () => {
    const res = await request(app).post(`/api/me/time-off/${ids.request}/cancel`).set(as(worker));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('CANCELLED');
    expect(res.body.cancelledAt).toBeTruthy();
    expect((await request(app).post(`/api/me/time-off/${ids.request}/cancel`).set(as(worker))).status).toBe(409);
    // Cancelled time off no longer lists the shifts during it.
    const mine = await request(app).get('/api/me/time-off').set(as(worker));
    expect(mine.body.requests.find((r: { id: string }) => r.id === ids.request).shifts).toEqual([]);
    const emails = await prisma.notification.findMany({ where: { organizationId: orgId, kind: 'TIME_OFF', subject: { startsWith: 'Time off cancelled' } } });
    expect(emails.length).toBeGreaterThan(0);
  });

  it('denying keeps the record and alerts the worker', async () => {
    const created = await request(app)
      .post('/api/me/time-off')
      .set(as(worker))
      .send({ type: 'PERSONAL', startDate: addDays(today(), 20, TZ), endDate: addDays(today(), 20, TZ) });
    expect(created.status).toBe(201);
    const res = await request(app).post(`/api/time-off/${created.body.id}/deny`).set(as(owner)).send({ note: 'Short staffed' });
    expect(res.body.status).toBe('DENIED');
    const alerts = await request(app).get('/api/me/alerts').set(as(worker));
    expect(alerts.body.alerts[0].kind).toBe('TIME_OFF_DENIED');
    // A denied request doesn't stop asking again for the same day.
    const retry = await request(app)
      .post('/api/me/time-off')
      .set(as(worker))
      .send({ type: 'PERSONAL', startDate: addDays(today(), 20, TZ), endDate: addDays(today(), 20, TZ) });
    expect(retry.status).toBe(201);
  });

  it('admin-added time off still works and shows in the app as approved', async () => {
    const start = new Date(`${addDays(today(), 40, TZ)}T05:00:00Z`);
    const res = await request(app)
      .post(`/api/workers/${ids.otherWorker}/timeoff`)
      .set(as(owner))
      .send({ startUtc: start, endUtc: new Date(start.getTime() + 86_400_000), reason: 'Jury duty' });
    expect(res.status).toBe(201);
    const mine = await request(app).get('/api/me/time-off').set(as(other));
    expect(mine.body.requests[0]).toMatchObject({ status: 'APPROVED', source: 'ADMIN', notes: 'Jury duty' });
    // It's not a request, so it stays off the admin's request list.
    const list = await request(app).get('/api/time-off').set(as(owner));
    expect(list.body.requests.map((r: { id: string }) => r.id)).not.toContain(res.body.id);
  });
});

describe('alerts', () => {
  it('schedule changes land in the worker’s inbox', async () => {
    const shift = await request(app)
      .post('/api/shifts')
      .set(as(owner))
      .send({ name: 'Evening', startUtc: new Date(Date.now() + 30 * 86_400_000), endUtc: new Date(Date.now() + 30 * 86_400_000 + 4 * 3_600_000) });
    expect(shift.status).toBe(201);
    const assign = await request(app).post(`/api/shifts/${shift.body.id}/assignments`).set(as(owner)).send({ workerId: ids.otherWorker });
    expect(assign.status).toBe(201);
    const alerts = await request(app).get('/api/me/alerts').set(as(other));
    expect(alerts.body.alerts[0]).toMatchObject({ kind: 'ASSIGNED', title: 'You have been scheduled', shiftId: shift.body.id, read: false });
  });

  it('marks one or all as read, only for my own alerts', async () => {
    const before = await request(app).get('/api/me/alerts').set(as(worker));
    expect(before.body.unread).toBeGreaterThan(0);
    const first = before.body.alerts[0];
    expect((await request(app).post(`/api/me/alerts/${first.id}/read`).set(as(other))).status).toBe(404);
    const one = await request(app).post(`/api/me/alerts/${first.id}/read`).set(as(worker));
    expect(one.body.read).toBe(true);
    const unreadAgain = await request(app).post(`/api/me/alerts/${first.id}/read`).set(as(worker)).send({ read: false });
    expect(unreadAgain.body.read).toBe(false);
    await request(app).post('/api/me/alerts/read-all').set(as(worker));
    expect((await request(app).get('/api/me/alerts').set(as(worker))).body.unread).toBe(0);
    // Yuri's alert is untouched.
    expect((await request(app).get('/api/me/alerts').set(as(other))).body.unread).toBe(1);
  });
});

describe('profile', () => {
  it('shows my profile from the admin records', async () => {
    const res = await request(app).get('/api/me/profile').set(as(worker));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Wren Worker', email: 'wren@self.example', phone: '555-0100', organizationName: 'Self Serve Shop', alertsEnabled: true });
    expect((await request(app).get('/api/me/profile').set(as(owner))).status).toBe(403);
  });

  it('updates my phone (seen by admins) but not my name', async () => {
    const res = await request(app).patch('/api/me/profile').set(as(worker)).send({ phone: '+1 (555) 222-3333' });
    expect(res.status).toBe(200);
    expect(res.body.phone).toBe('+1 (555) 222-3333');
    const list = await request(app).get('/api/workers').set(as(owner));
    expect(list.body.find((w: { id: string }) => w.id === ids.worker).phone).toBe('+1 (555) 222-3333');
    expect((await request(app).patch('/api/me/profile').set(as(worker)).send({ name: 'Boss' })).status).toBe(400);
    expect((await request(app).patch('/api/me/profile').set(as(worker)).send({ phone: '<script>' })).status).toBe(400);
  });

  it('with notifications off, new alerts arrive already read', async () => {
    const off = await request(app).patch('/api/me/profile').set(as(worker)).send({ alertsEnabled: false });
    expect(off.body.alertsEnabled).toBe(false);
    const created = await request(app)
      .post('/api/me/time-off')
      .set(as(worker))
      .send({ type: 'SICK', startDate: addDays(today(), 50, TZ), endDate: addDays(today(), 50, TZ) });
    await request(app).post(`/api/time-off/${created.body.id}/approve`).set(as(owner));
    const alerts = await request(app).get('/api/me/alerts').set(as(worker));
    expect(alerts.body.alerts[0]).toMatchObject({ kind: 'TIME_OFF_APPROVED', read: true });
    expect(alerts.body.unread).toBe(0);
    await request(app).patch('/api/me/profile').set(as(worker)).send({ alertsEnabled: true });
  });
});
