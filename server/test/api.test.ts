import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { addDays, fmtRange, localWallToUtc, weekStartMonday, SITE_TZ } from '@shift/core';
import { createApp } from '../src/app';
import { demoToken, strangerKey, tokenFor } from './auth-helpers';

const app = createApp();
const week1 = weekStartMonday(new Date(), SITE_TZ);
const week2 = addDays(week1, 7);
const at = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return localWallToUtc(date, h * 60 + m).toISOString();
};
const range = (monday: string) => ({ from: at(monday, '08:00'), to: at(addDays(monday, 7), '08:00') });

let token = '';
let workerToken = '';
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  token = await demoToken('supervisor');
  workerToken = await demoToken('ben');
});

describe('auth & roles', () => {
  it('rejects missing, forged, expired and anonymous tokens, and keeps workers read-only', async () => {
    expect((await request(app).get('/api/workers')).status).toBe(401);
    const forged = await tokenFor('demo-auth-supervisor', 'supervisor@example.com', { key: strangerKey });
    expect((await request(app).get('/api/workers').set({ Authorization: `Bearer ${forged}` })).status).toBe(401);
    const expired = await tokenFor('demo-auth-supervisor', 'supervisor@example.com', { expiresIn: '-1m' });
    expect((await request(app).get('/api/workers').set({ Authorization: `Bearer ${expired}` })).status).toBe(401);
    const otherProject = await tokenFor('demo-auth-supervisor', 'supervisor@example.com', { issuer: 'https://evil.supabase.co/auth/v1' });
    expect((await request(app).get('/api/workers').set({ Authorization: `Bearer ${otherProject}` })).status).toBe(401);
    const anon = await tokenFor('demo-auth-supervisor', 'supervisor@example.com', { isAnonymous: true });
    expect((await request(app).get('/api/workers').set({ Authorization: `Bearer ${anon}` })).status).toBe(401);
    const w = { Authorization: `Bearer ${workerToken}` };
    expect((await request(app).get('/api/shifts').query(range(week1)).set(w)).status).toBe(403);
    expect((await request(app).delete('/api/shifts/anything').set(w)).status).toBe(403);
    const mine = await request(app).get('/api/me/shifts').query(range(week1)).set(w);
    expect(mine.status).toBe(200);
    expect(mine.body.assignments.every((a: { worker: { name: string } }) => a.worker.name === 'Ben Okafor')).toBe(true);
  });
});

describe('seeded coverage', () => {
  it('week 1 shows exactly the intentional Wednesday 4pm–12am gap and the early start', async () => {
    const res = await request(app).get('/api/coverage').query(range(week1)).set(auth());
    expect(res.status).toBe(200);
    expect(res.body.gaps).toHaveLength(1);
    expect(res.body.gaps[0].label).toBe(`GAP ${fmtRange(new Date(at(addDays(week1, 2), '16:00')), new Date(at(addDays(week1, 3), '00:00')))}`);
    expect(res.body.coveragePct).toBeLessThan(100);
    expect(res.body.earlyStarts).toHaveLength(1);
    expect(res.body.earlyStarts[0]).toMatchObject({ workerName: 'Ben Okafor', minutes: 240, label: 'early start (pay/overtime review)' });
    expect(res.body.earlyStarts[0].handoffs[0]).toMatchObject({ withWorkerName: 'Carlos Ruiz', minutes: 240, planned: true });
  });

  it('week 2 (every shift filled) shows 100% coverage', async () => {
    const res = await request(app).get('/api/coverage').query(range(week2)).set(auth());
    expect(res.body.coveragePct).toBe(100);
    expect(res.body.fullyCovered).toBe(true);
  });
});

