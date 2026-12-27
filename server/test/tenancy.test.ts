/**
 * Business isolation: a second business must not be able to see or change anything
 * in the Demo Business, even by guessing ids. Every endpoint that takes an id is tried.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { demoToken, fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const FAR = { from: '2000-01-01T00:00:00Z', to: '2100-01-01T00:00:00Z' };

let demo = '';
let rival = '';
// Real ids from the Demo Business that the rival will try to use.
const ids = { worker: '', shift: '', assignment: '', template: '', timeOff: '', admin: '' };

beforeAll(async () => {
  demo = await demoToken('supervisor');
  // A new business signs up through the normal onboarding flow.
  fakeAdmin.addUser('rival-auth', 'owner@rival.example', true);
  rival = await tokenFor('rival-auth', 'owner@rival.example');
  const created = await request(app)
    .post('/api/auth/onboarding')
    .set(as(rival))
    // Weeks start on Monday here so the Monday-based week below is valid (the default is Sunday).
    .send({ businessName: 'Rival Cafe', yourName: 'Rae Rival', timezone: 'America/New_York', weekStartsOn: 1 });
  expect(created.status).toBe(201);

  const worker = await prisma.worker.findFirstOrThrow({ where: { organizationId: 'org_demo', name: 'Hank Miller' }, include: { timeOff: true } });
  // Other test files call people out in the same data, so ask for one that's still on.
  const assignment = await prisma.assignment.findFirstOrThrow({ where: { organizationId: 'org_demo', status: 'ASSIGNED' } });
  ids.worker = worker.id;
  ids.timeOff = worker.timeOff[0].id;
  ids.assignment = assignment.id;
  ids.shift = assignment.shiftId;
  ids.template = (await prisma.shiftTemplate.findFirstOrThrow({ where: { organizationId: 'org_demo' } })).id;
  ids.admin = (await prisma.user.findFirstOrThrow({ where: { organizationId: 'org_demo', role: 'SUPERVISOR' } })).id;
});

describe('a new business starts empty, with its own templates and time zone', () => {
  it('sees no Demo Business data in any list', async () => {
    expect((await request(app).get('/api/workers').set(as(rival))).body).toEqual([]);
    expect((await request(app).get('/api/shifts').query(FAR).set(as(rival))).body).toEqual([]);
    const admins = (await request(app).get('/api/admin/users').set(as(rival))).body;
    expect(admins.map((a: { email: string }) => a.email)).toEqual(['owner@rival.example']);
    const audit = (await request(app).get('/api/admin/audit').set(as(rival))).body;
    expect(audit.map((a: { action: string }) => a.action)).toEqual(['business.create']);
    expect((await request(app).get('/api/admin/notifications').set(as(rival))).body).toEqual([]);
    const report = (await request(app).get('/api/reports/weekly').set(as(rival))).body;
    expect(report.workers).toEqual([]);
    expect(report.openShifts).toBe(0);
    const csv = (await request(app).get('/api/reports/export/csv').query(FAR).set(as(rival))).text;
    expect(csv.split('\r\n')).toHaveLength(1); // header only
    const summary = (await request(app).get('/api/admin/data-summary').set(as(rival))).body;
    expect(summary).toMatchObject({ workers: 0, shifts: 0, assignments: 0, demoDataPresent: false });
  });

  it('has its own copy of the default templates (different ids) and its own rules and time zone', async () => {
    const mine = (await request(app).get('/api/templates').set(as(rival))).body;
    expect(mine.templates).toHaveLength(19);
    expect(mine.chain.ok).toBe(true);
    expect(mine.templates.map((t: { id: string }) => t.id)).not.toContain(ids.template);
    expect((await request(app).get('/api/admin/settings').set(as(rival))).body.gapPolicy).toBe('warn');
    expect((await request(app).get('/api/auth/me').set(as(rival))).body.user).toMatchObject({
      organizationName: 'Rival Cafe',
      tz: 'America/New_York',
      isOwner: true,
      role: 'SUPERVISOR',
    });
  });

  it('can generate and staff its own week; the Demo Business never sees it', async () => {
    const gen = await request(app).post('/api/weeks/2030-01-07/generate').set(as(rival));
    expect(gen.body.created).toBe(19);
    const w = (await request(app).post('/api/workers').set(as(rival)).send({ name: 'Rita Barista' })).body;
    const shifts = (await request(app).get('/api/shifts').query({ from: '2030-01-07T00:00:00Z', to: '2030-01-15T00:00:00Z' }).set(as(rival))).body;
    expect((await request(app).post(`/api/shifts/${shifts[0].id}/assignments`).set(as(rival)).send({ workerId: w.id })).status).toBe(201);
    // Times are generated in the rival's time zone: Monday 8am New York = 13:00 UTC in January.
    expect(shifts[0].startUtc).toBe('2030-01-07T13:00:00.000Z');
    const demoShifts = (await request(app).get('/api/shifts').query({ from: '2030-01-07T00:00:00Z', to: '2030-01-15T00:00:00Z' }).set(as(demo))).body;
    expect(demoShifts).toEqual([]);
    const demoWorkers = (await request(app).get('/api/workers').set(as(demo))).body.map((x: { name: string }) => x.name);
    expect(demoWorkers).not.toContain('Rita Barista');
  });
});

describe('guessing another business’s ids gets 404 and changes nothing', () => {
  const tries: [string, string, (() => object) | null][] = [
    ['put', '/api/workers/:worker', () => ({ name: 'Hacked' })],
    ['delete', '/api/workers/:worker', null],
    ['delete', '/api/workers/:worker/permanent?force=true', null],
    ['post', '/api/workers/:worker/timeoff', () => ({ startUtc: '2030-01-01T00:00:00Z', endUtc: '2030-01-02T00:00:00Z' })],
    ['delete', '/api/workers/:worker/timeoff/:timeOff', null],
    ['post', '/api/workers/:worker/invite', null],
    ['post', '/api/workers/:worker/send-password-reset', null],
    ['delete', '/api/workers/:worker/sign-in', null],
    ['patch', '/api/shifts/:shift?force=true', () => ({ name: 'Hacked' })],
    ['delete', '/api/shifts/:shift?force=true', null],
    ['get', '/api/shifts/:shift/candidates', null],
    ['post', '/api/shifts/:shift/assignments', () => ({ workerId: ids.worker })],
    ['patch', '/api/assignments/:assignment?force=true', () => ({ actualEndUtc: null })],
    ['delete', '/api/assignments/:assignment?force=true', null],
    ['post', '/api/assignments/:assignment/callout', () => ({ reason: 'x' })],
    ['put', '/api/templates/:template', () => ({ name: 'Hacked' })],
    ['delete', '/api/templates/:template', null],
    ['post', '/api/admin/users/:admin/send-password-reset', null],
    ['delete', '/api/admin/users/:admin', null],
  ];

  for (const [method, pattern, body] of tries) {
    it(`${method.toUpperCase()} ${pattern}`, async () => {
      const url = pattern.replace(/:(\w+)/g, (_m, k: keyof typeof ids) => ids[k]);
      const r = request(app)[method as 'get'](url).set(as(rival));
      const res = body ? await r.send(body()) : await r;
      expect(res.status).toBe(404);
    });
  }

  it('cannot put its own worker on a Demo shift, or a Demo worker on its own shift', async () => {
    const mine = (await request(app).post('/api/workers').set(as(rival)).send({ name: 'Rob' })).body;
    expect((await request(app).post(`/api/shifts/${ids.shift}/assignments`).set(as(rival)).send({ workerId: mine.id })).status).toBe(404);
    const myShift = (await request(app).get('/api/shifts').query({ from: '2030-01-07T00:00:00Z', to: '2030-01-15T00:00:00Z' }).set(as(rival))).body[1];
    expect((await request(app).post(`/api/shifts/${myShift.id}/assignments`).set(as(rival)).send({ workerId: ids.worker })).status).toBe(404);
  });

  it('cannot swap its assignment with a Demo assignment', async () => {
    const myAssignment = await prisma.assignment.findFirstOrThrow({ where: { organization: { name: 'Rival Cafe' } } });
    const res = await request(app).post('/api/assignments/swap').set(as(rival)).send({ a: myAssignment.id, b: ids.assignment });
    expect(res.status).toBe(404);
  });

  it("Start fresh in one business doesn't touch the other", async () => {
    const before = await prisma.worker.count({ where: { organizationId: 'org_demo' } });
    const res = await request(app).post('/api/admin/reset-data').set(as(rival)).send({ confirm: 'DELETE ALL DATA' });
    expect(res.status).toBe(200);
    expect(await prisma.worker.count({ where: { organizationId: 'org_demo' } })).toBe(before);
    expect((await request(app).get('/api/admin/users').set(as(demo))).status).toBe(200);
  });

  it('the Demo Business data is exactly as it was', async () => {
    const hank = await prisma.worker.findUniqueOrThrow({ where: { id: ids.worker }, include: { timeOff: true, user: true } });
    expect(hank).toMatchObject({ name: 'Hank Miller', active: true });
    expect(hank.timeOff).toHaveLength(1);
    expect(hank.user?.authUserId).toBe('demo-auth-hank');
    expect(await prisma.shift.findUnique({ where: { id: ids.shift } })).not.toBeNull();
    expect(await prisma.assignment.findUnique({ where: { id: ids.assignment } })).toMatchObject({ status: 'ASSIGNED' });
    expect((await prisma.shiftTemplate.findUniqueOrThrow({ where: { id: ids.template } })).name).not.toBe('Hacked');
    expect(await prisma.user.findUnique({ where: { id: ids.admin } })).not.toBeNull();
  });
});
