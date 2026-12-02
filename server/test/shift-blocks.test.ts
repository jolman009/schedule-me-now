import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { execSync } from 'node:child_process';
import { localWallToUtc } from '@shift/core';
import { createApp } from '../src/app';
import { demoToken, fakeAdmin, tokenFor } from './auth-helpers';

/**
 * A business open Mon–Fri 9–5 instead of 24/7. Uses the week of Mon 2031-03-03
 * (DST starts that Sunday) so it never touches the seeded weeks.
 */
const app = createApp();
const TZ = 'America/Chicago';
const MONDAY = '2031-03-03';
const day = (offset: number) => `2031-03-${String(3 + offset).padStart(2, '0')}`;
const at = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return localWallToUtc(date, h * 60 + m, TZ).toISOString();
};
const WEEK = { from: at(MONDAY, '00:00'), to: at('2031-03-10', '00:00') };

let sup = '';
const as = () => ({ Authorization: `Bearer ${sup}` });
const workerId = async (name: string) =>
  (await request(app).get('/api/workers').set(as())).body.find((w: { name: string }) => w.name === name).id as string;

beforeAll(async () => {
  sup = await demoToken('supervisor');
});

// This file changes templates and coverage hours; put the demo data back for the other test files.
afterAll(() => {
  execSync('npx tsx prisma/seed.ts', { env: process.env, stdio: 'ignore' });
});

describe('coverage hours', () => {
  it('defaults to 24/7 and the original templates pass with no problems', async () => {
    const res = await request(app).get('/api/templates').set(as());
    expect(res.body.coverageHours).toEqual({ mode: '24/7' });
    expect(res.body.chain).toEqual({ ok: true, problems: [] });
    expect(res.body.templates.every((t: { headcount: number; breakMinutes: number }) => t.headcount === 1 && t.breakMinutes === 0)).toBe(true);
  });

  it('rejects malformed hours', async () => {
    const bad = await request(app)
      .put('/api/templates/coverage-hours')
      .set(as())
      .send({ mode: 'custom', windows: [{ dayOfWeek: 8, startTime: '09:00', endTime: '17:00' }] });
    expect(bad.status).toBe(400);
  });

  it('switching to Mon–Fri 9–5 makes the 24/7 templates report outside-hours warnings, not gaps', async () => {
    const windows = [1, 2, 3, 4, 5].map((d) => ({ dayOfWeek: d, startTime: '09:00', endTime: '17:00' }));
    const res = await request(app).put('/api/templates/coverage-hours').set(as()).send({ mode: 'custom', windows });
    expect(res.status).toBe(200);
    expect(res.body.coverageHours.mode).toBe('custom');
    expect(res.body.chain.ok).toBe(true);
    expect(res.body.chain.problems.every((p: { kind: string }) => p.kind === 'outside-hours')).toBe(true);
  });
});

describe('a business open Mon–Fri 9–5', () => {
  it('replaces the 24/7 templates with one 9–5 block on five days at once', async () => {
    const before = (await request(app).get('/api/templates').set(as())).body.templates;
    for (const t of before) await request(app).delete(`/api/templates/${t.id}`).set(as());

    const pos = await request(app).post('/api/templates/positions').set(as()).send({ name: 'Cashier', color: '#fde68a' });
    expect(pos.status).toBe(201);
    const cashier = pos.body.positions.find((p: { name: string }) => p.name === 'Cashier');

    const res = await request(app)
      .post('/api/templates')
      .set(as())
      .send({ name: 'Front counter', days: [1, 2, 3, 4, 5], startTime: '09:00', durationMinutes: 480, positionId: cashier.id, breakMinutes: 30 });
    expect(res.status).toBe(201);
    const active = res.body.templates.filter((t: { active: boolean }) => t.active);
    expect(active.map((t: { dayOfWeek: number }) => t.dayOfWeek)).toEqual([1, 2, 3, 4, 5]);
    expect(res.body.chain).toEqual({ ok: true, problems: [] });
  });

  it('a missing day shows as a gap in the open hours', async () => {
    const res = (await request(app).get('/api/templates').set(as())).body;
    const wed = res.templates.find((t: { active: boolean; dayOfWeek: number }) => t.active && t.dayOfWeek === 3);
    const off = await request(app).put(`/api/templates/${wed.id}`).set(as()).send({ active: false });
    expect(off.body.chain.ok).toBe(false);
    expect(off.body.chain.problems[0].message).toBe('Gap from Wednesday 09:00 to Wednesday 17:00');
    await request(app).put(`/api/templates/${wed.id}`).set(as()).send({ active: true });
  });

  it('shows 100% coverage when the open hours are staffed: no GAPs at night or on the weekend', async () => {
    const gen = await request(app).post(`/api/weeks/${MONDAY}/generate`).set(as());
    expect(gen.body.created).toBe(5);
    expect(gen.body.chain.ok).toBe(true);

    const shifts = (await request(app).get('/api/shifts').query(WEEK).set(as())).body;
    expect(shifts).toHaveLength(5);
    expect(shifts[0]).toMatchObject({ headcount: 1, breakMinutes: 30 });
    expect(shifts[0].positionId).toBeTruthy();

    const carlos = await workerId('Carlos Ruiz');
    const dana = await workerId('Dana Lee');
    for (const [i, s] of shifts.entries()) {
      const r = await request(app).post(`/api/shifts/${s.id}/assignments`).set(as()).send({ workerId: i % 2 ? dana : carlos });
      expect(r.status).toBe(201);
    }

    const cov = (await request(app).get('/api/coverage').query(WEEK).set(as())).body;
    expect(cov.coverageMode).toBe('custom');
    expect(cov.gaps).toEqual([]);
    expect(cov.coveragePct).toBe(100);
    expect(cov.fullyCovered).toBe(true);
    expect(cov.totalMinutes).toBe(40 * 60);
    expect(cov.understaffed).toEqual([]);
    expect(cov.closed.length).toBeGreaterThan(0);
  });

  it('the weekly report deducts the unpaid break from paid hours', async () => {
    const report = (await request(app).get('/api/reports/weekly').query({ week: MONDAY }).set(as())).body;
    const carlos = report.workers.find((w: { workerName: string }) => w.workerName === 'Carlos Ruiz');
    expect(carlos.hours).toBe(3 * 7.5);
  });

  it('the gap guard warns about open hours but not about closed hours', async () => {
    const shifts = (await request(app).get('/api/shifts').query(WEEK).set(as())).body;
    const wed = shifts.find((s: { localDate: string }) => s.localDate === day(2));
    const warn = await request(app).delete(`/api/assignments/${wed.assignments[0].id}`).set(as());
    expect(warn.status).toBe(409);
    expect(warn.body.code).toBe('GAP_WARNING');
    expect(warn.body.gaps[0].minutes).toBe(480);

    // A Saturday stock-take while the shop is closed can be emptied without a warning.
    const sat = (
      await request(app).post('/api/shifts').set(as()).send({ name: 'Stock-take', startUtc: at(day(5), '10:00'), endUtc: at(day(5), '14:00') })
    ).body;
    const a = await request(app).post(`/api/shifts/${sat.id}/assignments`).set(as()).send({ workerId: await workerId('Evan Brooks') });
    expect(a.status).toBe(201);
    expect((await request(app).delete(`/api/assignments/${a.body.assignment.id}`).set(as())).status).toBe(204);
  });
});

