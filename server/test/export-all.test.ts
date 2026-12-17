/**
 * "Download all data" (GET /api/admin/export): one zip with everything a business has.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { strFromU8, unzipSync } from 'fflate';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { EXPORT_FORMAT, toCsv } from '../src/routes/exportAll';
import { fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });

let owner = '';
let otherOwner = '';
let orgId = '';
let otherOrgId = '';

async function makeBusiness(key: string, email: string, businessName: string) {
  fakeAdmin.addUser(key, email, true);
  const token = await tokenFor(key, email);
  const res = await request(app)
    .post('/api/auth/onboarding')
    .set(as(token))
    .send({ businessName, yourName: `${businessName} Owner`, timezone: 'America/Chicago' });
  expect(res.status).toBe(201);
  const id = (await prisma.user.findFirstOrThrow({ where: { email } })).organizationId;
  return { token, id };
}

/** supertest: collect the binary body. */
const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
  const stream = res as unknown as NodeJS.ReadableStream;
  const chunks: Buffer[] = [];
  stream.on('data', (c: Buffer) => chunks.push(c));
  stream.on('end', () => cb(null, Buffer.concat(chunks)));
};

beforeAll(async () => {
  ({ token: owner, id: orgId } = await makeBusiness('exp-owner', 'owner@export.example', 'Export Deli'));
  ({ token: otherOwner, id: otherOrgId } = await makeBusiness('exp-other', 'owner@other-export.example', 'Other Deli'));
  const w = await request(app)
    .post('/api/workers')
    .set(as(owner))
    .send({ name: '=HYPERLINK("http://evil")', phone: '555-0100', email: 'pat@export.example' });
  expect(w.status).toBe(201);
  const other = await request(app).post('/api/workers').set(as(otherOwner)).send({ name: 'Somebody Else' });
  expect(other.status).toBe(201);
  // A legacy password hash must never leave the server.
  await prisma.user.updateMany({ where: { organizationId: orgId }, data: { passwordHash: 'legacy-hash-SECRET' } });
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: [orgId, otherOrgId] } } });
  await prisma.$disconnect();
});

describe('download all data', () => {
  it('is a zip with a complete JSON copy, spreadsheet files and a readme', async () => {
    const res = await request(app).get('/api/admin/export').set(as(owner)).buffer(true).parse(binary);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="export-deli-all-data-\d{4}-\d{2}-\d{2}\.zip"$/);
    expect(res.headers['cache-control']).toBe('no-store');

    const files = unzipSync(new Uint8Array(res.body as Buffer));
    expect(Object.keys(files).sort()).toEqual(
      ['README.txt', 'export.json', 'shift-requests.csv', 'shifts.csv', 'time-off.csv', 'time-punches.csv', 'workers.csv'].sort(),
    );

    const data = JSON.parse(strFromU8(files['export.json']));
    expect(data).toMatchObject({ format: EXPORT_FORMAT, version: 1, business: { id: orgId, name: 'Export Deli' } });
    // Every table is there, even the empty ones.
    for (const t of ['users', 'workers', 'availability', 'wageRates', 'positions', 'shiftTemplates', 'shifts', 'assignments', 'timeOff', 'shiftRequests', 'timePunches', 'holidays', 'settings', 'alerts', 'notifications', 'auditLog']) {
      expect(Array.isArray(data.tables[t]), t).toBe(true);
      expect(data.counts[t]).toBe(data.tables[t].length);
    }
    expect(data.tables.workers.map((w: { name: string }) => w.name)).toEqual(['=HYPERLINK("http://evil")']);
    expect(data.tables.users[0]).toMatchObject({ email: 'owner@export.example', isOwner: true });

    // Only this business, and no password hashes.
    const all = strFromU8(files['export.json']);
    expect(all).not.toContain('Somebody Else');
    expect(all).not.toContain('legacy-hash-SECRET');
    expect(all).not.toContain('passwordHash');

    // The spreadsheet copy can't run a formula from a name.
    const workers = strFromU8(files['workers.csv']).split('\r\n');
    expect(workers[0]).toBe('id,name,email,phone,active,max_weekly_hours,notes');
    expect(workers[1]).toContain(`"'=HYPERLINK(""http://evil"")"`);

    expect(strFromU8(files['README.txt'])).toContain('America/Chicago');
  });

  it('is recorded in the activity log', async () => {
    const entry = await prisma.auditLog.findFirst({ where: { organizationId: orgId, action: 'data.export' }, orderBy: { createdAt: 'desc' } });
    expect(entry?.summary).toBe('Downloaded all business data');
    expect(JSON.parse(entry!.after!)).toMatchObject({ workers: 1 });
  });

  it('needs an admin sign-in', async () => {
    expect((await request(app).get('/api/admin/export')).status).toBe(401);
  });
});

describe('CSV', () => {
  it('quotes commas, quotes and line breaks, and defuses formulas', () => {
    expect(toCsv(['a', 'b'], [['x,y', 'say "hi"'], ['line\nbreak', '+1'], ['-5', '@me'], [null, new Date('2026-01-02T03:04:05Z')]])).toBe(
      'a,b\r\n"x,y","say ""hi"""\r\n"line\nbreak",\'+1\r\n\'-5,\'@me\r\n,2026-01-02T03:04:05.000Z\r\n',
    );
  });
});
