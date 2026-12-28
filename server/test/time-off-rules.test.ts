/**
 * Time-off rules: the owner sets allowances, notice and no-time-off dates; balances and
 * warnings show to admins and to the worker. Rules only warn: requests and approvals go ahead.
 * Uses its own business so other tests' data is untouched.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { addDays, datesBetween } from '@shift/core';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const TZ = 'America/Chicago';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const year = () => Number(today().slice(0, 4));

let owner = '';
let worker = '';
let workerId = '';

beforeAll(async () => {
  fakeAdmin.addUser('tor-owner', 'owner@tor.example', true);
  owner = await tokenFor('tor-owner', 'owner@tor.example');
  const created = await request(app).post('/api/auth/onboarding').set(as(owner)).send({ businessName: 'Rules Shop', yourName: 'Rita Owner', timezone: TZ });
  expect(created.status).toBe(201);
  const orgId = created.body.user.organizationId;
  const w = await prisma.worker.create({ data: { organizationId: orgId, name: 'Wes Worker', email: 'wes@tor.example' } });
  workerId = w.id;
  await prisma.user.create({ data: { organizationId: orgId, authUserId: 'tor-wes', email: 'wes@tor.example', name: 'Wes Worker', role: 'WORKER', workerId: w.id } });
  fakeAdmin.addUser('tor-wes', 'wes@tor.example', true);
  worker = await tokenFor('tor-wes', 'wes@tor.example');
});

/** A date this year that is `n` days from today, kept inside the year so balances stay in one year. */
const soon = (n: number) => {
  const d = addDays(today(), n, TZ);
  const lastDay = `${year()}-12-31`;
  return d <= lastDay ? d : lastDay;
};

describe('time-off rules', () => {
  it('has no rules until the owner sets them', async () => {
    const rules = await request(app).get('/api/admin/time-off-rules').set(as(owner));
    expect(rules.status).toBe(200);
    expect(rules.body.allowances.VACATION).toBeNull();
    expect(rules.body.countDays).toBe('all');
    const mine = await request(app).get('/api/me/time-off').set(as(worker));
    expect(mine.body.year).toBe(year());
    expect(mine.body.balances.find((b: { type: string }) => b.type === 'VACATION')).toMatchObject({ allowance: null, left: null });
  });

  it('lets an admin save rules and checks them', async () => {
    const bad = await request(app)
      .put('/api/admin/time-off-rules')
      .set(as(owner))
      .send({ blackouts: [{ start: '2026-12-20', end: '2026-12-01', label: 'Backwards' }] });
    expect(bad.status).toBe(400);
    expect((await request(app).put('/api/admin/time-off-rules').set(as(worker)).send({ countDays: 'weekdays' })).status).toBe(403);

    const y = year();
    const ok = await request(app)
      .put('/api/admin/time-off-rules')
      .set(as(owner))
      .send({
        allowances: { VACATION: 3, SICK: 5, PERSONAL: null, BEREAVEMENT: null, OTHER: null },
        noticeDays: { VACATION: 30, SICK: 0, PERSONAL: 0, BEREAVEMENT: 0, OTHER: 0 },
        blackouts: [{ start: `${y + 1}-12-31`, end: `${y + 1}-12-31`, label: 'Year end' }, { start: `${y}-01-01`, end: `${y}-12-31`, label: 'All year' }],
      });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // Sorted by start date.
    expect(ok.body.blackouts.map((b: { label: string }) => b.label)).toEqual(['All year', 'Year end']);
    const log = await prisma.auditLog.findFirst({ where: { action: 'settings.update', entityId: 'timeOffRules' } });
    expect(log?.summary).toBe('Updated time-off rules');
  });

  it('warns the worker before and after asking, but still sends the request', async () => {
    const body = { type: 'VACATION', startDate: soon(1), endDate: soon(4), notes: '' };
    const days = datesBetween(body.startDate, body.endDate).length; // 4, or fewer in the last days of December
    const before = await prisma.timeOff.count({ where: { workerId } });
    const check = await request(app).post('/api/me/time-off/check').set(as(worker)).send(body);
    expect(check.status).toBe(200);
    const codes = check.body.warnings.map((w: { code: string }) => w.code);
    expect(codes).toContain('SHORT_NOTICE');
    expect(codes).toContain('BLACKOUT');
    expect(codes.includes('OVER_ALLOWANCE')).toBe(days > 3);
    expect(await prisma.timeOff.count({ where: { workerId } })).toBe(before);

    const sent = await request(app).post('/api/me/time-off').set(as(worker)).send(body);
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body.status).toBe('PENDING');
    expect(sent.body.warnings.map((w: { code: string }) => w.code)).toEqual(codes);
    expect(sent.body.warnings[0].message).toMatch(/^(You|Vacation|It)/);

    const mine = await request(app).get('/api/me/time-off').set(as(worker));
    const vac = mine.body.balances.find((b: { type: string }) => b.type === 'VACATION');
    expect(vac).toEqual({ type: 'VACATION', allowance: 3, used: 0, pending: days, left: 3 - days });
    expect(mine.body.requests[0].warnings.length).toBeGreaterThan(0);
    expect(mine.body.rules.allowances.VACATION).toBe(3);
  });

  it('shows admins the warnings, the balance and every worker’s balances', async () => {
    const list = await request(app).get('/api/time-off').set(as(owner));
    const r = list.body.requests[0];
    expect(r.warnings.some((w: { message: string }) => w.message.startsWith('Wes Worker has') || /notice|overlaps/.test(w.message))).toBe(true);
    expect(r.balance).toMatchObject({ type: 'VACATION', allowance: 3, used: 0, year: Number(r.startDate.slice(0, 4)) });

    const attention = await request(app).get('/api/attention').set(as(owner));
    expect(attention.body.timeOff[0].warnings.length).toBe(r.warnings.length);

    const all = await request(app).get('/api/time-off/balances').set(as(owner));
    expect(all.status).toBe(200);
    expect(all.body.types).toEqual(['VACATION', 'SICK']);
    expect(all.body.workers).toHaveLength(1);
    expect(all.body.workers[0].balances.map((b: { type: string }) => b.type)).toEqual(['VACATION', 'SICK']);
  });

  it('never blocks approving, and approved days count as used', async () => {
    const list = await request(app).get('/api/time-off').set(as(owner));
    const id = list.body.requests[0].id;
    const ok = await request(app).post(`/api/time-off/${id}/approve`).set(as(owner)).send({});
    expect(ok.status).toBe(200);
    const mine = await request(app).get('/api/me/time-off').set(as(worker));
    const vac = mine.body.balances.find((b: { type: string }) => b.type === 'VACATION');
    expect(vac.pending).toBe(0);
    expect(vac.used).toBeGreaterThan(0);
    // Decided requests carry no warnings.
    expect(mine.body.requests[0].warnings).toEqual([]);
  });

  it('never warns about sick leave notice or no-time-off dates', async () => {
    const check = await request(app).post('/api/me/time-off/check').set(as(worker)).send({ type: 'SICK', startDate: today(), endDate: today() });
    expect(check.body.warnings).toEqual([]);
  });
});
