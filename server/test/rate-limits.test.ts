/**
 * Rate limits, security headers and readable validation messages.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../src/app';
import { describeZodError, prisma } from '../src/infra';
import { RULES, hit, setRateLimitsEnabled, tooManyMessage } from '../src/rateLimit';
import { fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });

let owner = '';
let orgId = '';

beforeAll(async () => {
  fakeAdmin.addUser('rl-owner', 'owner@ratelimit.example', true);
  owner = await tokenFor('rl-owner', 'owner@ratelimit.example');
  const created = await request(app)
    .post('/api/auth/onboarding')
    .set(as(owner))
    .send({ businessName: 'Limit Bakery', yourName: 'Rita Limits', timezone: 'America/Chicago' });
  expect(created.status).toBe(201);
  orgId = (await prisma.user.findFirstOrThrow({ where: { email: 'owner@ratelimit.example' } })).organizationId;
});

afterEach(() => setRateLimitsEnabled(false));

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } });
  await prisma.$disconnect();
});

describe('rate limits', () => {
  it('slow down repeated exports with a clear message, per person', async () => {
    setRateLimitsEnabled(true);
    const limit = RULES.find((r) => r.name === 'exports')!.limit;
    for (let i = 0; i < limit; i++) {
      const ok = await request(app).get('/api/reports/export/csv').set(as(owner));
      expect(ok.status).not.toBe(429);
    }
    const over = await request(app).get('/api/reports/export/csv').set(as(owner));
    expect(over.status).toBe(429);
    expect(over.body).toMatchObject({ code: 'RATE_LIMITED', error: expect.stringMatching(/^Too many tries\. Please wait \d+ minutes? and try again\.$/) });
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);

    // Someone else's allowance is untouched.
    fakeAdmin.addUser('rl-other', 'other@ratelimit.example', true);
    const other = await tokenFor('rl-other', 'other@ratelimit.example');
    const theirs = await request(app).get('/api/reports/export/csv').set(as(other));
    expect(theirs.status).not.toBe(429);

    // Calls outside the rule are not limited.
    expect((await request(app).get('/api/workers').set(as(owner))).status).toBe(200);
  });

  it('limit business sign-ups too (counted before the person has a business)', async () => {
    setRateLimitsEnabled(true);
    fakeAdmin.addUser('rl-new', 'new@ratelimit.example', true);
    const fresh = await tokenFor('rl-new', 'new@ratelimit.example');
    const limit = RULES.find((r) => r.name === 'business-signup')!.limit;
    for (let i = 0; i < limit; i++) {
      // An empty body is refused as invalid; it still counts as a try.
      expect((await request(app).post('/api/auth/onboarding').set(as(fresh)).send({})).status).toBe(400);
    }
    expect((await request(app).post('/api/auth/onboarding').set(as(fresh)).send({})).status).toBe(429);
  });

  it('a signed-out call is refused as not signed in, without counting', async () => {
    setRateLimitsEnabled(true);
    for (let i = 0; i < 40; i++) expect((await request(app).get('/api/reports/export/csv')).status).toBe(401);
  });

  it('match the calls they are meant for', () => {
    const name = (method: string, path: string) => RULES.find((r) => r.method === method && r.path.test(path))?.name;
    expect(name('POST', '/api/me/clock')).toBe('clock');
    expect(name('GET', '/api/me/clock')).toBeUndefined();
    expect(name('POST', '/api/me/time-off')).toBe('requests');
    expect(name('POST', '/api/me/shift-requests')).toBe('requests');
    expect(name('POST', '/api/me/assignments/abc/callout')).toBe('requests');
    expect(name('POST', '/api/workers/abc/invite')).toBe('emails');
    expect(name('POST', '/api/workers/abc/send-password-reset')).toBe('emails');
    expect(name('POST', '/api/admin/users')).toBe('emails');
    expect(name('POST', '/api/admin/users/abc/send-password-reset')).toBe('emails');
    expect(name('GET', '/api/reports/earnings/export/csv')).toBe('exports');
    expect(name('GET', '/api/reports/export/pdf')).toBe('exports');
    expect(name('GET', '/api/reports/weekly')).toBeUndefined();
    expect(name('POST', '/api/admin/reset-data')).toBe('clear-data');
    expect(name('POST', '/api/admin/delete-business')).toBe('delete-business');
    expect(name('POST', '/api/push/subscriptions')).toBe('push');
    expect(name('POST', '/api/push/test')).toBe('push');
    expect(name('DELETE', '/api/push/subscriptions')).toBeUndefined();
    expect(name('POST', '/api/auth/onboarding')).toBe('business-signup');
  });

  it('start counting again once the window has passed', () => {
    setRateLimitsEnabled(true);
    const rule = { name: 'unit', method: 'POST', path: /x/, limit: 2, windowMs: 60_000 };
    const t0 = 1_000_000;
    expect(hit(rule, 'p', t0)).toBeNull();
    expect(hit(rule, 'p', t0 + 1)).toBeNull();
    expect(hit(rule, 'p', t0 + 2)?.retryAfterSec).toBe(60);
    expect(hit(rule, 'p', t0 + 60_001)).toBeNull();
  });

  it('say how long to wait in plain words', () => {
    expect(tooManyMessage(20)).toBe('Too many tries. Please wait a minute and try again.');
    expect(tooManyMessage(60)).toBe('Too many tries. Please wait 1 minute and try again.');
    expect(tooManyMessage(1500)).toBe('Too many tries. Please wait 25 minutes and try again.');
  });
});

describe('security headers', () => {
  it('are on every response, and Express is not announced', async () => {
    for (const path of ['/api/health', '/api/workers']) {
      const res = await request(app).get(path);
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.headers['content-security-policy']).toBe("frame-ancestors 'none'");
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(res.headers['permissions-policy']).toContain('camera=()');
      expect(res.headers['x-powered-by']).toBeUndefined();
    }
  });
});

describe('validation messages', () => {
  it('name the field and the limit', () => {
    const schema = z.object({ notes: z.string().max(1000), workerId: z.string().min(1), when: z.string().regex(/^\d+$/, 'Use digits') });
    const msg = (body: unknown) => {
      const r = schema.safeParse(body);
      return r.success ? '' : describeZodError(r.error);
    };
    expect(msg({ notes: 'x'.repeat(1001), workerId: 'a', when: '1' })).toBe('Notes is too long (at most 1000 characters).');
    expect(msg({ notes: '', workerId: '', when: '1' })).toBe('Worker can’t be empty.');
    expect(msg({ notes: '', workerId: 'a', when: 'x' })).toBe('Invalid input: When. Use digits');
  });

  it('reach people through the API', async () => {
    const res = await request(app).put('/api/admin/business').set(as(owner)).send({ name: 'x'.repeat(500) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/too long \(at most \d+ characters\)/);
  });
});
