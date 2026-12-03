import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { execSync } from 'node:child_process';
import { DateTime } from 'luxon';
import { SITE_TZ } from '@shift/core';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { demoToken } from './auth-helpers';

/** Record keeping: adding a shift on a past day and putting a worker on it. */
const app = createApp();
let sup = '';
const as = () => ({ Authorization: `Bearer ${sup}` });
/** A Saturday 10am–2pm about `weeks` weeks from now: Alice (weekdays only) isn't available then. */
const saturday = (weeks: number) => {
  const start = DateTime.now().setZone(process.env.SITE_TZ ?? SITE_TZ).plus({ weeks }).set({ weekday: 6, hour: 10, minute: 0, second: 0, millisecond: 0 });
  return { startUtc: start.toJSDate(), endUtc: start.plus({ hours: 4 }).toJSDate() };
};

beforeAll(async () => {
  sup = await demoToken('supervisor');
});
afterAll(() => {
  execSync('npx tsx prisma/seed.ts', { env: process.env, stdio: 'ignore' });
});

describe('past shifts', () => {
  it('an admin can add a shift on a past day and assign a worker to it, without an "open shift" email', async () => {
    const created = await request(app).post('/api/shifts').set(as()).send({ name: 'Covered for Dana', ...saturday(-3) });
    expect(created.status).toBe(201);
    expect(await prisma.notification.count({ where: { shiftId: created.body.id } })).toBe(0);

    // Alice isn't normally available then: for a past shift that's a warning, not a block.
    const workers = (await request(app).get('/api/workers').set(as())).body as { id: string; name: string }[];
    const alice = workers.find((w) => w.name === 'Alice Johnson')!;
    const cands = (await request(app).get(`/api/shifts/${created.body.id}/candidates`).set(as())).body as { workerId: string; eligible: boolean }[];
    expect(cands.find((c) => c.workerId === alice.id)?.eligible).toBe(true);

    const a = await request(app).post(`/api/shifts/${created.body.id}/assignments`).set(as()).send({ workerId: alice.id });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.warnings.map((w: { code: string }) => w.code)).toContain('UNAVAILABLE');

    // Still blocked: putting the same person on it twice.
    const again = await request(app).post(`/api/shifts/${created.body.id}/assignments`).set(as()).send({ workerId: alice.id });
    expect(again.status).toBe(422);
  });

  it('the same availability rule still blocks a future shift', async () => {
    const s = await request(app).post('/api/shifts').set(as()).send({ name: 'Later', ...saturday(3) });
    const workers = (await request(app).get('/api/workers').set(as())).body as { id: string; name: string }[];
    const alice = workers.find((w) => w.name === 'Alice Johnson')!;
    const a = await request(app).post(`/api/shifts/${s.body.id}/assignments`).set(as()).send({ workerId: alice.id });
    expect(a.status).toBe(422);
  });

  it('a future extra shift still emails the admins that it is open', async () => {
    const created = await request(app).post('/api/shifts').set(as()).send({ name: 'Inventory', ...saturday(5) });
    expect(created.status).toBe(201);
    expect(await prisma.notification.count({ where: { shiftId: created.body.id, kind: 'OPEN' } })).toBeGreaterThan(0);
  });
});
