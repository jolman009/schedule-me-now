import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { execSync } from 'node:child_process';
import { DateTime } from 'luxon';
import { SITE_TZ } from '@shift/core';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { demoToken } from './auth-helpers';

/** Fill open shifts: preview, then save the picks the owner kept. */
const app = createApp();
let sup = '';
const as = () => ({ Authorization: `Bearer ${sup}` });
const HOUR = 3_600_000;
/** A Wednesday 20 weeks ahead, 9am local: far from any seeded shifts. */
const day = DateTime.now().setZone(process.env.SITE_TZ ?? SITE_TZ).plus({ weeks: 20 }).set({ weekday: 3, hour: 9, minute: 0, second: 0, millisecond: 0 });
const from = day.startOf('day').toJSDate();
const to = day.endOf('day').toJSDate();

interface Preview {
  picks: { shiftId: string; shiftName: string; workerId: string; workerName: string; reason: string }[];
  unfilled: { shiftId: string; missing: number; reason: string }[];
}
const preview = async () => {
  const r = await request(app).get('/api/autofill').query({ from: from.toISOString(), to: to.toISOString() }).set(as());
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as Preview;
};

beforeAll(async () => {
  sup = await demoToken('supervisor');
});
afterAll(() => {
  execSync('npx tsx prisma/seed.ts', { env: process.env, stdio: 'ignore' });
});

describe('fill open shifts', () => {
  let front = '';
  let back = '';

  it('previews a pick for every open spot without saving anything', async () => {
    const start = day.toJSDate();
    const f = await request(app).post('/api/shifts').set(as()).send({ name: 'Front desk', startUtc: start, endUtc: new Date(start.getTime() + 8 * HOUR), headcount: 2 });
    const b = await request(app).post('/api/shifts').set(as()).send({ name: 'Back room', startUtc: start, endUtc: new Date(start.getTime() + 6 * HOUR) });
    expect(f.status).toBe(201);
    expect(b.status).toBe(201);
    front = f.body.id;
    back = b.body.id;

    const p = await preview();
    const forFront = p.picks.filter((x) => x.shiftId === front);
    const forBack = p.picks.filter((x) => x.shiftId === back);
    expect(forFront).toHaveLength(2);
    expect(forBack).toHaveLength(1);
    // Three different people, since the shifts overlap.
    expect(new Set(p.picks.map((x) => x.workerId)).size).toBe(3);
    expect(forFront[0].reason).toMatch(/that week before this shift/);
    expect(p.unfilled).toEqual([]);
    expect(await prisma.assignment.count({ where: { shiftId: { in: [front, back] } } })).toBe(0);
  });

  it('saves the kept picks, skips stale ones with the reason, and writes one activity entry', async () => {
    const p = await preview();
    const backPick = p.picks.find((x) => x.shiftId === back)!;
    const frontPicks = p.picks.filter((x) => x.shiftId === front);
    // Someone else is put on the back room by hand after the preview: that pick is now stale.
    const ranked = (await request(app).get(`/api/shifts/${back}/candidates`).set(as())).body as { workerId: string; eligible: boolean }[];
    const other = ranked.find((w) => w.eligible && !p.picks.some((x) => x.workerId === w.workerId))!;
    const manual = await request(app).post(`/api/shifts/${back}/assignments`).set(as()).send({ workerId: other.workerId });
    expect(manual.status, JSON.stringify(manual.body)).toBe(201);

    // The owner unticks the second front-desk pick.
    const kept = [frontPicks[0], backPick].map((x) => ({ shiftId: x.shiftId, workerId: x.workerId }));
    const r = await request(app).post('/api/autofill').set(as()).send({ picks: kept });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.saved).toBe(1);
    expect(r.body.skipped).toEqual([{ ...kept[1], reason: 'Back room is already full' }]);

    const onFront = await prisma.assignment.findMany({ where: { shiftId: front } });
    expect(onFront.map((a) => a.workerId)).toEqual([frontPicks[0].workerId]);
    const log = await prisma.auditLog.findMany({ where: { action: 'schedule.autofill' } });
    expect(log).toHaveLength(1);
    expect(log[0].summary).toBe('Filled 1 open spot automatically (1 skipped)');

    // The rest of the front desk is still open in a fresh preview.
    const again = await preview();
    expect(again.picks.filter((x) => x.shiftId === front)).toHaveLength(1);
    expect(again.picks.some((x) => x.shiftId === back)).toBe(false);
  });

  it('never saves a pick that breaks a rule', async () => {
    const p = await preview();
    const pick = p.picks.find((x) => x.shiftId === front)!;
    const onFront = (await prisma.assignment.findFirst({ where: { shiftId: front } }))!;
    // The person already on the front desk can't be put on it twice or on the overlapping back room.
    const r = await request(app).post('/api/autofill').set(as()).send({
      picks: [
        { shiftId: back, workerId: onFront.workerId },
        { shiftId: front, workerId: pick.workerId },
        { shiftId: front, workerId: pick.workerId },
      ],
    });
    expect(r.status).toBe(200);
    expect(r.body.saved).toBe(1);
    expect(r.body.skipped.map((s: { reason: string }) => s.reason)).toEqual([
      'Back room is already full',
      'Front desk is already full',
    ]);
  });

  it('refuses long ranges and empty saves, and ignores shifts from another business', async () => {
    const long = await request(app)
      .get('/api/autofill')
      .query({ from: from.toISOString(), to: new Date(from.getTime() + 60 * 24 * HOUR).toISOString() })
      .set(as());
    expect(long.status).toBe(400);
    expect((await request(app).post('/api/autofill').set(as()).send({ picks: [] })).status).toBe(400);
    const r = await request(app).post('/api/autofill').set(as()).send({ picks: [{ shiftId: 'not-ours', workerId: 'nobody' }] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ saved: 0, skipped: [{ shiftId: 'not-ours', workerId: 'nobody', reason: 'The shift was removed' }] });
  });

  it('is for admins only', async () => {
    const worker = await demoToken('ben');
    const r = await request(app).get('/api/autofill').query({ from: from.toISOString(), to: to.toISOString() }).set({ Authorization: `Bearer ${worker}` });
    expect(r.status).toBe(403);
  });
});