describe('gap guard', () => {
  it('warns before removing the Sunday 8pm shift, then shows the exact gap once forced', async () => {
    const shifts = (await request(app).get('/api/shifts').query(range(week2)).set(auth())).body;
    const sun = shifts.find((s: { templateId: string }) => s.templateId === 'sun-overnight');
    const warn = await request(app).delete(`/api/shifts/${sun.id}`).set(auth());
    expect(warn.status).toBe(409);
    expect(warn.body.code).toBe('GAP_WARNING');
    expect(warn.body.gaps[0].start).toBe(new Date(at(addDays(week2, 6), '20:00')).getTime());
    expect(warn.body.gaps[0].end).toBe(new Date(at(addDays(week2, 7), '08:00')).getTime());

    const ok = await request(app).delete(`/api/shifts/${sun.id}`).query({ force: 'true' }).set(auth());
    expect(ok.status).toBe(204);
    const cov = await request(app).get('/api/coverage').query(range(week2)).set(auth());
    expect(cov.body.gaps).toHaveLength(1);
    expect(cov.body.gaps[0].minutes).toBe(720);

    const audit = await request(app).get('/api/admin/audit').set(auth());
    expect(audit.body[0].action).toBe('shift.delete');
  });

  it('shortening an assignment (leaving early) is flagged with the exact gap', async () => {
    const shifts = (await request(app).get('/api/shifts').query(range(week2)).set(auth())).body;
    const wedDay = shifts.find((s: { templateId: string }) => s.templateId === 'wed-day');
    const res = await request(app)
      .patch(`/api/assignments/${wedDay.assignments[0].id}`)
      .set(auth())
      .send({ actualEndUtc: at(addDays(week2, 2), '15:00') });
    expect(res.status).toBe(409);
    expect(res.body.gaps[0].minutes).toBe(60);
  });

  it('block policy refuses even forced gap-creating changes', async () => {
    await request(app).put('/api/admin/settings').set(auth()).send({ gapPolicy: 'block' });
    const shifts = (await request(app).get('/api/shifts').query(range(week2)).set(auth())).body;
    const sat = shifts.find((s: { templateId: string }) => s.templateId === 'sat-night');
    const res = await request(app).delete(`/api/shifts/${sat.id}`).query({ force: 'true' }).set(auth());
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('GAP_BLOCKED');
    await request(app).put('/api/admin/settings').set(auth()).send({ gapPolicy: 'warn' });
  });
});

describe('assignment flow', () => {
  // These use the seeded gap in the current week (week 1). Once those shifts have ended,
  // planning rules only warn (record keeping, see past-shifts.test.ts), so later in the week
  // the checks below would test the wrong thing. Run them as if it were Monday morning.
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(at(week1, '09:00')) });
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it('fills the open shift with a ranked candidate, rejecting double-booking', async () => {
    const shifts = (await request(app).get('/api/shifts').query(range(week1)).set(auth())).body;
    const open = shifts.find((s: { templateId: string }) => s.templateId === 'wed-eve');
    expect(open.assignments).toHaveLength(0);

    const cands = (await request(app).get(`/api/shifts/${open.id}/candidates`).set(auth())).body;
    const alice = cands.find((c: { workerName: string }) => c.workerName === 'Alice Johnson');
    expect(alice.eligible).toBe(false); // works Wed 8–4 and Alice is only available until 5pm
    const best = cands.find((c: { eligible: boolean }) => c.eligible);

    const bad = await request(app).post(`/api/shifts/${open.id}/assignments`).set(auth()).send({ workerId: alice.workerId });
    expect(bad.status).toBe(422);

    const good = await request(app).post(`/api/shifts/${open.id}/assignments`).set(auth()).send({ workerId: best.workerId });
    expect(good.status).toBe(201);
    const cov = await request(app).get('/api/coverage').query(range(week1)).set(auth());
    expect(cov.body.coveragePct).toBe(100);

    const notes = (await request(app).get('/api/admin/notifications').set(auth())).body;
    expect(notes[0].kind).toBe('ASSIGNED');
  });

  it('call-out reopens the shift and suggests eligible replacements', async () => {
    const shifts = (await request(app).get('/api/shifts').query(range(week1)).set(auth())).body;
    const thuEve = shifts.find((s: { templateId: string }) => s.templateId === 'thu-eve');
    const res = await request(app).post(`/api/assignments/${thuEve.assignments[0].id}/callout`).set(auth()).send({ reason: 'Sick' });
    expect(res.status).toBe(200);
    expect(res.body.assignment.status).toBe('CALLED_OUT');
    expect(res.body.replacements.length).toBeGreaterThan(0);
    expect(res.body.replacements.map((r: { workerName: string }) => r.workerName)).not.toContain('Dana Lee');
    const cov = await request(app).get('/api/coverage').query(range(week1)).set(auth());
    expect(cov.body.gaps).toHaveLength(1);
  });
});

describe('exports', () => {
  it('produces CSV, ICS and PDF', async () => {
    const q = range(week1);
    const csv = await request(app).get('/api/reports/export/csv').query(q).set(auth());
    expect(csv.text.split('\r\n')[0]).toContain('Early start hours');
    expect(csv.text).toContain('4.00');
    const ics = await request(app).get('/api/reports/export/ics').query(q).set({ Authorization: `Bearer ${workerToken}` });
    expect(ics.text).toContain('BEGIN:VCALENDAR');
    expect(ics.text).not.toContain('Alice');
    const pdf = await request(app).get('/api/reports/export/pdf').query(q).set(auth()).buffer(true);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    const report = await request(app).get('/api/reports/weekly').query({ week: week1 }).set(auth());
    expect(report.body.totalEarlyStartHours).toBe(4);
  });
});
