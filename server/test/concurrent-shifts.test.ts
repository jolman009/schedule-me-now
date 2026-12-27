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

  /** The same block, `weeks` later, so tests don't share hours. */
  const later = (weeks: number) => {
    const { startUtc, endUtc } = block();
    return { startUtc: new Date(startUtc.getTime() + weeks * 7 * 86_400_000), endUtc: new Date(endUtc.getTime() + weeks * 7 * 86_400_000) };
  };
  const workerNamed = async (name: string) =>
    ((await request(app).get('/api/workers').set(as())).body as { id: string; name: string }[]).find((w) => w.name === name)!;

  it('creates a shift with its person in one request', async () => {
    const times = later(3);
    const grace = await workerNamed('Grace Patel');
    const { organizationId } = await prisma.worker.findUniqueOrThrow({ where: { id: grace.id } });
    const position = await prisma.position.create({ data: { organizationId, name: 'Test stocker' } });
    const r = await request(app).post('/api/shifts').set(as()).send({ name: 'Stocker', ...times, positionId: position.id, workerId: grace.id });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(Array.isArray(r.body.warnings)).toBe(true);

    const saved = await prisma.assignment.findMany({ where: { shiftId: r.body.id } });
    expect(saved.map((a) => [a.workerId, a.status])).toEqual([[grace.id, 'ASSIGNED']]);
    // It was never open, so nobody is told to fill it; the person on it is told.
    const kinds = (await prisma.notification.findMany({ where: { shiftId: r.body.id } })).map((n) => n.kind);
    expect(kinds).toContain('ASSIGNED');
    expect(kinds).not.toContain('OPEN');

    const list = (await request(app).get('/api/shifts').query({ from: times.startUtc.toISOString(), to: times.endUtc.toISOString() }).set(as())).body as {
      id: string;
      position: { name: string } | null;
    }[];
    expect(list.find((s) => s.id === r.body.id)?.position?.name).toBe('Test stocker');
  });

  it('leaves no empty shift when the person is already working', async () => {
    const times = later(4);
    const dana = await workerNamed('Dana Lee');
    expect((await request(app).post('/api/shifts').set(as()).send({ name: 'Front', ...times, workerId: dana.id })).status).toBe(201);
    const clash = await request(app).post('/api/shifts').set(as()).send({ name: 'Back', ...times, workerId: dana.id });
    expect(clash.status).toBe(422);
    expect(clash.body.issues.map((i: { code: string }) => i.code)).toContain('DOUBLE_BOOKED');
    expect(await prisma.shift.count({ where: { name: 'Back', startUtc: times.startUtc } })).toBe(0);
  });

  it('refuses a worker from another business', async () => {
    const times = later(5);
    const other = await prisma.organization.create({ data: { name: 'Other Business', timezone: SITE_TZ } });
    try {
      const stranger = await prisma.worker.create({ data: { organizationId: other.id, name: 'Stranger', phone: '', email: 'stranger@example.com', color: '#bfdbfe' } });
      const r = await request(app).post('/api/shifts').set(as()).send({ name: 'Sneaky', ...times, workerId: stranger.id });
      expect(r.status).toBe(404);
      expect(await prisma.shift.count({ where: { name: 'Sneaky' } })).toBe(0);
    } finally {
      await prisma.organization.delete({ where: { id: other.id } });
    }
  });

  it('lists shifts at the same time in the order they were added, even after an edit', async () => {
    const times = later(-1);
    const ids: string[] = [];
    for (const name of ['First', 'Second', 'Third']) ids.push((await request(app).post('/api/shifts').set(as()).send({ name, ...times })).body.id);
    await request(app).patch(`/api/shifts/${ids[0]}?force=true`).set(as()).send({ notes: 'edited' });
    const list = (await request(app).get('/api/shifts').query({ from: times.startUtc.toISOString(), to: times.endUtc.toISOString() }).set(as())).body as { id: string }[];
    expect(list.map((s) => s.id).filter((id) => ids.includes(id))).toEqual(ids);
  });

  it('refuses a position from another business', async () => {
    const other = await prisma.organization.create({ data: { name: 'Other Business', timezone: SITE_TZ } });
    try {
      const position = await prisma.position.create({ data: { organizationId: other.id, name: 'Their secret job' } });
      const r = await request(app).post('/api/shifts').set(as()).send({ name: 'Borrowed', ...later(-2), positionId: position.id });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
      expect(await prisma.shift.count({ where: { name: 'Borrowed' } })).toBe(0);
    } finally {
      await prisma.organization.delete({ where: { id: other.id } });
    }
  });
});
