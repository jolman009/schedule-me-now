import { Router } from 'express';
import { z } from 'zod';
import type { Prisma, TimePunch } from '@prisma/client';
import { DateTime } from 'luxon';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';
import { addAlert } from '../notify';

/**
 * Clocking in and out from the worker app (Stratos Workforce).
 *
 * Workers tap "clock in", "start break", "end break" and "clock out". Each tap is saved
 * as a TimePunch with the SERVER's time, so a phone with the wrong clock can't change it.
 * Punches are a record only: they never edit a shift or an assignment, so they can't move
 * shifts or open coverage gaps. Admins see them on the Time punches report.
 */

export const PUNCH_TYPES = ['CLOCK_IN', 'BREAK_START', 'BREAK_END', 'CLOCK_OUT'] as const;
export type PunchType = (typeof PUNCH_TYPES)[number];
export type ClockState = 'OFF' | 'WORKING' | 'ON_BREAK';

/** How early before a shift starts a clock-in still counts as that shift. */
export const MATCH_EARLY_MS = 4 * 60 * 60_000;

const shiftSelect = { id: true, name: true, localDate: true, startUtc: true, endUtc: true } as const;

// ---------- sessions (clock in → clock out) ----------

export interface Session {
  workerId: string;
  assignmentId: string | null;
  clockInAt: Date;
  clockOutAt: Date | null;
  breakStartedAt: Date | null;
  breakSeconds: number;
  workedSeconds: number;
  /** Each break in order. `end` is null while the break is still running. */
  breaks: { start: Date; end: Date | null }[];
  punches: TimePunch[];
}

/**
 * Group one worker's punches (oldest first) into sessions. Seconds are counted up to `now`
 * for a session that's still open, so the app can show a running timer.
 */
export function toSessions(punches: TimePunch[], now: Date): Session[] {
  const sessions: Session[] = [];
  let cur: Session | null = null;
  for (const p of punches) {
    if (p.type === 'CLOCK_IN') {
      cur = {
        workerId: p.workerId,
        assignmentId: p.assignmentId,
        clockInAt: p.atUtc,
        clockOutAt: null,
        breakStartedAt: null,
        breakSeconds: 0,
        workedSeconds: 0,
        breaks: [],
        punches: [p],
      };
      sessions.push(cur);
      continue;
    }
    if (!cur || cur.clockOutAt) continue; // a stray punch outside a session is ignored
    cur.punches.push(p);
    if (p.type === 'BREAK_START' && !cur.breakStartedAt) {
      cur.breakStartedAt = p.atUtc;
      cur.breaks.push({ start: p.atUtc, end: null });
    }
    if (p.type === 'BREAK_END' && cur.breakStartedAt) {
      cur.breakSeconds += secondsBetween(cur.breakStartedAt, p.atUtc);
      cur.breakStartedAt = null;
      cur.breaks[cur.breaks.length - 1].end = p.atUtc;
    }
    if (p.type === 'CLOCK_OUT') cur.clockOutAt = p.atUtc;
  }
  for (const s of sessions) {
    const end = s.clockOutAt ?? now;
    const openBreak = s.breakStartedAt ? secondsBetween(s.breakStartedAt, end) : 0;
    s.workedSeconds = Math.max(secondsBetween(s.clockInAt, end) - s.breakSeconds - openBreak, 0);
    s.breakSeconds += openBreak;
  }
  return sessions;
}

const secondsBetween = (a: Date, b: Date) => Math.max(Math.floor((b.getTime() - a.getTime()) / 1000), 0);

const stateOf = (s: Session | undefined): ClockState =>
  !s || s.clockOutAt ? 'OFF' : s.breakStartedAt ? 'ON_BREAK' : 'WORKING';

/** The worker's open session (clocked in, not yet out), if any. */
async function openSession(db: Prisma.TransactionClient, workerId: string, now: Date) {
  const lastIn = await db.timePunch.findFirst({
    where: { workerId, type: 'CLOCK_IN' },
    orderBy: [{ atUtc: 'desc' }, { createdAt: 'desc' }],
  });
  if (!lastIn) return undefined;
  const punches = await db.timePunch.findMany({
    where: { workerId, atUtc: { gte: lastIn.atUtc } },
    orderBy: [{ atUtc: 'asc' }, { createdAt: 'asc' }],
  });
  const session = toSessions(punches, now).at(-1);
  return session && !session.clockOutAt ? session : undefined;
}

