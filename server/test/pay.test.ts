import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { execSync } from 'node:child_process';
import { SITE_TZ, addDays, localWallToUtc } from '@shift/core';
import { createApp } from '../src/app';
import { demoToken, fakeAdmin, tokenFor } from './auth-helpers';

/**
 * Earnings: hourly wages with history, overtime past 40h and holidays at time and a half.
 * Uses the week of Mon 2032-11-22 (Thanksgiving is Thu 2032-11-25), far from the seeded weeks.
 */
const app = createApp();
const TZ = process.env.SITE_TZ ?? SITE_TZ;
const MONDAY = '2032-11-22';
const day = (n: number) => addDays(MONDAY, n, TZ);
const at = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return localWallToUtc(date, h * 60 + m, TZ).toISOString();
};
const WEEK = { from: at(MONDAY, '00:00'), to: at(day(7), '00:00') };

let sup = '';
const as = () => ({ Authorization: `Bearer ${sup}` });
let hank = '';
const shiftIds: string[] = [];

type PayView = { rateCents: number | null; cents: number | null; premiumHours: number; holidayHours: number; overtimeHours: number };
type ShiftView = { id: string; localDate: string; payCents: number | null; assignments: { workerId: string; pay: PayView }[] };
const shiftsThisWeek = async () => (await request(app).get('/api/shifts').query(WEEK).set(as())).body as ShiftView[];
const payOn = async (date: string) => (await shiftsThisWeek()).find((s) => s.localDate === date && shiftIds.includes(s.id))!;

beforeAll(async () => {
  sup = await demoToken('supervisor');
  const workers = (await request(app).get('/api/workers').set(as())).body as { id: string; name: string }[];
  hank = workers.find((w) => w.name === 'Hank Miller')!.id;
});

afterAll(() => {
  execSync('npx tsx prisma/seed.ts', { env: process.env, stdio: 'ignore' });
});

describe('wages', () => {
  it("each worker's profile shows their current hourly wage (admins only)", async () => {
    const workers = (await request(app).get('/api/workers').set(as())).body as { id: string; wage: { cents: number } | null }[];
    expect(workers.find((w) => w.id === hank)!.wage!.cents).toBe(2150);
    const alice = await demoToken('alice');
    expect((await request(app).get('/api/workers').set({ Authorization: `Bearer ${alice}` })).status).toBe(403);
  });

  it('rejects a bad wage', async () => {
    expect((await request(app).put(`/api/workers/${hank}/wage`).set(as()).send({ hourlyRate: -1 })).status).toBe(400);
  });
});

