/**
 * Ask in plain words: Claude may only call our read-only lookups, which run inside the signed-in
 * business, never send emails or phone numbers, and give the same hours as the Reports page.
 * The Claude API is replaced by a fake. Uses its own businesses so other tests' data is untouched.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { BetaMessage, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { addDays, localWallToUtc, weekStartOf } from '@shift/core';
import { createApp } from '../src/app';
import { prisma } from '../src/infra';
import { setAiClientForTests } from '../src/ai';
import { MAX_LOOKUPS } from '../src/aiAsk';
import { runLookup } from '../src/aiLookups';
import { fakeAdmin, tokenFor } from './auth-helpers';

const app = createApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const TZ = 'America/Chicago';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });

let owner = '';
let orgId = '';
let org: { organizationId: string; tz: string; weekStartsOn: number };
let lastWeek = '';
const openDay = () => addDays(today(), 3, TZ);

const usage = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } as BetaMessage['usage'];
const textReply = (text: string): Partial<BetaMessage> => ({
  model: 'claude-opus-5-5',
  stop_reason: 'end_turn',
  content: [{ type: 'text', text, citations: null }] as BetaMessage['content'],
  usage,
});
let toolN = 0;
const toolReply = (...calls: { name: string; input: unknown }[]): Partial<BetaMessage> => ({
  model: 'claude-opus-5-5',
  stop_reason: 'tool_use',
  content: [
    { type: 'thinking', thinking: '', signature: 'sig' },
    ...calls.map((c) => ({ type: 'tool_use', id: `toolu_${++toolN}`, name: c.name, input: c.input })),
  ] as BetaMessage['content'],
  usage,
});

const sent: MessageCreateParamsNonStreaming[] = [];
let replies: Partial<BetaMessage>[] = [];
const fake = {
  async create(params: MessageCreateParamsNonStreaming) {
    // Copy: the caller keeps adding to the same messages array.
    sent.push(JSON.parse(JSON.stringify(params)));
    const reply = replies.shift() ?? textReply('Done.');
    return { id: 'msg_x', type: 'message', role: 'assistant', ...reply } as BetaMessage;
  },
};
const ask = (question: string) => request(app).post('/api/ai/ask').set(as(owner)).send({ question });

async function shiftFor(organizationId: string, day: string, name: string, from: number, to: number, workers: string[], headcount = 1) {
  const shift = await prisma.shift.create({
    data: {
      organizationId,
      name,
      weekStart: day,
      localDate: day,
      headcount,
      startUtc: localWallToUtc(day, from * 60, TZ),
      endUtc: localWallToUtc(day, to * 60, TZ),
    },
  });
  for (const workerId of workers) await prisma.assignment.create({ data: { organizationId, shiftId: shift.id, workerId, status: 'ASSIGNED' } });
}

beforeAll(async () => {
  fakeAdmin.addUser('ask-owner', 'owner@ask.example', true);
  owner = await tokenFor('ask-owner', 'owner@ask.example');
  const created = await request(app).post('/api/auth/onboarding').set(as(owner)).send({ businessName: 'Ask Shop', yourName: 'Olga Owner', timezone: TZ });
  expect(created.status).toBe(201);
  orgId = created.body.user.organizationId;
  org = { organizationId: orgId, tz: TZ, weekStartsOn: created.body.user.weekStartsOn ?? 7 };

  const ann = await prisma.worker.create({ data: { organizationId: orgId, name: 'Ann Able', email: 'ann@ask.example', phone: '555-0199' } });
  const bob = await prisma.worker.create({ data: { organizationId: orgId, name: 'Bob Baker', email: 'bob@ask.example', phone: '555-0177' } });

  // Last full week: Ann works five 9-hour days (45h, 5 over 40), Bob one 8-hour day.
  lastWeek = addDays(weekStartOf(today(), TZ, org.weekStartsOn), -7, TZ);
  for (let d = 0; d < 5; d++) await shiftFor(orgId, addDays(lastWeek, d, TZ), 'Front desk', 9, 18, [ann.id]);
  await shiftFor(orgId, addDays(lastWeek, 1, TZ), 'Back room', 9, 17, [bob.id]);
  // In 3 days: a close that needs 2 and has only Bob.
  await shiftFor(orgId, openDay(), 'Late close', 16, 22, [bob.id], 2);
  // Ann is off next week.
  const off = addDays(today(), 7, TZ);
  await prisma.timeOff.create({
    data: {
      organizationId: orgId,
      workerId: ann.id,
      type: 'VACATION',
      status: 'APPROVED',
      startDate: off,
      endDate: addDays(off, 1, TZ),
      startUtc: localWallToUtc(off, 0, TZ),
      endUtc: localWallToUtc(addDays(off, 2, TZ), 0, TZ),
      reason: 'Beach trip',
    },
  });

  // Another business with a shift on the same day: never visible here.
  fakeAdmin.addUser('ask-other', 'owner@other-ask.example', true);
  const otherToken = await tokenFor('ask-other', 'owner@other-ask.example');
  const other = await request(app).post('/api/auth/onboarding').set(as(otherToken)).send({ businessName: 'Other Shop', yourName: 'Oscar', timezone: TZ });
  const zed = await prisma.worker.create({ data: { organizationId: other.body.user.organizationId, name: 'Zed Other' } });
  await shiftFor(other.body.user.organizationId, openDay(), 'Late close', 16, 22, [zed.id], 3);

  await request(app).put('/api/ai/settings').set(as(owner)).send({ enabled: true, agree: true, model: 'opus', monthlyCapUsd: 5 });
});

beforeEach(() => {
  sent.length = 0;
  replies = [];
  setAiClientForTests(fake);
});
afterAll(() => setAiClientForTests(null));

describe('Ask lookups', () => {
  it('gives the same hours as the weekly report', async () => {
    const r = await runLookup(org, 'hours_by_worker', { from: lastWeek, to: addDays(lastWeek, 6, TZ), worker: null });
    expect(r.ok).toBe(true);
    const result = (r as { result: { workers: { name: string; hours: number; overtimeHours: number }[]; note: string | null } }).result;
    expect(result.note).toBeNull();
    expect(result.workers[0]).toMatchObject({ name: 'Ann Able', hours: 45, overtimeHours: 5 });
    expect(result.workers[1]).toMatchObject({ name: 'Bob Baker', hours: 8, overtimeHours: 0 });

    const report = await request(app).get(`/api/reports/weekly?week=${lastWeek}`).set(as(owner));
    const annRow = report.body.workers.find((w: { workerName: string }) => w.workerName === 'Ann Able');
    expect(annRow).toMatchObject({ hours: 45, overtimeHours: 5 });

    // Part of a week is widened to the whole week, and says so.
    const part = await runLookup(org, 'hours_by_worker', { from: addDays(lastWeek, 2, TZ), to: addDays(lastWeek, 3, TZ), worker: 'ann' });
    const partResult = (part as { result: { note: string; workers: { name: string }[] } }).result;
    expect(partResult.note).toMatch(/whole schedule weeks/);
    expect(partResult.workers.map((w) => w.name)).toEqual(['Ann Able']);
  });

  it('only sees this business, and never emails or phone numbers', async () => {
    const r = await runLookup(org, 'find_shifts', { from: openDay(), to: openDay(), worker: null, only_open: true });
    expect(r.ok).toBe(true);
    const result = (r as { result: { shifts: { working: string[]; openSpots: number; needs: number }[]; totalOpenSpots: number } }).result;
    expect(result.shifts).toHaveLength(1);
    expect(result.shifts[0]).toMatchObject({ working: ['Bob Baker'], needs: 2, openSpots: 1 });
    expect(result.totalOpenSpots).toBe(1);

    const workers = await runLookup(org, 'list_workers', { include_inactive: true });
    const off = await runLookup(org, 'time_off', { from: today(), to: addDays(today(), 30, TZ), worker: null, status: 'APPROVED' });
    expect((off as { result: { timeOff: { worker: string; note: string }[] } }).result.timeOff).toEqual([
      expect.objectContaining({ worker: 'Ann Able', type: 'VACATION', note: 'Beach trip' }),
    ]);
    const activity = await runLookup(org, 'search_activity', { from: addDays(today(), -1, TZ), to: today(), text: null });
    const all = JSON.stringify([r, workers, off, activity]);
    expect(all).not.toMatch(/Zed|@|555-/);
    expect((activity as { result: { entries: { who: string }[] } }).result.entries.length).toBeGreaterThan(0);
  });

  it('turns bad input into words for the model', async () => {
    const long = await runLookup(org, 'find_shifts', { from: '2026-01-01', to: '2026-12-31', worker: null, only_open: false });
    expect(long).toEqual({ ok: false, error: expect.stringMatching(/at most 93 days/) });
    expect(await runLookup(org, 'drop_tables', {})).toEqual({ ok: false, error: expect.stringMatching(/no lookup/) });
    expect((await runLookup(org, 'time_off', { from: 'next friday', to: today(), worker: null, status: 'ANY' })).ok).toBe(false);
  });
});

describe('POST /api/ai/ask', () => {
  it('runs the lookups Claude asks for and records the whole exchange', async () => {
    const input = { from: lastWeek, to: addDays(lastWeek, 6, TZ), worker: null };
    replies = [toolReply({ name: 'hours_by_worker', input }), textReply('Ann Able worked the most: 45 hours, 5 of them overtime.')];
    const res = await ask('Who worked the most overtime last week?');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'OK', answer: 'Ann Able worked the most: 45 hours, 5 of them overtime.' });
    expect(res.body.lookups).toEqual([{ label: 'Hours by worker', input, ok: true }]);

    expect(sent).toHaveLength(2);
    const first = sent[0];
    expect(first.model).toBe('claude-opus-5-5');
    expect(first.fallbacks).toBe('default');
    expect((first.tools ?? []).map((t) => (t as { name: string }).name)).toEqual(['list_workers', 'find_shifts', 'hours_by_worker', 'time_off', 'search_activity']);
    expect((first.tools ?? []).every((t) => (t as { strict?: boolean }).strict)).toBe(true);
    expect(JSON.stringify(first.system)).toContain('ephemeral');
    expect(JSON.stringify(first.messages[0].content)).toMatch(/Today is \w+ \d{4}-\d{2}-\d{2}/);
    // The second call repeats the reply unchanged (thinking included), then the lookup's result.
    const second = sent[1];
    expect(second.tools).toEqual(first.tools);
    expect(second.messages[1]).toMatchObject({ role: 'assistant', content: [{ type: 'thinking' }, { type: 'tool_use', name: 'hours_by_worker' }] });
    const result = JSON.stringify(second.messages[2]);
    expect(result).toContain('tool_result');
    expect(result).toContain('\\"hours\\":45');
    expect(JSON.stringify(sent)).not.toMatch(/@ask\.example|555-/);

    const row = await prisma.aiCall.findFirst({ where: { organizationId: orgId, feature: 'ASK' }, orderBy: { createdAt: 'desc' } });
    expect(row).toMatchObject({ status: 'OK', inputTokens: 2000, outputTokens: 1000, costMicros: 28_000, createdBy: 'owner@ask.example' });
    expect(row!.prompt).toContain('Who worked the most overtime last week?');
    expect(row!.prompt).toContain('Lookup hours_by_worker');
  });

  it(`stops at ${MAX_LOOKUPS} lookups and gives up after too many rounds`, async () => {
    const one = { name: 'list_workers', input: { include_inactive: false } };
    replies = [toolReply(...Array.from({ length: MAX_LOOKUPS + 2 }, () => one)), textReply('There are 2 active workers.')];
    const res = await ask('How many people work here?');
    expect(res.body.status).toBe('OK');
    expect(res.body.lookups).toHaveLength(MAX_LOOKUPS);
    const results = (sent[1].messages[2].content as { content: string; is_error?: boolean }[]);
    expect(results).toHaveLength(MAX_LOOKUPS + 2);
    expect(results.at(-1)).toMatchObject({ is_error: true, content: expect.stringMatching(/No more lookups/) });

    replies = Array.from({ length: 10 }, () => toolReply({ name: 'find_shifts', input: { from: 'bad', to: 'bad', worker: null, only_open: false } }));
    const stuck = await ask('Keep looking?');
    expect(stuck.body.status).toBe('INVALID');
    expect(stuck.body.message).toMatch(/too many steps/);
    expect(stuck.body.lookups.every((l: { ok: boolean }) => !l.ok)).toBe(true);
  });

  it('records refusals and API errors, and checks the question', async () => {
    replies = [{ ...textReply(''), stop_reason: 'refusal' }];
    expect((await ask('Something odd?')).body.status).toBe('REFUSED');

    setAiClientForTests({ create: async () => Promise.reject(new Error('down')) });
    const err = await ask('Who is off next Friday?');
    expect(err.body).toMatchObject({ status: 'ERROR', message: 'Could not reach the Claude API.' });
    const row = await prisma.aiCall.findFirst({ where: { organizationId: orgId, feature: 'ASK' }, orderBy: { createdAt: 'desc' } });
    expect(row).toMatchObject({ status: 'ERROR' });

    expect((await ask('')).status).toBe(400);
    expect((await ask('x'.repeat(501))).status).toBe(400);
  });

  it('is off when AI help is off', async () => {
    await request(app).put('/api/ai/settings').set(as(owner)).send({ enabled: false, model: 'opus', monthlyCapUsd: 5 });
    const res = await ask('Who is off next Friday?');
    expect(res.body.status).toBe('OFF');
    expect(sent).toHaveLength(0);
    await request(app).put('/api/ai/settings').set(as(owner)).send({ enabled: true, agree: true, model: 'opus', monthlyCapUsd: 5 });
  });
});
