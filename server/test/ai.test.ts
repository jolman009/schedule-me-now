/**
 * AI help: off until the owner agrees, every call logged with its cost, a monthly cap, and
 * request summaries that never block anything. The Claude API is replaced by a fake here.
 * Uses its own business so other tests' data is untouched.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { BetaMessage, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { addDays, localWallToUtc } from '@shift/core';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { costMicros, setAiClientForTests } from '../src/ai';
import { fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const TZ = 'America/Chicago';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });

let owner = '';
let admin2 = '';
let worker = '';
let orgId = '';
let timeOffId = '';

/** What the fake Claude API was asked, and what it answers next. */
const sent: MessageCreateParamsNonStreaming[] = [];
let next: () => Partial<BetaMessage> = () => okReply();
const okReply = (summary = 'Wes asks for vacation and is on one shift then.', model = 'claude-opus-5-5'): Partial<BetaMessage> => ({
  model,
  stop_reason: 'end_turn',
  content: [{ type: 'text', text: JSON.stringify({ summary, points: ['Front desk would have 0 of 1.', 'Ann could cover.'] }), citations: null }] as BetaMessage['content'],
  usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } as BetaMessage['usage'],
});

const fake = {
  async create(params: MessageCreateParamsNonStreaming) {
    sent.push(params);
    const reply = next();
    if (reply instanceof Error) throw reply;
    return { id: 'msg_x', type: 'message', role: 'assistant', ...reply } as BetaMessage;
  },
};

const turnOn = (extra: Record<string, unknown> = {}) =>
  request(app).put('/api/ai/settings').set(as(owner)).send({ enabled: true, agree: true, model: 'opus', monthlyCapUsd: 5, ...extra });
const summarize = (id = timeOffId, kind = 'time-off') => request(app).post('/api/ai/summary').set(as(owner)).send({ kind, id });

beforeAll(async () => {
  fakeAdmin.addUser('ai-owner', 'owner@ai.example', true);
  owner = await tokenFor('ai-owner', 'owner@ai.example');
  const created = await request(app).post('/api/auth/onboarding').set(as(owner)).send({ businessName: 'AI Shop', yourName: 'Olga Owner', timezone: TZ });
  expect(created.status).toBe(201);
  orgId = created.body.user.organizationId;

  await prisma.user.create({ data: { organizationId: orgId, authUserId: 'ai-admin2', email: 'second@ai.example', name: 'Second Admin', role: 'SUPERVISOR' } });
  fakeAdmin.addUser('ai-admin2', 'second@ai.example', true);
  admin2 = await tokenFor('ai-admin2', 'second@ai.example');

  const wes = await prisma.worker.create({ data: { organizationId: orgId, name: 'Wes Worker', email: 'wes@ai.example', phone: '555-0100' } });
  await prisma.worker.create({ data: { organizationId: orgId, name: 'Ann Able', email: 'ann@ai.example' } });
  await prisma.user.create({ data: { organizationId: orgId, authUserId: 'ai-wes', email: 'wes@ai.example', name: 'Wes Worker', role: 'WORKER', workerId: wes.id } });
  fakeAdmin.addUser('ai-wes', 'wes@ai.example', true);
  worker = await tokenFor('ai-wes', 'wes@ai.example');

  // Wes works the front desk 10 days from now and asks for that day off.
  const day = addDays(today(), 10, TZ);
  const shift = await prisma.shift.create({
    data: { organizationId: orgId, name: 'Front desk', weekStart: day, localDate: day, startUtc: localWallToUtc(day, 9 * 60, TZ), endUtc: localWallToUtc(day, 17 * 60, TZ) },
  });
  await prisma.assignment.create({ data: { organizationId: orgId, shiftId: shift.id, workerId: wes.id, status: 'ASSIGNED' } });
  const asked = await request(app).post('/api/me/time-off').set(as(worker)).send({ type: 'VACATION', startDate: day, endDate: day, notes: 'Cousin’s wedding' });
  expect(asked.status).toBe(201);
  timeOffId = asked.body.id;
});

beforeEach(() => {
  sent.length = 0;
  next = () => okReply();
  setAiClientForTests(fake);
});
afterAll(() => setAiClientForTests(null));

