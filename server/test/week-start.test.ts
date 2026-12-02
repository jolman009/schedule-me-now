/**
 * A business can choose which day its week starts on. A Sunday business gets
 * Sunday → Saturday weeks for generating, weekly hours/overtime and reports.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
let t = '';
let orgId = '';

beforeAll(async () => {
  fakeAdmin.addUser('sunday-owner', 'owner@sunday.example', true);
  t = await tokenFor('sunday-owner', 'owner@sunday.example');
  const res = await request(app)
    .post('/api/auth/onboarding')
    .set(as(t))
    .send({ businessName: 'Sunday Shop', yourName: 'Sue', timezone: 'America/Chicago', weekStartsOn: 7 });
  expect(res.status).toBe(201);
  expect(res.body.user.weekStartsOn).toBe(7);
  orgId = res.body.user.organizationId;
});

describe('week starts on Sunday', () => {
  it('is part of the business settings and of "who am I"', async () => {
    expect((await request(app).get('/api/auth/me').set(as(t))).body.user.weekStartsOn).toBe(7);
    expect((await request(app).get('/api/admin/business').set(as(t))).body).toMatchObject({ name: 'Sunday Shop', weekStartsOn: 7 });
    expect((await request(app).put('/api/admin/business').set(as(t)).send({ weekStartsOn: 8 })).status).toBe(400);
    expect((await request(app).put('/api/admin/business').set(as(t)).send({ weekStartsOn: 0 })).status).toBe(400);
  });

  it('generates Sunday → Saturday, and refuses a week that starts on another day', async () => {
    const monday = await request(app).post('/api/weeks/2030-01-07/generate').set(as(t));
    expect(monday.status).toBe(400);
    expect(monday.body.error).toMatch(/start on Sunday/);

    const res = await request(app).post('/api/weeks/2030-01-06/generate').set(as(t)); // a Sunday
    expect(res.status).toBe(200);
    const shifts = await prisma.shift.findMany({ where: { organizationId: orgId, weekStart: '2030-01-06' }, orderBy: { startUtc: 'asc' } });
    expect(shifts.length).toBe(res.body.created);
    const dates = [...new Set(shifts.map((s) => s.localDate))].sort();
    expect(dates).toEqual(['2030-01-06', '2030-01-07', '2030-01-08', '2030-01-09', '2030-01-10', '2030-01-11', '2030-01-12']);
    const hours = shifts.reduce((h, s) => h + (s.endUtc.getTime() - s.startUtc.getTime()) / 3_600_000, 0);
    expect(hours).toBe(168);
  });

  it("switching the start day doesn't duplicate shifts that already exist", async () => {
    await request(app).put('/api/admin/business').set(as(t)).send({ weekStartsOn: 1 }).expect(200);
    // Monday 2030-01-07 … Sunday 2030-01-13: six of those days already have shifts.
    const res = await request(app).post('/api/weeks/2030-01-07/generate').set(as(t));
    expect(res.status).toBe(200);
    const sunday13 = await prisma.shift.count({ where: { organizationId: orgId, localDate: '2030-01-13' } });
    expect(res.body.created).toBe(sunday13); // only the new Sunday's shifts were added
    const perTemplateDay = await prisma.shift.groupBy({
      by: ['templateId', 'localDate'],
      where: { organizationId: orgId },
      _count: true,
    });
    expect(perTemplateDay.every((g) => g._count === 1)).toBe(true);
    await request(app).put('/api/admin/business').set(as(t)).send({ weekStartsOn: 7 }).expect(200);
  });

  it('reports a Sunday → Saturday week, and counts weekly hours over it', async () => {
    const w = (await request(app).post('/api/workers').set(as(t)).send({ name: 'Sam Sunday' })).body;
    const sundayDay = await prisma.shift.findFirstOrThrow({
      where: { organizationId: orgId, localDate: '2030-01-06', template: { startTime: '08:00' } },
    });
    await request(app).post(`/api/shifts/${sundayDay.id}/assignments`).set(as(t)).send({ workerId: w.id }).expect(201);

    const report = (await request(app).get('/api/reports/weekly').query({ week: '2030-01-09' }).set(as(t))).body;
    expect(report.week).toBe('2030-01-06');
    const row = report.workers.find((r: { workerId: string }) => r.workerId === w.id);
    expect(row.hours).toBe(12); // the Sunday 8am–8pm shift counts in THIS week

    // With Monday weeks, that Sunday belongs to the previous week.
    await request(app).put('/api/admin/business').set(as(t)).send({ weekStartsOn: 1 }).expect(200);
    const mondayReport = (await request(app).get('/api/reports/weekly').query({ week: '2030-01-09' }).set(as(t))).body;
    expect(mondayReport.week).toBe('2030-01-07');
    expect(mondayReport.workers.find((r: { workerId: string }) => r.workerId === w.id).hours).toBe(0);
    await request(app).put('/api/admin/business').set(as(t)).send({ weekStartsOn: 7 }).expect(200);
  });

  it('existing businesses keep Monday weeks', async () => {
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: 'org_demo' } })).weekStartsOn).toBe(1);
  });
});

describe('Sunday is the default', () => {
  it('a new business that does not choose a day gets Sunday weeks, and can switch with just the week start', async () => {
    fakeAdmin.addUser('default-owner', 'owner@default-week.example', true);
    const tok = await tokenFor('default-owner', 'owner@default-week.example');
    const res = await request(app)
      .post('/api/auth/onboarding')
      .set(as(tok))
      .send({ businessName: 'Default Week Shop', yourName: 'Dee', timezone: 'America/Chicago' });
    expect(res.status).toBe(201);
    expect(res.body.user.weekStartsOn).toBe(7);

    // The Templates page picker sends only the week start.
    const changed = await request(app).put('/api/admin/business').set(as(tok)).send({ weekStartsOn: 1 });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ name: 'Default Week Shop', weekStartsOn: 1 });
    expect((await request(app).get('/api/auth/me').set(as(tok))).body.user.weekStartsOn).toBe(1);
  });
});