describe('earnings on each shift', () => {
  it('adds the US holidays for a year', async () => {
    const res = await request(app).post('/api/admin/holidays/us').set(as()).send({ year: 2032 });
    expect(res.status).toBe(201);
    expect(res.body.find((h: { date: string }) => h.date === day(3)).name).toBe('Thanksgiving Day');
    // Adding them again doesn't duplicate.
    const again = await request(app).post('/api/admin/holidays/us').set(as()).send({ year: 2032 });
    expect(again.body.filter((h: { date: string }) => h.date.startsWith('2032')).length).toBe(11);
  });

  it('pays a normal day at the hourly wage, Thanksgiving at 1.5x, and Saturday past 40h at 1.5x', async () => {
    for (let d = 0; d < 6; d++) {
      const end = d === 5 ? '13:00' : '17:00';
      const s = (await request(app).post('/api/shifts').set(as()).send({ name: 'Pay test', startUtc: at(day(d), '09:00'), endUtc: at(day(d), end) })).body;
      shiftIds.push(s.id);
      const a = await request(app).post(`/api/shifts/${s.id}/assignments`).set(as()).send({ workerId: hank });
      expect(a.status, JSON.stringify(a.body)).toBe(201);
    }
    const mon = await payOn(day(0));
    expect(mon.assignments[0].pay).toMatchObject({ rateCents: 2150, cents: 8 * 2150, premiumHours: 0 });
    expect(mon.payCents).toBe(8 * 2150);

    const thu = await payOn(day(3));
    expect(thu.assignments[0].pay).toMatchObject({ holidayHours: 8, premiumHours: 8, cents: 8 * 3225 });

    const sat = await payOn(day(5));
    expect(sat.assignments[0].pay).toMatchObject({ overtimeHours: 4, premiumHours: 4, cents: 4 * 3225 });
  });

  it('the weekly report totals regular and time-and-a-half hours and earnings', async () => {
    const report = (await request(app).get('/api/reports/weekly').query({ week: MONDAY }).set(as())).body;
    const row = report.workers.find((w: { workerId: string }) => w.workerId === hank);
    expect(row).toMatchObject({ regularHours: 32, premiumHours: 12, holidayHours: 8, payCents: 4 * 8 * 2150 + 8 * 3225 + 4 * 3225, missingWage: false });
    expect(report.totalPayCents).toBe(row.payCents);
  });

  it('a raise applies from its start date on; earlier shifts keep the old wage', async () => {
    const res = await request(app).put(`/api/workers/${hank}/wage`).set(as()).send({ hourlyRate: 30, effectiveFrom: day(4) });
    expect(res.status).toBe(200);
    expect((await payOn(day(4))).assignments[0].pay).toMatchObject({ rateCents: 3000, cents: 8 * 3000 });
    expect((await payOn(day(0))).assignments[0].pay.rateCents).toBe(2150);

    // The profile still shows today's wage, with the raise in the history.
    const w = (await request(app).get('/api/workers').set(as())).body.find((x: { id: string }) => x.id === hank);
    expect(w.wage.cents).toBe(2150);
    expect(w.wageHistory.map((h: { cents: number }) => h.cents)).toEqual([3000, 2150]);

    // Undo the raise.
    const id = w.wageHistory[0].id;
    expect((await request(app).delete(`/api/workers/${hank}/wages/${id}`).set(as())).status).toBe(204);
    expect((await payOn(day(4))).assignments[0].pay.rateCents).toBe(2150);
  });

  it('removing a holiday pays that day at the normal rate', async () => {
    const holidays = (await request(app).get('/api/admin/holidays').set(as())).body as { id: string; date: string }[];
    const thanksgiving = holidays.find((h) => h.date === day(3))!;
    await request(app).delete(`/api/admin/holidays/${thanksgiving.id}`).set(as());
    expect((await payOn(day(3))).assignments[0].pay).toMatchObject({ holidayHours: 0, cents: 8 * 2150 });
    // Put it back by hand.
    const add = await request(app).post('/api/admin/holidays').set(as()).send({ date: day(3), name: 'Thanksgiving' });
    expect(add.status).toBe(201);
    expect((await payOn(day(3))).assignments[0].pay.holidayHours).toBe(8);
  });

  it('the CSV export has pay columns for admins but not for workers', async () => {
    const admin = (await request(app).get('/api/reports/export/csv').query(WEEK).set(as())).text;
    expect(admin.split('\r\n')[0]).toContain('Earnings');
    expect(admin).toContain('21.50');
    const alice = await demoToken('alice');
    const mine = (await request(app).get('/api/reports/export/csv').query(WEEK).set({ Authorization: `Bearer ${alice}` })).text;
    expect(mine).not.toContain('Earnings');
  });
});