describe('AI help', () => {
  it('prices calls in millionths of a dollar', () => {
    // 1000 × $4 + 500 × $20 per million tokens = $0.014.
    expect(costMicros('claude-opus-5-5', { input_tokens: 1000, output_tokens: 500 })).toBe(14_000);
    expect(costMicros('claude-haiku-5-5', { input_tokens: 1000, output_tokens: 500 })).toBe(350);
    // Cache reads are cheap; an unknown model is priced high rather than free.
    expect(costMicros('claude-opus-5-5', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 10_000 })).toBe(2_000);
    expect(costMicros('some-future-model', { input_tokens: 1000, output_tokens: 0 })).toBe(5_000);
  });

  it('is unavailable without a key and off until the owner turns it on', async () => {
    setAiClientForTests(null);
    const before = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    const status = await request(app).get('/api/ai/status').set(as(owner));
    expect(status.status).toBe(200);
    expect(status.body.serverProblem).toMatch(/no Claude API key/);
    expect(status.body.settings.enabled).toBe(false);
    expect((await summarize()).body.status).toBe('SERVER');
    if (before !== undefined) process.env.ANTHROPIC_API_KEY = before;

    setAiClientForTests(fake);
    const off = await summarize();
    expect(off.status).toBe(200);
    expect(off.body.status).toBe('OFF');
    expect(sent).toHaveLength(0);
  });

  it('only lets the owner turn it on, after agreeing', async () => {
    expect((await request(app).get('/api/ai/status').set(as(worker))).status).toBe(403);
    expect((await request(app).put('/api/ai/settings').set(as(admin2)).send({ enabled: true, agree: true, model: 'opus', monthlyCapUsd: 5 })).status).toBe(403);
    const noAgree = await request(app).put('/api/ai/settings').set(as(owner)).send({ enabled: true, model: 'opus', monthlyCapUsd: 5 });
    expect(noAgree.status).toBe(400);
    const on = await turnOn();
    expect(on.status).toBe(200);
    expect(on.body.settings).toMatchObject({ enabled: true, agreedBy: 'owner@ai.example', model: 'opus' });
    const logged = await prisma.auditLog.findFirst({ where: { organizationId: orgId, entityId: 'ai' }, orderBy: { createdAt: 'desc' } });
    expect(logged?.summary).toBe('Turned AI help on');
    const status = await request(app).get('/api/ai/status').set(as(admin2));
    expect(status.body.canChange).toBe(false);
  });

  it('summarizes a waiting request from the facts, logs it, and reuses it', async () => {
    await turnOn();
    const res = await summarize();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'OK', cached: false, summary: expect.stringContaining('Wes') });
    expect(res.body.points).toHaveLength(2);

    expect(sent).toHaveLength(1);
    const p = sent[0];
    expect(p.model).toBe('claude-opus-5-5');
    expect(p.fallbacks).toBe('default');
    expect(p.betas).toContain('server-side-fallback-2026-07-01');
    expect(p.output_config).toMatchObject({ effort: 'low', format: { type: 'json_schema' } });
    const prompt = JSON.stringify(p.messages);
    expect(prompt).toContain('Wes Worker');
    expect(prompt).toContain('Front desk');
    expect(prompt).toContain('Cousin’s wedding');
    expect(prompt).toContain('Ann Able'); // could cover
    // Never contact details.
    expect(prompt).not.toContain('wes@ai.example');
    expect(prompt).not.toContain('555-0100');

    const row = await prisma.aiCall.findFirst({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' } });
    expect(row).toMatchObject({ feature: 'SUMMARY', status: 'OK', entityType: 'TimeOff', entityId: timeOffId, costMicros: 14_000, createdBy: 'owner@ai.example' });

    // Same facts: no second call.
    const again = await summarize();
    expect(again.body).toMatchObject({ status: 'OK', cached: true });
    expect(sent).toHaveLength(1);

    const calls = await request(app).get('/api/ai/calls').set(as(owner));
    expect(calls.body.calls[0]).toMatchObject({ status: 'OK', costUsd: 0.014 });
    expect(calls.body.calls[0].prompt).toContain('Wes Worker');
    const status = await request(app).get('/api/ai/status').set(as(owner));
    expect(status.body.monthSpendUsd).toBeGreaterThanOrEqual(0.01);
  });

  it('uses Haiku without fallbacks when chosen', async () => {
    await prisma.aiCall.deleteMany({ where: { organizationId: orgId } });
    await turnOn({ model: 'haiku' });
    next = () => okReply('Haiku summary.', 'claude-haiku-5-5');
    const res = await summarize();
    expect(res.body.status).toBe('OK');
    expect(sent[0].model).toBe('claude-haiku-5-5');
    expect(sent[0].fallbacks).toBeUndefined();
    const row = await prisma.aiCall.findFirst({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' } });
    expect(row?.costMicros).toBe(350);
    await turnOn();
  });

  it('records refusals, bad answers and API errors, and shows nothing for them', async () => {
    await prisma.aiCall.deleteMany({ where: { organizationId: orgId } });
    next = () => ({ ...okReply(), stop_reason: 'refusal', content: [] });
    expect((await summarize()).body).toMatchObject({ status: 'REFUSED' });

    next = () => ({ ...okReply(), content: [{ type: 'text', text: '{"summary": ""}', citations: null }] as BetaMessage['content'] });
    expect((await summarize()).body).toMatchObject({ status: 'INVALID' });

    next = () => new Error('network down') as unknown as Partial<BetaMessage>;
    expect((await summarize()).body).toMatchObject({ status: 'ERROR', message: 'Could not reach the Claude API.' });

    const rows = await prisma.aiCall.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.status)).toEqual(['REFUSED', 'INVALID', 'ERROR']);
    // None of them is reused as a summary: the next good answer is a new call.
    next = () => okReply();
    expect((await summarize()).body).toMatchObject({ status: 'OK', cached: false });
  });

  it('stops at the monthly cap, but still shows summaries already made', async () => {
    await turnOn({ monthlyCapUsd: 0.01 });
    await prisma.aiCall.deleteMany({ where: { organizationId: orgId } });
    expect((await summarize()).body.status).toBe('OK'); // $0.014: now over the cap
    expect((await summarize()).body).toMatchObject({ status: 'OK', cached: true });
    // A request with different facts would need a new call: refused with the reason.
    const day = addDays(today(), 20, TZ);
    const other = await request(app).post('/api/me/time-off').set(as(worker)).send({ type: 'PERSONAL', startDate: day, endDate: day, notes: '' });
    const capped = await summarize(other.body.id);
    expect(capped.body.status).toBe('CAP');
    expect(capped.body.message).toMatch(/this month’s \$0\.01 limit/);
    expect(sent).toHaveLength(1);
    await turnOn();
  });

  it('deletes call records after 30 days', async () => {
    const old = await prisma.aiCall.create({
      data: { organizationId: orgId, feature: 'SUMMARY', model: 'claude-opus-5-5', status: 'OK', prompt: 'old', createdAt: new Date(Date.now() - 40 * 86_400_000) },
    });
    await prisma.aiCall.deleteMany({ where: { organizationId: orgId, id: { not: old.id } } });
    await summarize();
    expect(await prisma.aiCall.findUnique({ where: { id: old.id } })).toBeNull();
  });

  it('summarizes a pickup request with the rule checks for that person', async () => {
    const day = addDays(today(), 12, TZ);
    const shift = await prisma.shift.create({
      data: { organizationId: orgId, name: 'Late close', weekStart: day, localDate: day, startUtc: localWallToUtc(day, 15 * 60, TZ), endUtc: localWallToUtc(day, 23 * 60, TZ) },
    });
    const wes = await prisma.worker.findFirstOrThrow({ where: { organizationId: orgId, name: 'Wes Worker' } });
    const r = await prisma.shiftRequest.create({ data: { organizationId: orgId, type: 'PICKUP', status: 'PENDING', requesterId: wes.id, shiftId: shift.id, note: 'Need the hours' } });
    const res = await summarize(r.id, 'shift-request');
    expect(res.body.status).toBe('OK');
    const prompt = JSON.stringify(sent.at(-1)!.messages);
    expect(prompt).toContain('Pick up an open shift');
    expect(prompt).toContain('Late close');
    expect(prompt).toContain('Need the hours');
    const row = await prisma.aiCall.findFirst({ where: { organizationId: orgId, entityId: r.id } });
    expect(row?.entityType).toBe('ShiftRequest');
  });

  it('refuses other businesses’ requests and finished ones', async () => {
    expect((await summarize('not-a-real-id')).status).toBe(404);
    const t = await prisma.timeOff.findUniqueOrThrow({ where: { id: timeOffId } });
    await prisma.timeOff.update({ where: { id: t.id }, data: { status: 'APPROVED' } });
    expect((await summarize()).status).toBe(409);
    await prisma.timeOff.update({ where: { id: t.id }, data: { status: 'PENDING' } });
  });
});
