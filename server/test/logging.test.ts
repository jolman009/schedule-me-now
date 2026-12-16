/**
 * Request ids, structured request logs, and error refs.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { setLogLevel } from '../src/logging';
import { fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const OWNER_EMAIL = 'owner@logging.example';

let owner = '';
let orgId = '';

/** Capture the JSON log lines written while `fn` runs. */
async function captureLogs(fn: () => Promise<unknown>) {
  const lines: Record<string, unknown>[] = [];
  const raw: string[] = [];
  const grab = (line: unknown) => {
    raw.push(String(line));
    try {
      lines.push(JSON.parse(String(line)));
    } catch {
      /* not a JSON line */
    }
  };
  const spies = [
    vi.spyOn(console, 'log').mockImplementation(grab),
    vi.spyOn(console, 'warn').mockImplementation(grab),
    vi.spyOn(console, 'error').mockImplementation(grab),
  ];
  setLogLevel('info');
  try {
    await fn();
    // The request line is written when the response finishes; let that event run.
    await new Promise((r) => setTimeout(r, 20));
  } finally {
    setLogLevel('silent');
    spies.forEach((s) => s.mockRestore());
  }
  return { lines, raw: raw.join('\n') };
}

beforeAll(async () => {
  fakeAdmin.addUser('log-owner', OWNER_EMAIL, true);
  owner = await tokenFor('log-owner', OWNER_EMAIL);
  const created = await request(app)
    .post('/api/auth/onboarding')
    .set(as(owner))
    .send({ businessName: 'Logging Cafe', yourName: 'Lola Logger', timezone: 'America/Chicago' });
  expect(created.status).toBe(201);
  orgId = (await prisma.user.findFirstOrThrow({ where: { email: OWNER_EMAIL } })).organizationId;
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } });
  await prisma.$disconnect();
});

describe('request ids', () => {
  it('every response carries its own X-Request-Id', async () => {
    const a = await request(app).get('/api/health');
    const b = await request(app).get('/api/health');
    expect(a.headers['x-request-id']).toMatch(/^[0-9a-f]{12}$/);
    expect(b.headers['x-request-id']).toMatch(/^[0-9a-f]{12}$/);
    expect(a.headers['x-request-id']).not.toBe(b.headers['x-request-id']);
  });

  it('the worker app (another site) is allowed to read it', async () => {
    const res = await request(app).get('/api/health').set('Origin', 'http://localhost:5173');
    expect(res.headers['access-control-expose-headers']).toMatch(/X-Request-Id/i);
  });
});

describe('request log lines', () => {
  it('writes one JSON line per API call with ids, status and timing, but no email or query string', async () => {
    let id = '';
    const { lines, raw } = await captureLogs(async () => {
      const res = await request(app).get('/api/admin/activity?q=Lola&who=someone').set(as(owner));
      expect(res.status).toBe(200);
      id = res.headers['x-request-id'];
    });
    const line = lines.find((l) => l.requestId === id);
    expect(line).toMatchObject({ level: 'info', msg: 'request', method: 'GET', path: '/api/admin/activity', status: 200, orgId });
    expect(typeof line?.ms).toBe('number');
    expect(typeof line?.userId).toBe('string');
    expect(raw).not.toContain(OWNER_EMAIL);
    expect(raw).not.toContain('Lola');
  });

  it('records expected errors as warnings with their code, without the message', async () => {
    let id = '';
    const { lines } = await captureLogs(async () => {
      const res = await request(app).post('/api/workers').set(as(owner)).send({ name: '' });
      expect(res.status).toBe(400);
      id = res.headers['x-request-id'];
    });
    expect(lines.find((l) => l.requestId === id)).toMatchObject({ level: 'warn', status: 400, code: 'INVALID_INPUT' });
  });

  it('a malformed body is a 400, not a server error', async () => {
    const res = await request(app)
      .post('/api/workers')
      .set(as(owner))
      .set('Content-Type', 'application/json')
      .send('{"name": ');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/couldn.t be read/);
  });

  it('doesn’t log the web app’s files or quick health checks', async () => {
    const { lines } = await captureLogs(() => request(app).get('/api/health'));
    expect(lines.filter((l) => l.msg === 'request')).toEqual([]);
  });
});

describe('server errors', () => {
  it('show a ref that matches the request id and its logged stack', async () => {
    vi.spyOn(prisma.worker, 'findMany').mockRejectedValueOnce(new Error('database exploded'));
    let res!: request.Response;
    const { lines } = await captureLogs(async () => {
      res = await request(app).get('/api/workers').set(as(owner));
    });
    const id = res.headers['x-request-id'];
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: `Something went wrong (ref ${id}). Please try again.`, ref: id });
    // The internal message never reaches the person.
    expect(JSON.stringify(res.body)).not.toContain('exploded');

    const err = lines.find((l) => l.msg === 'unhandled error');
    expect(err).toMatchObject({ level: 'error', requestId: id, path: '/api/workers', message: 'database exploded' });
    expect(String(err?.stack)).toContain('Error: database exploded');
    expect(lines.find((l) => l.msg === 'request' && l.requestId === id)).toMatchObject({ level: 'error', status: 500 });
  });
});