describe('worker weekly earnings report', () => {
  it("lists a worker's shifts in order with hours at the hourly wage, hours at 1.5x, and when 40 hours were reached", async () => {
    const res = await request(app).get('/api/reports/earnings').query({ week: MONDAY, workerId: hank }).set(as());
    expect(res.status).toBe(200);
    expect(res.body.overtimeWeeklyHours).toBe(40);
    const w = res.body.workers[0];
    expect(w).toMatchObject({
      workerName: 'Hank Miller',
      currentWageCents: 2150,
      hours: 44,
      regularHours: 32,
      premiumHours: 12,
      overtimeHours: 4,
      holidayHours: 8,
      regularCents: 32 * 2150,
      premiumCents: 12 * 3225,
      cents: 32 * 2150 + 12 * 3225,
      thresholdShiftName: 'Pay test',
    });
    // 32h Mon–Thu, so the 40th hour ends with Friday's shift at 5pm.
    expect(w.thresholdReachedAt).toBe(at(day(4), '17:00'));
    expect(w.shifts.map((s: { localDate: string; weekHoursAfter: number }) => [s.localDate, s.weekHoursAfter])).toEqual([
      [day(0), 8], [day(1), 16], [day(2), 24], [day(3), 32], [day(4), 40], [day(5), 44],
    ]);
  });

  it('exports the earnings report as CSV, with week totals and when 40 hours were reached', async () => {
    const res = await request(app).get('/api/reports/earnings/export/csv').query({ week: MONDAY, workerId: hank }).set(as());
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain(`earnings-hank-miller-${MONDAY}.csv`);
    const lines = res.text.split('\r\n');
    expect(lines[1]).toContain('Hours at overtime wage (1.5x)');
    expect(lines[1]).toContain('40 hours reached');
    expect(lines).toHaveLength(2 + 6 + 1); // title, header, six shifts, week total
    const friday = lines[2 + 4].split(',');
    expect(friday[friday.length - 1]).not.toBe(''); // the 40-hour mark is on Friday's row
    expect(lines[2 + 3].split(',').at(-1)).toBe('');
    const total = lines.at(-1)!;
    expect(total).toContain('Week total');
    expect(total).toContain(((32 * 2150 + 12 * 3225) / 100).toFixed(2));
    expect(total).toContain('Reached');
    // A token in the URL is refused: it would leak through browser history and server logs.
    const viaLink = await request(app).get('/api/reports/earnings/export/csv').query({ week: MONDAY, token: sup });
    expect(viaLink.status).toBe(401);
    // Workers can't download it.
    const alice = await demoToken('alice');
    expect((await request(app).get('/api/reports/earnings/export/csv').query({ week: MONDAY }).set({ Authorization: `Bearer ${alice}` })).status).toBe(403);
  });

  it('splits a shift that runs past midnight into the next week: only the hours before midnight count this week', async () => {
    // The demo business's weeks start on Monday, so Sunday 8pm–Monday 8am crosses into the next week.
    const s = (await request(app).post('/api/shifts').set(as()).send({ name: 'Late', startUtc: at(day(6), '20:00'), endUtc: at(day(7), '08:00') })).body;
    expect((await request(app).post(`/api/shifts/${s.id}/assignments`).set(as()).send({ workerId: hank })).status).toBe(201);

    const thisWeek = (await request(app).get('/api/reports/earnings').query({ week: MONDAY, workerId: hank }).set(as())).body.workers[0];
    const late = thisWeek.shifts.at(-1);
    expect(late).toMatchObject({ shiftName: 'Late', hours: 4, premiumHours: 4, weekHoursAfter: 48, continuesIntoNextWeek: true, shiftHours: 12 });
    expect(late.start).toBe(at(day(6), '20:00'));
    expect(late.end).toBe(at(day(7), '00:00'));
    expect(thisWeek.hours).toBe(48);

    const nextWeek = (await request(app).get('/api/reports/earnings').query({ week: day(7), workerId: hank }).set(as())).body.workers[0];
    expect(nextWeek.shifts).toHaveLength(1);
    expect(nextWeek.shifts[0]).toMatchObject({ hours: 8, regularHours: 8, premiumHours: 0, weekHoursBefore: 0, continuesFromLastWeek: true, cents: 8 * 2150 });

    // The team summary splits it the same way.
    const team = (await request(app).get('/api/reports/weekly').query({ week: MONDAY }).set(as())).body;
    expect(team.workers.find((w: { workerId: string }) => w.workerId === hank)).toMatchObject({ hours: 48, regularHours: 32, premiumHours: 16 });
  });

  it('is for admins only, and 404s for a worker in another business', async () => {
    const alice = await demoToken('alice');
    expect((await request(app).get('/api/reports/earnings').query({ week: MONDAY }).set({ Authorization: `Bearer ${alice}` })).status).toBe(403);
    expect((await request(app).get('/api/reports/earnings').query({ week: MONDAY, workerId: 'nope' }).set(as())).status).toBe(404);
  });
});

describe('per business', () => {
  it('a new business starts with US holidays and no wages, and cannot touch another business’s holidays', async () => {
    fakeAdmin.addUser('pay-rival-auth', 'owner@pay-rival.example', true);
    const rival = { Authorization: `Bearer ${await tokenFor('pay-rival-auth', 'owner@pay-rival.example')}` };
    expect((await request(app).post('/api/auth/onboarding').set(rival).send({ businessName: 'Pay Rival', yourName: 'Ria', timezone: 'America/Denver' })).status).toBe(201);
    const theirs = (await request(app).get('/api/admin/holidays').set(rival)).body as { date: string }[];
    expect(theirs.length).toBe(22);
    expect(theirs.some((h) => h.date === day(3))).toBe(false); // they only get this year and next

    const mine = (await request(app).get('/api/admin/holidays').set(as())).body as { id: string }[];
    expect((await request(app).delete(`/api/admin/holidays/${mine[0].id}`).set(rival)).status).toBe(404);
    expect((await request(app).put(`/api/workers/${hank}/wage`).set(rival).send({ hourlyRate: 1 })).status).toBe(404);
  });
});
