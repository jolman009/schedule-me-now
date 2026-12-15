/**
 * Clock in / out from the worker app (Stratos Workforce).
 * Uses its own business so the Demo Business schedule other tests rely on is untouched.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { TimePunch } from '@prisma/client';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { toSessions } from '../src/routes/clock';
import { demoToken, fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const HOUR = 3_600_000;

let owner = '';
let worker = '';
let other = '';
let orgId = '';
const ids = { worker: '', otherWorker: '', shift: '', assignment: '', otherAssignment: '' };
let shiftBefore: { startUtc: Date; endUtc: Date } | null = null;

beforeAll(async () => {
  fakeAdmin.addUser('clock-owner', 'owner@clock.example', true);
  owner = await tokenFor('clock-owner', 'owner@clock.example');
  const created = await request(app)
    .post('/api/auth/onboarding')
    .set(as(owner))
    .send({ businessName: 'Clock Cafe', yourName: 'Olive Owner', timezone: 'America/Chicago' });
  expect(created.status).toBe(201);
  orgId = created.body.user.organizationId;

  // Two workers with sign-ins, and one shift for each that's running right now.
  const mk = async (key: string, name: string) => {
    const w = await prisma.worker.create({ data: { organizationId: orgId, name, email: `${key}@clock.example` } });
    await prisma.user.create({ data: { organizationId: orgId, authUserId: `clock-${key}`, email: `${key}@clock.example`, name, role: 'WORKER', workerId: w.id } });
    fakeAdmin.addUser(`clock-${key}`, `${key}@clock.example`, true);
    return w;
  };
  const w1 = await mk('wally', 'Wally Worker');
  const w2 = await mk('xena', 'Xena Other');
  ids.worker = w1.id;
  ids.otherWorker = w2.id;
  worker = await tokenFor('clock-wally', 'wally@clock.example');
  other = await tokenFor('clock-xena', 'xena@clock.example');

  const now = Date.now();
  const shift = await prisma.shift.create({
    data: {
      organizationId: orgId,
      name: 'Morning',
      weekStart: '2026-01-04',
      localDate: '2026-01-04',
      startUtc: new Date(now - 10 * 60_000), // started 10 minutes ago
      endUtc: new Date(now + 8 * HOUR),
    },
  });
  ids.shift = shift.id;
  shiftBefore = { startUtc: shift.startUtc, endUtc: shift.endUtc };
  ids.assignment = (await prisma.assignment.create({ data: { organizationId: orgId, shiftId: shift.id, workerId: w1.id } })).id;
  ids.otherAssignment = (await prisma.assignment.create({ data: { organizationId: orgId, shiftId: shift.id, workerId: w2.id } })).id;
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
});

describe('worker clock', () => {
  it('needs a worker profile', async () => {
    const res = await request(app).get('/api/me/clock').set(as(owner));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NO_WORKER');
    expect((await request(app).get('/api/me/clock')).status).toBe(401);
  });

  it('clocks in to the running shift, takes a break, and clocks out', async () => {
    let res = await request(app).get('/api/me/clock').set(as(worker));
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('OFF');

    // Can't start a break or clock out before clocking in.
    expect((await request(app).post('/api/me/clock').set(as(worker)).send({ type: 'BREAK_START' })).status).toBe(409);
    expect((await request(app).post('/api/me/clock').set(as(worker)).send({ type: 'CLOCK_OUT' })).status).toBe(409);
    expect((await request(app).post('/api/me/clock').set(as(worker)).send({ type: 'NAP' })).status).toBe(400);

    res = await request(app).post('/api/me/clock').set(as(worker)).send({ type: 'CLOCK_IN' });
    expect(res.status).toBe(201);
    expect(res.body.state).toBe('WORKING');
    expect(res.body.shift).toMatchObject({ assignmentId: ids.assignment, name: 'Morning' });

    expect((await request(app).post('/api/me/clock').set(as(worker)).send({ type: 'CLOCK_IN' })).status).toBe(409);

    res = await request(app).post('/api/me/clock').set(as(worker)).send({ type: 'BREAK_START' });
    expect(res.body.state).toBe('ON_BREAK');

    // Clocking out during a break ends the break too.
    res = await request(app).post('/api/me/clock').set(as(worker)).send({ type: 'CLOCK_OUT' });
    expect(res.status).toBe(201);
    expect(res.body.state).toBe('OFF');

    const punches = await prisma.timePunch.findMany({ where: { workerId: ids.worker }, orderBy: [{ atUtc: 'asc' }, { createdAt: 'asc' }] });
    expect(punches.map((p) => p.type)).toEqual(['CLOCK_IN', 'BREAK_START', 'BREAK_END', 'CLOCK_OUT']);
    expect(punches.every((p) => p.assignmentId === ids.assignment && p.organizationId === orgId)).toBe(true);
  });

  it('never moves the shift or changes the assignment', async () => {
    const shift = await prisma.shift.findUniqueOrThrow({ where: { id: ids.shift } });
    expect(shift.startUtc).toEqual(shiftBefore!.startUtc);
    expect(shift.endUtc).toEqual(shiftBefore!.endUtc);
    expect(await prisma.shift.count({ where: { organizationId: orgId, name: 'Morning' } })).toBe(1);
    const a = await prisma.assignment.findUniqueOrThrow({ where: { id: ids.assignment } });
    expect(a.actualStartUtc).toBeNull();
    expect(a.actualEndUtc).toBeNull();
    expect(a.status).toBe('ASSIGNED');
  });

  it('refuses someone else’s shift, and a double tap only clocks in once', async () => {
    const res = await request(app).post('/api/me/clock').set(as(worker)).send({ type: 'CLOCK_IN', assignmentId: ids.otherAssignment });
    expect(res.status).toBe(404);

    const taps = await Promise.all([1, 2, 3].map(() => request(app).post('/api/me/clock').set(as(other)).send({ type: 'CLOCK_IN' })));
    expect(taps.filter((r) => r.status === 201)).toHaveLength(1);
    expect(taps.filter((r) => r.status === 409)).toHaveLength(2);
    expect(await prisma.timePunch.count({ where: { workerId: ids.otherWorker, type: 'CLOCK_IN' } })).toBe(1);
  });

  it('shows my own history', async () => {
    const range = { from: new Date(Date.now() - HOUR).toISOString(), to: new Date(Date.now() + HOUR).toISOString() };
    const res = await request(app).get('/api/me/clock/history').query(range).set(as(worker));
    expect(res.status).toBe(200);
    expect(res.body.sessions).toHaveLength(1);
    expect(res.body.sessions[0].worker.name).toBe('Wally Worker');
  });

  it('gives each session an id, its breaks and its shift, for the app’s detail screen', async () => {
    const range = { from: new Date(Date.now() - HOUR).toISOString(), to: new Date(Date.now() + HOUR).toISOString() };
    const res = await request(app).get('/api/me/clock/history').query(range).set(as(worker));
    const [s] = res.body.sessions;
    const clockIn = await prisma.timePunch.findFirstOrThrow({ where: { workerId: ids.worker, type: 'CLOCK_IN' } });
    expect(s.id).toBe(clockIn.id);
    expect(s.breaks).toHaveLength(1);
    expect(s.breaks[0].endAt).not.toBeNull();
    expect(s.breaks[0].minutes).toBeGreaterThanOrEqual(0);
    expect(s.shift).toMatchObject({ name: 'Morning' });
    expect(s.punches.map((p: { type: string }) => p.type)).toEqual(['CLOCK_IN', 'BREAK_START', 'BREAK_END', 'CLOCK_OUT']);
  });
});

describe('admin time punches report', () => {
  const range = () => ({ from: new Date(Date.now() - HOUR).toISOString(), to: new Date(Date.now() + HOUR).toISOString() });

  it('lists each session with its shift and how late the clock-in was', async () => {
    const res = await request(app).get('/api/punches').query(range()).set(as(owner));
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.sessions.map((s: { worker: { name: string } }) => [s.worker.name, s]));
    expect(byName['Wally Worker']).toMatchObject({ open: false, shift: { name: 'Morning' } });
    expect(byName['Wally Worker'].lateMinutes).toBeGreaterThanOrEqual(9);
    expect(byName['Xena Other']).toMatchObject({ open: true, onBreak: false });
  });

  it('is admins only, and only shows your own business', async () => {
    expect((await request(app).get('/api/punches').query(range()).set(as(worker))).status).toBe(403);
    const demo = await request(app).get('/api/punches').query(range()).set(as(await demoToken('supervisor')));
    expect(demo.status).toBe(200);
    expect(demo.body.sessions.some((s: { worker: { name: string } }) => /Wally|Xena/.test(s.worker.name))).toBe(false);
    expect((await request(app).get('/api/punches').query({ from: '2026-01-01', to: '2026-06-01' }).set(as(owner))).status).toBe(400);
  });
});

describe('session totals', () => {
  const p = (type: string, minute: number): TimePunch => ({
    id: `${type}-${minute}`,
    organizationId: 'o',
    workerId: 'w',
    assignmentId: null,
    type,
    atUtc: new Date(Date.UTC(2026, 0, 1, 8, minute)),
    source: 'WORKER_APP',
    createdAt: new Date(),
  });

  it('subtracts breaks from worked time and keeps an open session running', () => {
    const [done, open] = toSessions(
      [p('CLOCK_IN', 0), p('BREAK_START', 30), p('BREAK_END', 45), p('CLOCK_OUT', 60), p('CLOCK_IN', 100), p('BREAK_START', 110)],
      new Date(Date.UTC(2026, 0, 1, 8, 120)),
    );
    expect(done).toMatchObject({ workedSeconds: 45 * 60, breakSeconds: 15 * 60 });
    expect(open.clockOutAt).toBeNull();
    expect(open).toMatchObject({ workedSeconds: 10 * 60, breakSeconds: 10 * 60 });
  });

  it('lists each break, with a running one left open', () => {
    const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 8, m));
    const [done, open] = toSessions(
      [p('CLOCK_IN', 0), p('BREAK_START', 30), p('BREAK_END', 45), p('BREAK_START', 50), p('BREAK_END', 55), p('CLOCK_OUT', 60), p('CLOCK_IN', 100), p('BREAK_START', 110)],
      at(120),
    );
    expect(done.breaks).toEqual([
      { start: at(30), end: at(45) },
      { start: at(50), end: at(55) },
    ]);
    expect(open.breaks).toEqual([{ start: at(110), end: null }]);
  });
});
