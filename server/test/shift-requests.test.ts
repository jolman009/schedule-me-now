/**
 * Shift actions from the worker app: picking up open shifts, swapping with a coworker
 * (coworker accepts, then an admin approves), and calling out.
 * Uses its own business so the Demo Business schedule other tests rely on is untouched.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { addDays } from '@shift/core';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { demoToken, fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const TZ = 'America/Chicago';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });

const tok = { owner: '', ana: '', bo: '', cy: '', demo: '' };
const w = { ana: '', bo: '', cy: '' };
const s = { anaShift: '', boShift: '', open: '', cyShift: '', clash: '' };
const asg = { ana: '', bo: '', cy: '' };
let orgId = '';
let pickupAna = '';
let pickupBo = '';
let swap = '';

const alertsOf = (workerId: string) => prisma.alert.findMany({ where: { workerId }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
  fakeAdmin.addUser('sr-owner', 'owner@swap.example', true);
  tok.owner = await tokenFor('sr-owner', 'owner@swap.example');
  const created = await request(app)
    .post('/api/auth/onboarding')
    .set(as(tok.owner))
    .send({ businessName: 'Swap Shop', yourName: 'Olive Owner', timezone: TZ });
  expect(created.status).toBe(201);
  orgId = created.body.user.organizationId;

  const mk = async (key: 'ana' | 'bo' | 'cy', name: string) => {
    const worker = await prisma.worker.create({ data: { organizationId: orgId, name, email: `${key}@swap.example` } });
    await prisma.user.create({ data: { organizationId: orgId, authUserId: `sr-${key}`, email: `${key}@swap.example`, name, role: 'WORKER', workerId: worker.id } });
    fakeAdmin.addUser(`sr-${key}`, `${key}@swap.example`, true);
    w[key] = worker.id;
    tok[key] = await tokenFor(`sr-${key}`, `${key}@swap.example`);
  };
  await mk('ana', 'Ana Able');
  await mk('bo', 'Bo Baker');
  await mk('cy', 'Cy Cole');
  tok.demo = await demoToken('ben');

  // 8-hour day shifts on separate days, a few days out.
  const shift = async (daysOut: number, name: string, workerId?: string) => {
    const day = addDays(today(), daysOut, TZ);
    const start = new Date(`${day}T15:00:00Z`);
    const sh = await prisma.shift.create({
      data: { organizationId: orgId, name, weekStart: day, localDate: day, startUtc: start, endUtc: new Date(start.getTime() + 8 * 3_600_000) },
    });
    const a = workerId ? await prisma.assignment.create({ data: { organizationId: orgId, shiftId: sh.id, workerId } }) : null;
    return { shift: sh.id, assignment: a?.id ?? '' };
  };
  const a1 = await shift(3, 'Ana day', w.ana);
  const a2 = await shift(4, 'Bo day', w.bo);
  const a3 = await shift(5, 'Open day');
  const a4 = await shift(6, 'Cy day', w.cy);
  const a5 = await shift(3, 'Clashes with Ana'); // same time as Ana's shift, unfilled
  Object.assign(s, { anaShift: a1.shift, boShift: a2.shift, open: a3.shift, cyShift: a4.shift, clash: a5.shift });
  Object.assign(asg, { ana: a1.assignment, bo: a2.assignment, cy: a4.assignment });
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
});

describe('open shifts and pickups', () => {
  it('needs a signed-in worker', async () => {
    expect((await request(app).get('/api/me/open-shifts')).status).toBe(401);
    const res = await request(app).get('/api/me/open-shifts').set(as(tok.owner));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NO_WORKER');
  });

  it('lists shifts that still need people, not full ones', async () => {
    const res = await request(app).get('/api/me/open-shifts').set(as(tok.ana));
    expect(res.status).toBe(200);
    const ids = res.body.shifts.map((x: { id: string }) => x.id);
    expect(ids).toContain(s.open);
    expect(ids).not.toContain(s.anaShift);
    expect(ids).not.toContain(s.boShift);
    expect(res.body.shifts.find((x: { id: string }) => x.id === s.open)).toMatchObject({ spotsOpen: 1, myRequestId: null });
  });

  it('a pickup request is pending, tells admins, and can’t be sent twice', async () => {
    const res = await request(app).post('/api/me/shift-requests').set(as(tok.ana)).send({ type: 'PICKUP', shiftId: s.open, note: 'Happy to help' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ type: 'PICKUP', status: 'PENDING', note: 'Happy to help' });
    pickupAna = res.body.id;
    // Nothing changes on the schedule yet.
    expect(await prisma.assignment.count({ where: { shiftId: s.open } })).toBe(0);

    const emails = await prisma.notification.findMany({ where: { organizationId: orgId, subject: { startsWith: 'Pickup request' } } });
    expect(emails.map((e) => e.recipient)).toContain('owner@swap.example');

    const again = await request(app).post('/api/me/shift-requests').set(as(tok.ana)).send({ type: 'PICKUP', shiftId: s.open });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('DUPLICATE');

    const open = await request(app).get('/api/me/open-shifts').set(as(tok.ana));
    expect(open.body.shifts.find((x: { id: string }) => x.id === s.open).myRequestId).toBe(pickupAna);

    const bo = await request(app).post('/api/me/shift-requests').set(as(tok.bo)).send({ type: 'PICKUP', shiftId: s.open });
    expect(bo.status).toBe(201);
    pickupBo = bo.body.id;
  });

  it('refuses a pickup that breaks the scheduling rules (double-booking)', async () => {
    const res = await request(app).post('/api/me/shift-requests').set(as(tok.ana)).send({ type: 'PICKUP', shiftId: s.clash });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('VALIDATION');
  });

  it('only admins see and decide requests', async () => {
    expect((await request(app).get('/api/shift-requests').set(as(tok.ana))).status).toBe(403);
    expect((await request(app).post(`/api/shift-requests/${pickupAna}/approve`).set(as(tok.ana))).status).toBe(403);
    const list = await request(app).get('/api/shift-requests').set(as(tok.owner));
    expect(list.status).toBe(200);
    expect(list.body.pending).toBe(2);
    expect(list.body.requests.find((r: { id: string }) => r.id === pickupAna)).toMatchObject({ type: 'PICKUP', status: 'PENDING', requester: { name: 'Ana Able' }, shift: { id: s.open } });
  });

  it('approving puts the worker on the shift and closes the other pickups for it', async () => {
    const res = await request(app).post(`/api/shift-requests/${pickupAna}/approve`).set(as(tok.owner)).send({ note: 'Thanks!' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('APPROVED');
    expect(res.body.decidedBy).toBe('Olive Owner');
    const onShift = await prisma.assignment.findMany({ where: { shiftId: s.open, status: 'ASSIGNED' } });
    expect(onShift.map((a) => a.workerId)).toEqual([w.ana]);

    expect((await alertsOf(w.ana)).at(-1)).toMatchObject({ kind: 'ASSIGNED' });
    expect((await prisma.shiftRequest.findUnique({ where: { id: pickupBo } }))!.status).toBe('DENIED');
    expect((await alertsOf(w.bo)).at(-1)).toMatchObject({ kind: 'PICKUP_DENIED', title: 'Shift filled' });

    const again = await request(app).post(`/api/shift-requests/${pickupAna}/approve`).set(as(tok.owner));
    expect(again.status).toBe(409);
    const open = await request(app).get('/api/me/open-shifts').set(as(tok.cy));
    expect(open.body.shifts.map((x: { id: string }) => x.id)).not.toContain(s.open);
  });
});

describe('swaps', () => {
  it('lists coworkers’ shifts I could swap for', async () => {
    const res = await request(app).get('/api/me/swap-options').query({ assignmentId: asg.ana }).set(as(tok.ana));
    expect(res.status).toBe(200);
    const ids = res.body.options.map((o: { assignmentId: string }) => o.assignmentId);
    expect(ids).toContain(asg.bo);
    expect(ids).toContain(asg.cy);
    expect(ids).not.toContain(asg.ana);
    // Only my own shift can be offered.
    expect((await request(app).get('/api/me/swap-options').query({ assignmentId: asg.bo }).set(as(tok.ana))).status).toBe(404);
  });

  it('asks the coworker first; admins can’t approve before they accept', async () => {
    const res = await request(app).post('/api/me/shift-requests').set(as(tok.ana)).send({ type: 'SWAP', assignmentId: asg.ana, targetAssignmentId: asg.bo, note: 'Dentist' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ type: 'SWAP', status: 'WAITING_FOR_COWORKER', coworker: { name: 'Bo Baker' }, giveShift: { id: s.anaShift }, shift: { id: s.boShift } });
    swap = res.body.id;
    expect((await alertsOf(w.bo)).at(-1)).toMatchObject({ kind: 'SWAP_REQUEST', title: 'Swap request from Ana Able' });

    const early = await request(app).post(`/api/shift-requests/${swap}/approve`).set(as(tok.owner));
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('BAD_STATE');

    // Only the coworker asked can answer; other businesses can't see it at all.
    expect((await request(app).post(`/api/me/shift-requests/${swap}/accept`).set(as(tok.cy))).status).toBe(404);
    expect((await request(app).post(`/api/me/shift-requests/${swap}/accept`).set(as(tok.ana))).status).toBe(404);
    expect((await request(app).post(`/api/me/shift-requests/${swap}/accept`).set(as(tok.demo))).status).toBe(404);

    const bos = await request(app).get('/api/me/shift-requests').set(as(tok.bo));
    expect(bos.body.requests.find((r: { id: string }) => r.id === swap)).toMatchObject({ direction: 'INCOMING', canRespond: true, canCancel: false });
  });

  it('coworker accepts, then the admin approves and the shifts trade places', async () => {
    const acc = await request(app).post(`/api/me/shift-requests/${swap}/accept`).set(as(tok.bo));
    expect(acc.status).toBe(200);
    expect(acc.body.status).toBe('PENDING');
    expect((await alertsOf(w.ana)).at(-1)).toMatchObject({ kind: 'SWAP_ACCEPTED' });

    const ok = await request(app).post(`/api/shift-requests/${swap}/approve`).set(as(tok.owner));
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('APPROVED');
    expect((await prisma.assignment.findUnique({ where: { id: asg.ana } }))!.workerId).toBe(w.bo);
    expect((await prisma.assignment.findUnique({ where: { id: asg.bo } }))!.workerId).toBe(w.ana);
    expect((await alertsOf(w.ana)).at(-1)).toMatchObject({ kind: 'CHANGED' });
    expect((await alertsOf(w.bo)).at(-1)).toMatchObject({ kind: 'CHANGED' });
  });

  it('a coworker can decline, and the asker can withdraw', async () => {
    // Ana now works Bo's old shift (assignment asg.bo).
    const ask = () => request(app).post('/api/me/shift-requests').set(as(tok.ana)).send({ type: 'SWAP', assignmentId: asg.bo, targetAssignmentId: asg.cy });
    const first = await ask();
    expect(first.status).toBe(201);
    const no = await request(app).post(`/api/me/shift-requests/${first.body.id}/decline`).set(as(tok.cy));
    expect(no.body.status).toBe('DECLINED');
    expect((await alertsOf(w.ana)).at(-1)).toMatchObject({ kind: 'SWAP_DECLINED' });

    const second = await ask();
    expect(second.status).toBe(201);
    const cancel = await request(app).post(`/api/me/shift-requests/${second.body.id}/cancel`).set(as(tok.ana));
    expect(cancel.body.status).toBe('CANCELLED');
    expect((await alertsOf(w.cy)).at(-1)).toMatchObject({ kind: 'SWAP_CANCELLED' });
    expect((await request(app).post(`/api/me/shift-requests/${second.body.id}/cancel`).set(as(tok.ana))).status).toBe(409);
  });
});

describe('call-outs', () => {
  it('needs a reason and my own shift', async () => {
    expect((await request(app).post(`/api/me/assignments/${asg.cy}/callout`).set(as(tok.cy)).send({ reason: '  ' })).status).toBe(400);
    expect((await request(app).post(`/api/me/assignments/${asg.cy}/callout`).set(as(tok.ana)).send({ reason: 'Sick' })).status).toBe(404);
    expect((await request(app).post(`/api/me/assignments/${asg.cy}/callout`).set(as(tok.demo)).send({ reason: 'Sick' })).status).toBe(404);
  });

  it('records it at once, tells admins, closes swaps for that shift, and opens it for pickup', async () => {
    const pending = await request(app).post('/api/me/shift-requests').set(as(tok.ana)).send({ type: 'SWAP', assignmentId: asg.bo, targetAssignmentId: asg.cy });
    expect(pending.status).toBe(201);

    const res = await request(app).post(`/api/me/assignments/${asg.cy}/callout`).set(as(tok.cy)).send({ reason: 'Fever' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'CALLED_OUT', calloutReason: 'Fever', shift: { id: s.cyShift } });
    expect(res.body.replacements).toBeUndefined();

    const emails = await prisma.notification.findMany({ where: { organizationId: orgId, subject: 'OPEN SHIFT: Cy day' } });
    expect(emails.map((e) => e.recipient)).toContain('owner@swap.example');
    expect((await alertsOf(w.cy)).some((a) => a.kind === 'CALLOUT')).toBe(true);
    expect((await prisma.shiftRequest.findUnique({ where: { id: pending.body.id } }))!.status).toBe('CANCELLED');
    expect((await alertsOf(w.ana)).some((a) => a.kind === 'SWAP_CANCELLED')).toBe(true);

    const audit = await prisma.auditLog.findFirst({ where: { organizationId: orgId, action: 'assignment.callout' } });
    expect(audit!.summary).toContain('from the worker app');

    const again = await request(app).post(`/api/me/assignments/${asg.cy}/callout`).set(as(tok.cy)).send({ reason: 'Fever' });
    expect(again.status).toBe(409);

    const open = await request(app).get('/api/me/open-shifts').set(as(tok.bo));
    expect(open.body.shifts.map((x: { id: string }) => x.id)).toContain(s.cyShift);
  });
});
