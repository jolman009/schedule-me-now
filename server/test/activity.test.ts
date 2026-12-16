/**
 * Activity log filters (GET /api/admin/activity) and per-item history (/history).
 * Uses its own business so other tests' data is untouched.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const MIN = 60_000;

let owner = '';
let worker = '';
let rival = '';
let orgId = '';
let rivalOrgId = '';
let ownerUserId = '';
let workerUserId = '';
let timeOffId = '';
let sessionId = '';

type Entry = { id: string; action: string; who: string; summary: string; entityId: string };
const list = (query: Record<string, string> = {}, token = owner) => request(app).get('/api/admin/activity').query(query).set(as(token));

beforeAll(async () => {
  fakeAdmin.addUser('act-owner', 'owner@activity.example', true);
  owner = await tokenFor('act-owner', 'owner@activity.example');
  const created = await request(app).post('/api/auth/onboarding').set(as(owner)).send({ businessName: 'Activity Bakery', yourName: 'Olga Owner', timezone: 'America/Chicago' });
  expect(created.status).toBe(201);
  orgId = created.body.user.organizationId;
  ownerUserId = created.body.user.id;

  const w = await prisma.worker.create({ data: { organizationId: orgId, name: 'Wren Worker' } });
  workerUserId = (await prisma.user.create({ data: { organizationId: orgId, authUserId: 'act-wren', email: 'wren@activity.example', name: 'Wren Worker', role: 'WORKER', workerId: w.id } })).id;
  fakeAdmin.addUser('act-wren', 'wren@activity.example', true);
  worker = await tokenFor('act-wren', 'wren@activity.example');

  // Wren asks for time off and the owner approves it.
  const asked = await request(app).post('/api/me/time-off').set(as(worker)).send({ type: 'VACATION', startDate: '2027-03-01', endDate: '2027-03-02', notes: 'Trip' });
  expect(asked.status).toBe(201);
  timeOffId = asked.body.id;
  expect((await request(app).post(`/api/time-off/${timeOffId}/approve`).set(as(owner)).send({ note: 'Have fun' })).status).toBe(200);

  // Wren clocks in and out; the owner fixes the clock-out.
  expect((await request(app).post('/api/me/clock').set(as(worker)).send({ type: 'CLOCK_IN' })).status).toBe(201);
  expect((await request(app).post('/api/me/clock').set(as(worker)).send({ type: 'CLOCK_OUT' })).status).toBe(201);
  sessionId = (await prisma.timePunch.findFirstOrThrow({ where: { workerId: w.id, type: 'CLOCK_IN' } })).id;
  const fixed = await request(app)
    .put(`/api/punches/sessions/${sessionId}`)
    .set(as(owner))
    .send({ clockInAt: new Date(Date.now() - 60 * MIN), clockOutAt: new Date(Date.now() - 5 * MIN), breaks: [], reason: 'Clocked out late by mistake' });
  expect(fixed.status).toBe(200);

  // Enough schedule changes to need a second page.
  for (let i = 0; i < 6; i++) {
    await prisma.auditLog.create({ data: { organizationId: orgId, userId: ownerUserId, userEmail: 'owner@activity.example', action: 'shift.create', entityType: 'Shift', entityId: `s${i}`, summary: `Created shift ${i}` } });
  }
  // An old entry, to test the date filter.
  await prisma.auditLog.create({
    data: { organizationId: orgId, userId: ownerUserId, userEmail: 'owner@activity.example', action: 'worker.create', entityType: 'Worker', entityId: w.id, summary: 'Added Wren Worker', createdAt: new Date('2026-01-10T18:00:00Z') },
  });

  // Another business: never visible here.
  fakeAdmin.addUser('act-rival', 'rival@activity.example', true);
  rival = await tokenFor('act-rival', 'rival@activity.example');
  const r = await request(app).post('/api/auth/onboarding').set(as(rival)).send({ businessName: 'Rival Rolls', yourName: 'Rex Rival', timezone: 'America/Chicago' });
  rivalOrgId = r.body.user.organizationId;
  await prisma.auditLog.create({ data: { organizationId: rivalOrgId, userEmail: 'rival@activity.example', action: 'shift.create', entityType: 'Shift', entityId: 'x', summary: 'Rival shift Wren Worker' } });
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: [orgId, rivalOrgId] } } }).catch(() => {});
});

describe('activity filters', () => {
  it('pages newest first with Load more', async () => {
    const first = await list({ limit: '5' });
    expect(first.status).toBe(200);
    expect(first.body.entries).toHaveLength(5);
    expect(first.body.nextCursor).toBe(first.body.entries[4].id);
    const second = await list({ limit: '5', cursor: first.body.nextCursor });
    const seen = new Set([...first.body.entries, ...second.body.entries].map((e: Entry) => e.id));
    expect(seen.size).toBe(first.body.entries.length + second.body.entries.length); // no repeats
    const times = [...first.body.entries, ...second.body.entries].map((e: { createdAt: string }) => Date.parse(e.createdAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);

    const all = await list({ limit: '200' });
    expect(all.body.nextCursor).toBeNull();
    expect(all.body.entries.some((e: Entry) => e.summary.startsWith('Rival'))).toBe(false);
  });

  it('filters by who, type, dates and words', async () => {
    const byWorker = await list({ userId: workerUserId });
    expect(byWorker.body.entries.length).toBeGreaterThan(0);
    expect(byWorker.body.entries.every((e: Entry) => e.who === 'Wren Worker')).toBe(true);

    const timeOff = await list({ type: 'timeoff' });
    expect(timeOff.body.entries.map((e: Entry) => e.action).sort()).toEqual(['timeoff.approve', 'timeoff.request']);

    const january = await list({ from: '2026-01-10', to: '2026-01-10' });
    expect(january.body.entries.map((e: Entry) => e.action)).toEqual(['worker.create']);

    const words = await list({ q: 'clocked out late' });
    expect(words.body.entries.map((e: Entry) => e.action)).toEqual(['punch.session.fix']);

    expect((await list({ from: '2026-02-01', to: '2026-01-01' })).status).toBe(400);
    expect((await list({ type: 'nonsense' })).status).toBe(400);
  });

  it('offers the people who made changes, and the types', async () => {
    const res = await request(app).get('/api/admin/activity/options').set(as(owner));
    expect(res.body.people.map((p: { name: string }) => p.name)).toEqual(['Olga Owner', 'Wren Worker']);
    expect(res.body.types.map((t: { id: string }) => t.id)).toContain('punches');
  });

  it('is for admins of this business only', async () => {
    expect((await list({}, worker)).status).toBe(403);
    expect((await request(app).get('/api/admin/activity')).status).toBe(401);
    const theirs = await list({}, rival);
    expect(theirs.body.entries.every((e: Entry) => e.summary.startsWith('Rival') || !e.summary.includes('Wren'))).toBe(true);
  });
});

describe('item history', () => {
  const history = (entityType: string, entityId: string, token = owner) => request(app).get('/api/admin/activity/history').query({ entityType, entityId }).set(as(token));

  it('shows a time-off request from ask to decision, oldest first', async () => {
    const res = await history('TimeOff', timeOffId);
    expect(res.status).toBe(200);
    expect(res.body.entries.map((e: Entry) => [e.action, e.who])).toEqual([
      ['timeoff.request', 'Wren Worker'],
      ['timeoff.approve', 'Olga Owner'],
    ]);
  });

  it('shows a clock-in with the worker’s punches and the admin’s fix', async () => {
    const res = await history('TimePunch', sessionId);
    const actions = res.body.entries.map((e: Entry) => e.action);
    expect(actions[0]).toBe('punch.clock_in');
    expect(actions).toContain('punch.session.fix');
    const fix = res.body.entries.find((e: Entry) => e.action === 'punch.session.fix');
    expect(fix.summary).toContain('Clocked out late by mistake');
    expect(fix.before).toBeTruthy();
    expect(fix.after).toBeTruthy();
  });

  it('never shows another business’s history', async () => {
    const res = await history('TimeOff', timeOffId, rival);
    expect(res.body.entries).toEqual([]);
    expect((await history('Worker', 'x')).status).toBe(400);
  });
});