describe('headcount', () => {
  it('reports a shift needing 2 as understaffed with 1, and warns (not blocks) a third person', async () => {
    const lunch = (
      await request(app)
        .post('/api/shifts')
        .set(as())
        .send({ name: 'Lunch rush', startUtc: at(day(3), '11:00'), endUtc: at(day(3), '14:00'), headcount: 2 })
    ).body;
    expect(lunch.headcount).toBe(2);

    await request(app).post(`/api/shifts/${lunch.id}/assignments`).set(as()).send({ workerId: await workerId('Fiona Chen') });
    const lunchStatus = async () =>
      (await request(app).get('/api/coverage').query(WEEK).set(as())).body.understaffed.filter((u: { shiftId: string }) => u.shiftId === lunch.id);
    let under = await lunchStatus();
    expect(under).toHaveLength(1);
    expect(under[0]).toMatchObject({ shiftId: lunch.id, headcount: 2, assigned: 1 });
    expect(under[0].label).toMatch(/Lunch rush .*: 1 of 2$/);

    const second = await request(app).post(`/api/shifts/${lunch.id}/assignments`).set(as()).send({ workerId: await workerId('Hank Miller') });
    expect(second.body.warnings).toEqual([]);
    expect(await lunchStatus()).toEqual([]);

    const third = await request(app).post(`/api/shifts/${lunch.id}/assignments`).set(as()).send({ workerId: await workerId('Grace Patel') });
    expect(third.status).toBe(201);
    expect(third.body.warnings.map((w: { code: string }) => w.code)).toContain('OVERSTAFFED');
  });
});

describe('per business', () => {
  it("another business has its own coverage hours and can't see or use this one's positions", async () => {
    fakeAdmin.addUser('blocks-rival-auth', 'owner@blocks-rival.example', true);
    const rival = await tokenFor('blocks-rival-auth', 'owner@blocks-rival.example');
    const r = { Authorization: `Bearer ${rival}` };
    expect((await request(app).post('/api/auth/onboarding').set(r).send({ businessName: 'Blocks Rival', yourName: 'Rae', timezone: 'America/New_York' })).status).toBe(201);

    const mine = (await request(app).get('/api/templates').set(as())).body;
    expect(mine.coverageHours.mode).toBe('custom');
    const cashier = mine.positions.find((p: { name: string }) => p.name === 'Cashier');

    const theirs = (await request(app).get('/api/templates').set(r)).body;
    expect(theirs.coverageHours).toEqual({ mode: '24/7' });
    expect(theirs.positions).toEqual([]);
    expect(theirs.chain).toEqual({ ok: true, problems: [] });

    // Using or editing another business's position fails as if it didn't exist.
    expect((await request(app).put(`/api/templates/positions/${cashier.id}`).set(r).send({ name: 'Stolen' })).status).toBe(404);
    const t = theirs.templates[0];
    expect((await request(app).put(`/api/templates/${t.id}`).set(r).send({ positionId: cashier.id })).status).toBe(400);
    // The same position name is fine in a different business.
    expect((await request(app).post('/api/templates/positions').set(r).send({ name: 'Cashier' })).status).toBe(201);
  });
});

describe('back to 24/7', () => {
  it('night and weekend hours count as GAPs again', async () => {
    await request(app).put('/api/templates/coverage-hours').set(as()).send({ mode: '24/7' });
    const cov = (await request(app).get('/api/coverage').query(WEEK).set(as())).body;
    expect(cov.coverageMode).toBe('24/7');
    expect(cov.closed).toEqual([]);
    expect(cov.fullyCovered).toBe(false);
  });
});
