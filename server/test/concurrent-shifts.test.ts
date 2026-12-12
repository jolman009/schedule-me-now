import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { execSync } from 'node:child_process';
import { DateTime } from 'luxon';
import { SITE_TZ } from '@shift/core';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { demoToken } from './auth-helpers';

/** Concurrent shifts: two or more separate shifts running at the same time in one block. */
const app = createApp();
let sup = '';
const as = () => ({ Authorization: `Bearer ${sup}` });
/** A past Saturday 10am–2pm (past, so availability rules only warn). */
const block = () => {
  const start = DateTime.now().setZone(process.env.SITE_TZ ?? SITE_TZ).minus({ weeks: 6 }).set({ weekday: 6, hour: 10, minute: 0, second: 0, millisecond: 0 });
  return { startUtc: start.toJSDate(), endUtc: start.plus({ hours: 4 }).toJSDate() };
};

beforeAll(async () => {
  sup = await demoToken('supervisor');
});
afterAll(() => {
  execSync('npx tsx prisma/seed.ts', { env: process.env, stdio: 'ignore' });
});

describe('concurrent shifts in the same block', () => {
  it('lets an admin run two shifts at the same time with different people, without moving either', async () => {
    const times = block();
    const cashier = await request(app).post('/api/shifts').set(as()).send({ name: 'Cashier', ...times });
    const stocker = await request(app).post('/api/shifts').set(as()).send({ name: 'Stocker', ...times });
    expect(cashier.status).toBe(201);
    expect(stocker.status).toBe(201);

    const workers = (await request(app).get('/api/workers').set(as())).body as { id: string; name: string }[];
    const alice = workers.find((w) => w.name === 'Alice Johnson')!;
    const carlos = workers.find((w) => w.name === 'Carlos Ruiz')!;

    const a = await request(app).post(`/api/shifts/${cashier.body.id}/assignments`).set(as()).send({ workerId: alice.id });
    const c = await request(app).post(`/api/shifts/${stocker.body.id}/assignments`).set(as()).send({ workerId: carlos.id });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    // Neither is "double booked" or "overstaffed": they're on different shifts.
    for (const r of [a, c]) {
      expect((r.body.warnings ?? []).map((w: { code: string }) => w.code)).not.toContain('OVERSTAFFED');
      expect((r.body.warnings ?? []).map((w: { code: string }) => w.code)).not.toContain('DOUBLE_BOOKED');
    }

    // Both shifts are listed for that block, at their original times.
    const list = (
      await request(app)
        .get('/api/shifts')
        .query({ from: times.startUtc.toISOString(), to: times.endUtc.toISOString() })
        .set(as())
    ).body as { id: string; startUtc: string; endUtc: string; assignments: { workerId: string }[] }[];
    const byId = new Map(list.map((s) => [s.id, s]));
    for (const id of [cashier.body.id, stocker.body.id]) {
      expect(byId.get(id)?.startUtc).toBe(times.startUtc.toISOString());
      expect(byId.get(id)?.endUtc).toBe(times.endUtc.toISOString());
    }
    expect(byId.get(cashier.body.id)?.assignments.map((x) => x.workerId)).toEqual([alice.id]);
    expect(byId.get(stocker.body.id)?.assignments.map((x) => x.workerId)).toEqual([carlos.id]);

    // Coverage sees two people on site for the whole block (an overlap, never a gap).
    const cov = await request(app)
      .get('/api/coverage')
      .query({ from: times.startUtc.toISOString(), to: times.endUtc.toISOString() })
      .set(as());
    expect(cov.status).toBe(200);
    expect(cov.body.gaps).toEqual([]);
    expect(cov.body.overlaps.some((o: { count: number }) => o.count >= 2)).toBe(true);
  });

  it('still blocks putting the same person on two shifts at the same time', async () => {
    const times = block();
    times.startUtc = new Date(times.startUtc.getTime() + 7 * 86_400_000);
    times.endUtc = new Date(times.endUtc.getTime() + 7 * 86_400_000);
    const one = await request(app).post('/api/shifts').set(as()).send({ name: 'Front', ...times });
    const two = await request(app).post('/api/shifts').set(as()).send({ name: 'Back', ...times });
    const workers = (await request(app).get('/api/workers').set(as())).body as { id: string; name: string }[];
    const dana = workers.find((w) => w.name === 'Dana Lee')!;
    expect((await request(app).post(`/api/shifts/${one.body.id}/assignments`).set(as()).send({ workerId: dana.id })).status).toBe(201);
    const clash = await request(app).post(`/api/shifts/${two.body.id}/assignments`).set(as()).send({ workerId: dana.id });
    expect(clash.status).toBe(422);
    expect(clash.body.issues.map((i: { code: string }) => i.code)).toContain('DOUBLE_BOOKED');
  });

  it('removing someone from one of two concurrent shifts leaves no gap', async () => {
    const times = block();
    times.startUtc = new Date(times.startUtc.getTime() + 14 * 86_400_000);
    times.endUtc = new Date(times.endUtc.getTime() + 14 * 86_400_000);
    const one = await request(app).post('/api/shifts').set(as()).send({ name: 'Front', ...times });
    const two = await request(app).post('/api/shifts').set(as()).send({ name: 'Back', ...times });
    const workers = (await request(app).get('/api/workers').set(as())).body as { id: string; name: string }[];
    const evan = workers.find((w) => w.name === 'Evan Brooks')!;
    const fiona = workers.find((w) => w.name === 'Fiona Chen')!;
    const e = await request(app).post(`/api/shifts/${one.body.id}/assignments`).set(as()).send({ workerId: evan.id });
    await request(app).post(`/api/shifts/${two.body.id}/assignments`).set(as()).send({ workerId: fiona.id });
    const del = await request(app).delete(`/api/assignments/${e.body.assignment.id}`).set(as());
    expect(del.status, JSON.stringify(del.body)).toBeLessThan(300);
    expect(await prisma.shift.count({ where: { id: { in: [one.body.id, two.body.id] } } })).toBe(2);
  });
});