async function statusFor(db: Prisma.TransactionClient, workerId: string, now: Date) {
  const session = await openSession(db, workerId, now);
  const assignment = session?.assignmentId
    ? await db.assignment.findUnique({ where: { id: session.assignmentId }, include: { shift: { select: shiftSelect } } })
    : null;
  return {
    state: stateOf(session),
    serverTime: now,
    clockedInAt: session?.clockInAt ?? null,
    breakStartedAt: session?.breakStartedAt ?? null,
    workedSeconds: session?.workedSeconds ?? 0,
    breakSeconds: session?.breakSeconds ?? 0,
    shift: assignment ? { assignmentId: assignment.id, ...assignment.shift } : null,
    punches: (session?.punches ?? []).map(punchView),
  };
}

const punchView = (p: TimePunch) => ({ id: p.id, type: p.type as PunchType, atUtc: p.atUtc, assignmentId: p.assignmentId });

/**
 * The scheduled shift a clock-in at `now` belongs to: one of the worker's own (not called
 * out) shifts that is running, or starts within the next 4 hours. Closest start wins.
 */
async function matchAssignment(db: Prisma.TransactionClient, orgId: string, workerId: string, now: Date) {
  const candidates = await db.assignment.findMany({
    where: {
      organizationId: orgId,
      workerId,
      status: 'ASSIGNED',
      shift: { startUtc: { lte: new Date(now.getTime() + MATCH_EARLY_MS) }, endUtc: { gt: now } },
    },
    include: { shift: { select: shiftSelect } },
  });
  candidates.sort(
    (a, b) => Math.abs(a.shift.startUtc.getTime() - now.getTime()) - Math.abs(b.shift.startUtc.getTime() - now.getTime()),
  );
  return candidates[0] ?? null;
}

// ---------- worker endpoints: /api/me/clock ----------

export const clockRouter = Router();
clockRouter.use(requireAuth);

function workerOf(req: Parameters<Parameters<typeof clockRouter.get>[1]>[0]) {
  const workerId = req.user!.workerId;
  if (!workerId) throw new HttpError(403, 'Your account isn’t linked to a worker profile. Ask your admin.', { code: 'NO_WORKER' });
  return workerId;
}

/** Where am I? Clocked out, working, or on a break, with today's running totals. */
clockRouter.get(
  '/',
  ah(async (req, res) => {
    res.json(await statusFor(prisma, workerOf(req), new Date()));
  }),
);

const punchBody = z.object({
  type: z.enum(PUNCH_TYPES),
  /** Optional: clock in for this specific shift of mine (otherwise the app picks the matching one). */
  assignmentId: z.string().max(64).optional(),
});

const ALLOWED: Record<PunchType, ClockState[]> = {
  CLOCK_IN: ['OFF'],
  BREAK_START: ['WORKING'],
  BREAK_END: ['ON_BREAK'],
  CLOCK_OUT: ['WORKING', 'ON_BREAK'],
};

const NOT_ALLOWED: Record<PunchType, string> = {
  CLOCK_IN: 'You’re already clocked in.',
  BREAK_START: 'You can only start a break while clocked in and working.',
  BREAK_END: 'You’re not on a break.',
  CLOCK_OUT: 'You’re not clocked in.',
};

