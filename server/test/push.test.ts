/**
 * Push alerts: turning them on and off per device, who receives what, and cleanup of
 * devices the push service says are gone. The real push service is replaced by a recorder.
 * Uses its own businesses so the Demo Business other tests rely on is untouched.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { addDays } from '@shift/core';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { setPushSender, type PushTarget } from '../src/push';
import { fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const TZ = 'America/Chicago';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });

interface Sent {
  endpoint: string;
  title: string;
  body: string;
  url: string;
  kind?: string;
}
let sent: Sent[] = [];
/** Endpoint -> status code the fake push service answers with (default 201). */
let answers = new Map<string, number>();

function recorder() {
  setPushSender(async (target: PushTarget, payload: string) => {
    const status = answers.get(target.endpoint) ?? 201;
    if (status >= 400) throw Object.assign(new Error('push failed'), { statusCode: status });
    sent.push({ endpoint: target.endpoint, ...JSON.parse(payload) });
    return { statusCode: status };
  });
}

const sub = (name: string) => ({ endpoint: `https://push.example/${name}`, keys: { p256dh: `p256-${name}`, auth: `auth-${name}` } });
const to = (name: string) => sent.filter((s) => s.endpoint === sub(name).endpoint);

let owner = '';
let worker = '';
let rival = '';
let orgId = '';
let rivalOrgId = '';
let workerId = '';

async function onboard(key: string, business: string) {
  fakeAdmin.addUser(`push-${key}`, `${key}@push.example`, true);
  const token = await tokenFor(`push-${key}`, `${key}@push.example`);
  const res = await request(app).post('/api/auth/onboarding').set(as(token)).send({ businessName: business, yourName: `${key} Owner`, timezone: TZ });
  expect(res.status).toBe(201);
  return { token, orgId: res.body.user.organizationId as string };
}

beforeAll(async () => {
  ({ token: owner, orgId } = await onboard('opal', 'Push Pantry'));
  ({ token: rival, orgId: rivalOrgId } = await onboard('rex', 'Rival Roasters'));
  const w = await prisma.worker.create({ data: { organizationId: orgId, name: 'Wren Worker', email: 'wren@push.example' } });
  workerId = w.id;
  await prisma.user.create({ data: { organizationId: orgId, authUserId: 'push-wren', email: 'wren@push.example', name: 'Wren Worker', role: 'WORKER', workerId: w.id } });
  fakeAdmin.addUser('push-wren', 'wren@push.example', true);
  worker = await tokenFor('push-wren', 'wren@push.example');
});

afterEach(() => {
  setPushSender(null);
  sent = [];
  answers = new Map();
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: [orgId, rivalOrgId] } } });
});

const subscribe = (token: string, which: string, s: object) => request(app).post('/api/push/subscriptions').set(as(token)).send({ app: which, subscription: s });

describe('when push alerts are not set up on the server', () => {
  it('reports no key and refuses to turn alerts on', async () => {
    const key = await request(app).get('/api/push/key').set(as(owner));
    expect(key.status).toBe(200);
    expect(key.body.publicKey).toBeNull();
    const res = await subscribe(owner, 'admin', sub('nope'));
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PUSH_NOT_CONFIGURED');
  });
});

describe('turning alerts on and off', () => {
  it('needs a signed-in person', async () => {
    expect((await request(app).get('/api/push/key')).status).toBe(401);
  });

  it('gives the public key once set up', async () => {
    recorder();
    const key = await request(app).get('/api/push/key').set(as(worker));
    expect(key.body.publicKey).toBe('test-public-key');
  });

  it('checks the device details', async () => {
    recorder();
    const bad = async (s: object) => (await subscribe(owner, 'admin', s)).status;
    expect(await bad({ endpoint: 'http://push.example/plain', keys: { p256dh: 'a', auth: 'b' } })).toBe(400);
    expect(await bad({ endpoint: 'not a url', keys: { p256dh: 'a', auth: 'b' } })).toBe(400);
    expect(await bad({ endpoint: 'https://push.example/x' })).toBe(400);
    expect((await request(app).post('/api/push/subscriptions').set(as(owner)).send({ app: 'other', subscription: sub('x') })).status).toBe(400);
  });

  it('only lets admins use the admin app and workers the worker app', async () => {
    recorder();
    expect((await subscribe(worker, 'admin', sub('wren-admin'))).status).toBe(403);
    const ownerAsWorker = await subscribe(owner, 'worker', sub('opal-worker'));
    expect(ownerAsWorker.status).toBe(403);
    expect(ownerAsWorker.body.code).toBe('NO_WORKER');
  });

  it('saves a device once, however often it is sent', async () => {
    recorder();
    expect((await subscribe(owner, 'admin', sub('opal-laptop'))).status).toBe(201);
    const again = await subscribe(owner, 'admin', sub('opal-laptop'));
    expect(again.status).toBe(201);
    expect(again.body.devices).toBe(1);
    expect(await prisma.pushSubscription.count({ where: { endpoint: sub('opal-laptop').endpoint } })).toBe(1);
  });

  it('moves a device to whoever signs in on it next', async () => {
    recorder();
    await subscribe(rival, 'admin', sub('shared-tablet'));
    await subscribe(owner, 'admin', sub('shared-tablet'));
    const row = await prisma.pushSubscription.findUnique({ where: { endpoint: sub('shared-tablet').endpoint } });
    expect(row?.organizationId).toBe(orgId);
    await request(app).delete('/api/push/subscriptions').set(as(owner)).send({ endpoint: sub('shared-tablet').endpoint });
  });

  it('only removes your own devices', async () => {
    recorder();
    await subscribe(owner, 'admin', sub('opal-phone'));
    const theirs = await request(app).delete('/api/push/subscriptions').set(as(rival)).send({ endpoint: sub('opal-phone').endpoint });
    expect(theirs.body.removed).toBe(0);
    const mine = await request(app).delete('/api/push/subscriptions').set(as(owner)).send({ endpoint: sub('opal-phone').endpoint });
    expect(mine.body.removed).toBe(1);
  });
});

