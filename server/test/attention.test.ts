/**
 * Needs attention (GET /api/attention): everything waiting for an admin, in one list.
 * Uses its own business so other tests' data is untouched.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { looksForgotten } from '@shift/core';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let owner = '';
let worker = '';
let orgId = '';
let otherOrgId = '';
const ids = { ann: '', bob: '', timeOff: '', pickup: '', swapWaiting: '', forgot: '', stillWorking: '', openShift: '', fullShift: '', farShift: '' };

beforeAll(async () => {
  fakeAdmin.addUser('att-owner', 'owner@attention.example', true);
  owner = await tokenFor('att-owner', 'owner@attention.example');
  const created = await request(app)
    .post('/api/auth/onboarding')
    .set(as(owner))
    .send({ businessName: 'Attention Diner', yourName: 'Ada Admin', timezone: 'America/Chicago' });
  expect(created.status).toBe(201);
  orgId = created.body.user.organizationId;

  const mk = (name: string) => prisma.worker.create({ data: { organizationId: orgId, name } });
  const ann = await mk('Ann Able');
  const bob = await mk('Bob Baker');
  ids.ann = ann.id;
  ids.bob = bob.id;
  await prisma.user.create({ data: { organizationId: orgId, authUserId: 'att-ann', email: 'ann@attention.example', name: ann.name, role: 'WORKER', workerId: ann.id } });
  fakeAdmin.addUser('att-ann', 'ann@attention.example', true);
  worker = await tokenFor('att-ann', 'ann@attention.example');

  const now = Date.now();
  const shift = (name: string, startIn: number, hours: number, headcount = 1) =>
    prisma.shift.create({
      data: { organizationId: orgId, name, weekStart: '2026-01-04', localDate: '2026-01-04', startUtc: new Date(now + startIn), endUtc: new Date(now + startIn + hours * HOUR), headcount },
    });

  // Time off: one waiting, one already decided (not listed), one admin-added (not listed).
  ids.timeOff = (
    await prisma.timeOff.create({
      data: { organizationId: orgId, workerId: ann.id, startUtc: new Date(now + 3 * DAY), endUtc: new Date(now + 4 * DAY), startDate: '2026-02-01', endDate: '2026-02-01', status: 'PENDING', source: 'WORKER_APP', type: 'VACATION' },
    })
  ).id;
  await prisma.timeOff.create({ data: { organizationId: orgId, workerId: ann.id, startUtc: new Date(now + 5 * DAY), endUtc: new Date(now + 6 * DAY), status: 'DENIED', source: 'WORKER_APP' } });
  await prisma.timeOff.create({ data: { organizationId: orgId, workerId: bob.id, startUtc: new Date(now + 5 * DAY), endUtc: new Date(now + 6 * DAY), status: 'APPROVED', source: 'ADMIN' } });

  // Shifts: one open (2 spots, 1 filled) in 2 days, one full, one open but 10 days out (not listed).
  const open = await shift('Open lunch', 2 * DAY, 6, 2);
  ids.openShift = open.id;
  await prisma.assignment.create({ data: { organizationId: orgId, shiftId: open.id, workerId: bob.id } });
  const full = await shift('Full dinner', 1 * DAY, 6, 1);
  ids.fullShift = full.id;
  const bobFull = await prisma.assignment.create({ data: { organizationId: orgId, shiftId: full.id, workerId: bob.id } });
  ids.farShift = (await shift('Far away', 10 * DAY, 6)).id;
  const annLater = await shift('Ann later', 3 * DAY + 2 * HOUR, 4);
  const annOwn = await prisma.assignment.create({ data: { organizationId: orgId, shiftId: annLater.id, workerId: ann.id } });

  // Shift requests: a pickup waiting for the admin, and a swap still waiting for the coworker (not listed).
  ids.pickup = (await prisma.shiftRequest.create({ data: { organizationId: orgId, type: 'PICKUP', status: 'PENDING', requesterId: ann.id, shiftId: open.id } })).id;
  ids.swapWaiting = (
    await prisma.shiftRequest.create({
      data: { organizationId: orgId, type: 'SWAP', status: 'WAITING_FOR_COWORKER', requesterId: ann.id, shiftId: full.id, assignmentId: annOwn.id, targetAssignmentId: bobFull.id, targetWorkerId: bob.id },
    })
  ).id;

  // Clock-ins: Bob forgot to clock out of a shift that ended 3 hours ago; Ann is clocked in to a running shift.
  const ended = await shift('Ended breakfast', -9 * HOUR, 6);
  const bobEnded = await prisma.assignment.create({ data: { organizationId: orgId, shiftId: ended.id, workerId: bob.id } });
  ids.forgot = (await prisma.timePunch.create({ data: { organizationId: orgId, workerId: bob.id, assignmentId: bobEnded.id, type: 'CLOCK_IN', atUtc: new Date(now - 9 * HOUR) } })).id;
  const running = await shift('Running', -1 * HOUR, 8);
  const annRunning = await prisma.assignment.create({ data: { organizationId: orgId, shiftId: running.id, workerId: ann.id } });
  ids.stillWorking = (await prisma.timePunch.create({ data: { organizationId: orgId, workerId: ann.id, assignmentId: annRunning.id, type: 'CLOCK_IN', atUtc: new Date(now - 1 * HOUR) } })).id;

  // Another business's pending request must never show up.
  const other = await prisma.organization.create({ data: { name: 'Elsewhere', timezone: 'America/Chicago' } });
  otherOrgId = other.id;
  const stranger = await prisma.worker.create({ data: { organizationId: other.id, name: 'Stranger' } });
  await prisma.timeOff.create({ data: { organizationId: other.id, workerId: stranger.id, startUtc: new Date(now + DAY), endUtc: new Date(now + 2 * DAY), status: 'PENDING', source: 'WORKER_APP' } });
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: [orgId, otherOrgId] } } }).catch(() => {});
});

describe('needs attention', () => {
  it('lists everything waiting for an admin, and nothing else', async () => {
    const res = await request(app).get('/api/attention').set(as(owner));
    expect(res.status).toBe(200);
    const b = res.body;

    expect(b.timeOff.map((t: { id: string }) => t.id)).toEqual([ids.timeOff]);
    expect(b.timeOff[0]).toMatchObject({ worker: { name: 'Ann Able' }, type: 'VACATION', startDate: '2026-02-01', conflicts: 1 });

    expect(b.shiftRequests.map((r: { id: string }) => r.id)).toEqual([ids.pickup]);
    expect(b.shiftRequests[0]).toMatchObject({ type: 'PICKUP', requester: { name: 'Ann Able' }, shift: { name: 'Open lunch' } });

    expect(b.clockOuts.map((s: { id: string }) => s.id)).toEqual([ids.forgot]);
    expect(b.clockOuts[0]).toMatchObject({ worker: { name: 'Bob Baker' }, shift: { name: 'Ended breakfast' }, breaks: [] });

    const open = b.openShifts.map((s: { id: string }) => s.id);
    expect(open).toContain(ids.openShift);
    expect(open).not.toContain(ids.fullShift);
    expect(open).not.toContain(ids.farShift);
    expect(b.openShifts.find((s: { id: string }) => s.id === ids.openShift)).toMatchObject({ headcount: 2, filled: 1, pickupRequests: 1 });

    // The badge counts what only an admin can settle; open shifts have their own count.
    expect(b.count).toBe(3);
    expect(b.counts).toEqual({ timeOff: 1, shiftRequests: 1, clockOuts: 1, openShifts: b.openShifts.length });
  });

  it('drops an item once it is decided', async () => {
    const denied = await request(app).post(`/api/time-off/${ids.timeOff}/deny`).set(as(owner)).send({ note: 'Busy week' });
    expect(denied.status).toBe(200);
    const res = await request(app).get('/api/attention').set(as(owner));
    expect(res.body.timeOff).toEqual([]);
    expect(res.body.count).toBe(2);
  });

  it('is for admins only', async () => {
    expect((await request(app).get('/api/attention')).status).toBe(401);
    expect((await request(app).get('/api/attention').set(as(worker))).status).toBe(403);
  });
});

describe('forgotten clock-out rule', () => {
  const now = Date.parse('2026-03-01T12:00:00Z');
  it('flags a clock-in an hour past its shift, or 14 hours with no shift', () => {
    const shift = (endUtc: string) => ({ endUtc });
    expect(looksForgotten({ open: true, clockInAt: '2026-03-01T02:00:00Z', shift: shift('2026-03-01T10:30:00Z') }, now)).toBe(true);
    expect(looksForgotten({ open: true, clockInAt: '2026-03-01T02:00:00Z', shift: shift('2026-03-01T11:30:00Z') }, now)).toBe(false);
    expect(looksForgotten({ open: false, clockInAt: '2026-03-01T02:00:00Z', shift: shift('2026-03-01T08:00:00Z') }, now)).toBe(false);
    expect(looksForgotten({ open: true, clockInAt: new Date('2026-02-28T21:00:00Z'), shift: null }, now)).toBe(true);
    expect(looksForgotten({ open: true, clockInAt: new Date('2026-03-01T00:00:00Z'), shift: null }, now)).toBe(false);
  });
});