/** Record one tap. The time is always the server's "now". */
clockRouter.post(
  '/',
  ah(async (req, res) => {
    const org = req.user!;
    const workerId = workerOf(req);
    const body = punchBody.parse(req.body);

    const result = await prisma.$transaction(async (db) => {
      // One tap at a time per worker, so a double tap can't clock in twice.
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'punch:' + workerId}))`;
      const now = new Date();
      const session = await openSession(db, workerId, now);
      const state = stateOf(session);
      if (!ALLOWED[body.type].includes(state)) throw new HttpError(409, NOT_ALLOWED[body.type], { code: 'BAD_STATE', state });

      let assignmentId = session?.assignmentId ?? null;
      if (body.type === 'CLOCK_IN') {
        if (body.assignmentId) {
          const mine = await db.assignment.findFirst({
            where: { id: body.assignmentId, organizationId: org.organizationId, workerId },
          });
          if (!mine) throw new HttpError(404, 'That shift isn’t one of yours');
          assignmentId = mine.id;
        } else {
          assignmentId = (await matchAssignment(db, org.organizationId, workerId, now))?.id ?? null;
        }
      }

      const base = { organizationId: org.organizationId, workerId, assignmentId, atUtc: now };
      // Clocking out during a break ends the break at the same moment.
      if (body.type === 'CLOCK_OUT' && state === 'ON_BREAK') {
        await db.timePunch.create({ data: { ...base, type: 'BREAK_END' } });
      }
      const punch = await db.timePunch.create({ data: { ...base, type: body.type } });
      return { punch, status: await statusFor(db, workerId, now) };
    });

    if (body.type === 'CLOCK_IN' || body.type === 'CLOCK_OUT') {
      const verb = body.type === 'CLOCK_IN' ? 'Clocked in' : 'Clocked out';
      await audit(org, `punch.${body.type.toLowerCase()}`, 'TimePunch', result.punch.id, `${verb}: ${org.name}`, undefined, punchView(result.punch));
    }
    res.status(201).json(result.status);
  }),
);

/** My own past punches, grouped into sessions (for the app's history screen). */
clockRouter.get(
  '/history',
  ah(async (req, res) => {
    const workerId = workerOf(req);
    const { from, to } = rangeQuery.parse(req.query);
    res.json({ sessions: await sessionsIn(req.user!.organizationId, from, to, workerId) });
  }),
);

// ---------- admin report: /api/punches ----------

const rangeQuery = z
  .object({ from: z.coerce.date(), to: z.coerce.date() })
  .refine((q) => q.to > q.from, 'to must be after from')
  .refine((q) => q.to.getTime() - q.from.getTime() <= 62 * 86_400_000, 'Pick a range of two months or less');

/**
 * Sessions that started inside [from, to), with the scheduled shift each belongs to and how
 * the real times compare to it (positive lateMinutes = clocked in after the shift started).
 */
export async function sessionsIn(orgId: string, from: Date, to: Date, workerId?: string) {
  // Look back a day so a session that started before `from` is still grouped correctly.
  const punches = await prisma.timePunch.findMany({
    where: { organizationId: orgId, ...(workerId ? { workerId } : {}), atUtc: { gte: new Date(from.getTime() - 86_400_000), lt: new Date(to.getTime() + 86_400_000) } },
    orderBy: [{ atUtc: 'asc' }, { createdAt: 'asc' }],
    include: { worker: { select: { id: true, name: true, color: true } } },
  });
  const byWorker = new Map<string, typeof punches>();
  for (const p of punches) byWorker.set(p.workerId, [...(byWorker.get(p.workerId) ?? []), p]);

  const now = new Date();
  const sessions = [...byWorker.values()]
    .flatMap((list) => toSessions(list, now).map((s) => ({ s, worker: list[0].worker })))
    .filter(({ s }) => s.clockInAt >= from && s.clockInAt < to);

  const ids = [...new Set(sessions.map(({ s }) => s.assignmentId).filter((x): x is string => !!x))];
  const assignments = await prisma.assignment.findMany({
    where: { id: { in: ids }, organizationId: orgId },
    include: { shift: { select: shiftSelect } },
  });
  const byId = new Map(assignments.map((a) => [a.id, a]));
  const minutes = (ms: number) => Math.round(ms / 60_000);

  return sessions
    .map(({ s, worker }) => {
      const shift = s.assignmentId ? byId.get(s.assignmentId)?.shift ?? null : null;
      return {
        /** The clock-in punch's id: stable, so the app can open one session. */
        id: s.punches[0].id,
        worker,
        shift,
        clockInAt: s.clockInAt,
        clockOutAt: s.clockOutAt,
        open: !s.clockOutAt,
        onBreak: !!s.breakStartedAt && !s.clockOutAt,
        workedMinutes: Math.round(s.workedSeconds / 60),
        breakMinutes: Math.round(s.breakSeconds / 60),
        breaks: s.breaks.map((b) => ({
          startAt: b.start,
          endAt: b.end,
          minutes: Math.round(secondsBetween(b.start, b.end ?? s.clockOutAt ?? now) / 60),
        })),
        lateMinutes: shift ? minutes(s.clockInAt.getTime() - shift.startUtc.getTime()) : null,
        leftEarlyMinutes: shift && s.clockOutAt ? minutes(shift.endUtc.getTime() - s.clockOutAt.getTime()) : null,
        punches: s.punches.map(punchView),
        /** Set when an admin last fixed this session. */
        edit: s.punches[0].editedAt ? { at: s.punches[0].editedAt, by: s.punches[0].editedByName ?? 'An admin', reason: s.punches[0].editReason ?? '' } : null,
      };
    })
    .sort((a, b) => b.clockInAt.getTime() - a.clockInAt.getTime());
}

export const punchesRouter = Router();
punchesRouter.use(requireAuth, requireSupervisor);

punchesRouter.get(
  '/',
  ah(async (req, res) => {
    const q = rangeQuery.and(z.object({ workerId: z.string().max(64).optional() })).parse(req.query);
    res.json({ sessions: await sessionsIn(req.user!.organizationId, q.from, q.to, q.workerId) });
  }),
);


// ---------- admins fix punches: /api/punches/sessions ----------

/** A session as an admin enters it: clock-in, optional clock-out, and its breaks. */
export interface Timeline {
  clockInAt: Date;
  clockOutAt: Date | null;
  breaks: { startAt: Date; endAt: Date | null }[];
}

/** Clock-ins can't run longer than this (a fix that long is almost certainly a typo). */
export const MAX_SESSION_MS = 24 * 60 * 60_000;
/** Allow a minute of clock drift between the admin's browser and the server. */
const FUTURE_SLACK_MS = 60_000;

/**
 * Why a timeline doesn't make sense, or null if it does: clock-out after clock-in, nothing in
 * the future, no longer than 24 hours, and breaks in order, inside the session, not overlapping.
 * Only the last break of a session that's still open may be left running.
 */
export function timelineProblem(t: Timeline, now: Date): string | null {
  const future = now.getTime() + FUTURE_SLACK_MS;
  if (t.clockInAt.getTime() > future) return 'The clock-in can’t be in the future.';
  if (t.clockOutAt) {
    if (t.clockOutAt <= t.clockInAt) return 'The clock-out must be after the clock-in.';
    if (t.clockOutAt.getTime() > future) return 'The clock-out can’t be in the future.';
  }
  const end = t.clockOutAt ?? now;
  if (end.getTime() - t.clockInAt.getTime() > MAX_SESSION_MS) return 'A clock-in can’t last more than 24 hours. Check the dates.';
  const breaks = [...t.breaks].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  for (let i = 0; i < breaks.length; i++) {
    const b = breaks[i];
    if (b.startAt < t.clockInAt || b.startAt >= end) return 'Each break must start after the clock-in and before the clock-out.';
    if (b.endAt == null) {
      if (t.clockOutAt || i !== breaks.length - 1) return 'Every break needs an end time (only a break still running now can be left open).';
      continue;
    }
    if (b.endAt <= b.startAt) return 'Each break must end after it starts.';
    if (b.endAt > end) return 'Each break must end by the clock-out.';
    const next = breaks[i + 1];
    if (next && next.startAt < b.endAt) return 'Breaks can’t overlap.';
  }
  return null;
}

const timelineBody = z.object({
  clockInAt: z.coerce.date(),
  clockOutAt: z.coerce.date().nullable(),
  breaks: z.array(z.object({ startAt: z.coerce.date(), endAt: z.coerce.date().nullable() })).max(20).default([]),
  reason: z.string().trim().min(3, 'Say why (at least 3 characters)').max(500),
});

/** What the audit log and alerts show for a timeline. */
const timelineView = (t: Timeline) => ({
  clockInAt: t.clockInAt.toISOString(),
  clockOutAt: t.clockOutAt?.toISOString() ?? null,
  breaks: t.breaks.map((b) => ({ startAt: b.startAt.toISOString(), endAt: b.endAt?.toISOString() ?? null })),
});

/** Load one session by its clock-in punch id (this business only). */
async function sessionById(db: Prisma.TransactionClient, orgId: string, id: string) {
  const clockIn = await db.timePunch.findFirst({ where: { id, organizationId: orgId, type: 'CLOCK_IN' } });
  if (!clockIn) throw new HttpError(404, 'Clock-in not found');
  const nextIn = await db.timePunch.findFirst({
    where: { workerId: clockIn.workerId, type: 'CLOCK_IN', id: { not: clockIn.id }, atUtc: { gte: clockIn.atUtc } },
    orderBy: [{ atUtc: 'asc' }, { createdAt: 'asc' }],
  });
  const punches = await db.timePunch.findMany({
    where: { workerId: clockIn.workerId, atUtc: { gte: clockIn.atUtc, ...(nextIn ? { lt: nextIn.atUtc } : {}) } },
    orderBy: [{ atUtc: 'asc' }, { createdAt: 'asc' }],
  });
  // Start from this clock-in, in case another punch shares its exact time.
  const fromHere = punches.slice(punches.findIndex((p) => p.id === clockIn.id));
  const session = toSessions(fromHere, new Date())[0];
  return { clockIn, session };
}

/** A fixed session can't overlap the worker's other clock-ins, and only their latest one may stay open. */
async function checkAgainstOthers(db: Prisma.TransactionClient, workerId: string, t: Timeline, skipIds: string[], now: Date) {
  const DAY = 86_400_000;
  const end = t.clockOutAt ?? now;
  const punches = await db.timePunch.findMany({
    where: { workerId, id: { notIn: skipIds }, atUtc: { gte: new Date(t.clockInAt.getTime() - 2 * DAY), lt: new Date(end.getTime() + 2 * DAY) } },
    orderBy: [{ atUtc: 'asc' }, { createdAt: 'asc' }],
  });
  for (const other of toSessions(punches, now)) {
    const otherEnd = other.clockOutAt ?? now;
    if (other.clockInAt < end && otherEnd > t.clockInAt) {
      throw new HttpError(409, `That overlaps another clock-in (${other.clockInAt.toISOString()}). Fix or remove that one first.`, { code: 'OVERLAP' });
    }
  }
  if (!t.clockOutAt) {
    const later = await db.timePunch.count({ where: { workerId, type: 'CLOCK_IN', id: { notIn: skipIds }, atUtc: { gt: t.clockInAt } } });
    if (later > 0) throw new HttpError(409, 'Only the worker’s latest clock-in can be left without a clock-out.', { code: 'OPEN_NOT_LATEST' });
  }
}

/** Write a session's breaks and clock-out after its clock-in punch. */
async function writeRest(db: Prisma.TransactionClient, base: { organizationId: string; workerId: string; assignmentId: string | null }, t: Timeline) {
  const rows: { type: PunchType; atUtc: Date }[] = [];
  for (const b of [...t.breaks].sort((a, c) => a.startAt.getTime() - c.startAt.getTime())) {
    rows.push({ type: 'BREAK_START', atUtc: b.startAt });
    if (b.endAt) rows.push({ type: 'BREAK_END', atUtc: b.endAt });
  }
  if (t.clockOutAt) rows.push({ type: 'CLOCK_OUT', atUtc: t.clockOutAt });
  for (const r of rows) await db.timePunch.create({ data: { ...base, ...r, source: 'ADMIN' } });
}

const lockWorker = (db: Prisma.TransactionClient, workerId: string) => db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'punch:' + workerId}))`;

/** "Mon Dec 14" in the business's zone, for alert text. */
const dayLabel = (d: Date, tz: string) => DateTime.fromJSDate(d).setZone(tz).toFormat('ccc LLL d');

function checkTimeline(t: Timeline, now: Date) {
  const problem = timelineProblem(t, now);
  if (problem) throw new HttpError(400, problem, { code: 'BAD_TIMELINE' });
}

/** Add a clock-in the worker missed entirely (e.g. their phone was dead). */
punchesRouter.post(
  '/sessions',
  ah(async (req, res) => {
    const me = req.user!;
    const body = timelineBody.and(z.object({ workerId: z.string().max(64) })).parse(req.body);
    const worker = await prisma.worker.findFirst({ where: { id: body.workerId, organizationId: me.organizationId } });
    if (!worker) throw new HttpError(404, 'Worker not found');
    const now = new Date();
    checkTimeline(body, now);

    const clockIn = await prisma.$transaction(async (db) => {
      await lockWorker(db, worker.id);
      await checkAgainstOthers(db, worker.id, body, [], now);
      const assignmentId = (await matchAssignment(db, me.organizationId, worker.id, body.clockInAt))?.id ?? null;
      const base = { organizationId: me.organizationId, workerId: worker.id, assignmentId };
      const created = await db.timePunch.create({
        data: { ...base, type: 'CLOCK_IN', atUtc: body.clockInAt, source: 'ADMIN', editedAt: now, editedByName: me.name, editReason: body.reason },
      });
      await writeRest(db, base, body);
      return created;
    });

    await audit(me, 'punch.session.add', 'TimePunch', clockIn.id, `Added a clock-in for ${worker.name} (${dayLabel(body.clockInAt, me.tz)}): ${body.reason}`, undefined, timelineView(body));
    await addAlert(me, worker.id, {
      kind: 'PUNCH_ADDED',
      title: 'A clock-in was added for you',
      body: `${me.name} added a clock-in on ${dayLabel(body.clockInAt, me.tz)}. Reason: ${body.reason}`,
      punchId: clockIn.id,
    });
    res.status(201).json({ id: clockIn.id });
  }),
);

/** Fix a session: its clock-in, clock-out (e.g. a forgotten one) and breaks. */
punchesRouter.put(
  '/sessions/:id',
  ah(async (req, res) => {
    const me = req.user!;
    const body = timelineBody.parse(req.body);
    const now = new Date();
    checkTimeline(body, now);

    const { clockIn, before } = await prisma.$transaction(async (db) => {
      const first = await sessionById(db, me.organizationId, req.params.id);
      await lockWorker(db, first.clockIn.workerId);
      // Read again under the lock, so a clock-out tapped meanwhile isn't lost.
      const { clockIn, session } = await sessionById(db, me.organizationId, req.params.id);
      const ids = session.punches.map((p) => p.id);
      await checkAgainstOthers(db, clockIn.workerId, body, ids, now);
      const before: Timeline = {
        clockInAt: session.clockInAt,
        clockOutAt: session.clockOutAt,
        breaks: session.breaks.map((b) => ({ startAt: b.start, endAt: b.end })),
      };
      await db.timePunch.deleteMany({ where: { id: { in: ids.filter((id) => id !== clockIn.id) } } });
      await db.timePunch.update({
        where: { id: clockIn.id },
        data: { atUtc: body.clockInAt, editedAt: now, editedByName: me.name, editReason: body.reason },
      });
      await writeRest(db, { organizationId: me.organizationId, workerId: clockIn.workerId, assignmentId: clockIn.assignmentId }, body);
      return { clockIn, before };
    });

    const worker = await prisma.worker.findUnique({ where: { id: clockIn.workerId }, select: { name: true } });
    await audit(me, 'punch.session.fix', 'TimePunch', clockIn.id, `Fixed ${worker?.name ?? 'a worker'}’s clock-in (${dayLabel(before.clockInAt, me.tz)}): ${body.reason}`, timelineView(before), timelineView(body));
    await addAlert(me, clockIn.workerId, {
      kind: 'PUNCH_FIXED',
      title: 'Your clock-in was fixed',
      body: `${me.name} fixed your clock-in on ${dayLabel(body.clockInAt, me.tz)}. Reason: ${body.reason}`,
      punchId: clockIn.id,
    });
    res.json({ id: clockIn.id });
  }),
);

/** Remove a session entered by mistake. The reason is kept in the audit log. */
punchesRouter.delete(
  '/sessions/:id',
  ah(async (req, res) => {
    const me = req.user!;
    const { reason } = timelineBody.pick({ reason: true }).parse(req.body ?? {});
    const { clockIn, before } = await prisma.$transaction(async (db) => {
      const first = await sessionById(db, me.organizationId, req.params.id);
      await lockWorker(db, first.clockIn.workerId);
      const { clockIn, session } = await sessionById(db, me.organizationId, req.params.id);
      await db.timePunch.deleteMany({ where: { id: { in: session.punches.map((p) => p.id) } } });
      const before: Timeline = { clockInAt: session.clockInAt, clockOutAt: session.clockOutAt, breaks: session.breaks.map((b) => ({ startAt: b.start, endAt: b.end })) };
      return { clockIn, before };
    });
    const worker = await prisma.worker.findUnique({ where: { id: clockIn.workerId }, select: { name: true } });
    await audit(me, 'punch.session.remove', 'TimePunch', clockIn.id, `Removed ${worker?.name ?? 'a worker'}’s clock-in (${dayLabel(before.clockInAt, me.tz)}): ${reason}`, timelineView(before), undefined);
    await addAlert(me, clockIn.workerId, {
      kind: 'PUNCH_REMOVED',
      title: 'A clock-in was removed',
      body: `${me.name} removed your clock-in on ${dayLabel(before.clockInAt, me.tz)}. Reason: ${reason}`,
    });
    res.json({ removed: true });
  }),
);