describe('who gets which alert', () => {
  beforeAll(async () => {
    recorder();
    await subscribe(worker, 'worker', sub('wren-phone'));
    await subscribe(rival, 'admin', sub('rex-phone'));
    setPushSender(null);
  });

  it('a time-off request alerts this business’s admins, nobody else', async () => {
    recorder();
    const start = addDays(today(), 20, TZ);
    const res = await request(app).post('/api/me/time-off').set(as(worker)).send({ type: 'VACATION', startDate: start, endDate: start });
    expect(res.status).toBe(201);
    expect(to('opal-laptop')).toHaveLength(1);
    expect(to('opal-laptop')[0]).toMatchObject({ url: '/time-off', kind: 'TIME_OFF' });
    expect(to('rex-phone')).toHaveLength(0);
    expect(to('wren-phone')).toHaveLength(0);

    sent = [];
    const ok = await request(app).post(`/api/time-off/${res.body.id}/approve`).set(as(owner)).send({});
    expect(ok.status).toBe(200);
    expect(to('wren-phone')).toHaveLength(1);
    expect(to('wren-phone')[0].url).toBe('/?screen=alerts');
    expect(to('wren-phone')[0].title).toMatch(/approved/i);
    expect(to('opal-laptop')).toHaveLength(0);
  });

  it('nothing goes to a worker who turned Notifications off', async () => {
    await prisma.worker.update({ where: { id: workerId }, data: { appAlertsEnabled: false } });
    recorder();
    const start = addDays(today(), 25, TZ);
    const res = await request(app).post('/api/me/time-off').set(as(worker)).send({ type: 'VACATION', startDate: start, endDate: start });
    sent = [];
    await request(app).post(`/api/time-off/${res.body.id}/deny`).set(as(owner)).send({});
    expect(to('wren-phone')).toHaveLength(0);
    await prisma.worker.update({ where: { id: workerId }, data: { appAlertsEnabled: true } });
  });

  it('forgets devices the push service says are gone, keeps ones that failed for a moment', async () => {
    recorder();
    await subscribe(owner, 'admin', sub('opal-old-phone'));
    answers.set(sub('opal-old-phone').endpoint, 410);
    answers.set(sub('opal-laptop').endpoint, 500);
    const start = addDays(today(), 30, TZ);
    const res = await request(app).post('/api/me/time-off').set(as(worker)).send({ type: 'VACATION', startDate: start, endDate: start });
    expect(res.status).toBe(201); // a failing push never breaks the request
    expect(await prisma.pushSubscription.count({ where: { endpoint: sub('opal-old-phone').endpoint } })).toBe(0);
    expect(await prisma.pushSubscription.count({ where: { endpoint: sub('opal-laptop').endpoint } })).toBe(1);
  });

  it('sends a test alert to your own devices only', async () => {
    recorder();
    const res = await request(app).post('/api/push/test').set(as(worker)).send({ app: 'worker' });
    expect(res.status).toBe(200);
    expect(res.body.devices).toBe(1);
    expect(sent.map((s) => s.endpoint)).toEqual([sub('wren-phone').endpoint]);
    const none = await request(app).post('/api/push/test').set(as(rival)).send({ app: 'worker' });
    expect(none.status).toBe(403);
  });

  it('a test alert says so when the push service rejected the device, then asks to turn alerts on', async () => {
    recorder();
    answers.set(sub('wren-phone').endpoint, 410);
    const gone = await request(app).post('/api/push/test').set(as(worker)).send({ app: 'worker' });
    expect(gone.status).toBe(409);
    expect(gone.body.code).toBe('DEVICE_GONE');
    expect(await prisma.pushSubscription.count({ where: { endpoint: sub('wren-phone').endpoint } })).toBe(0);
    const none = await request(app).post('/api/push/test').set(as(worker)).send({ app: 'worker' });
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('NO_DEVICES');
    answers.delete(sub('wren-phone').endpoint);
    await subscribe(worker, 'worker', sub('wren-phone'));
  });

  it('removes a business’s devices when the business is deleted', async () => {
    expect(await prisma.pushSubscription.count({ where: { organizationId: rivalOrgId } })).toBeGreaterThan(0);
    await prisma.organization.delete({ where: { id: rivalOrgId } });
    expect(await prisma.pushSubscription.count({ where: { organizationId: rivalOrgId } })).toBe(0);
    expect(await prisma.pushSubscription.count({ where: { endpoint: sub('rex-phone').endpoint } })).toBe(0);
  });
});
