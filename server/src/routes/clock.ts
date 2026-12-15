import { Router } from 'express';
import { z } from 'zod';
import type { Prisma, TimePunch } from '@prisma/client';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';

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
  assignmentId: z.string().optional(),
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
async function sessionsIn(orgId: string, from: Date, to: Date, workerId?: string) {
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
      };
    })
    .sort((a, b) => b.clockInAt.getTime() - a.clockInAt.getTime());
}

export const punchesRouter = Router();
punchesRouter.use(requireAuth, requireSupervisor);

punchesRouter.get(
  '/',
  ah(async (req, res) => {
    const q = rangeQuery.and(z.object({ workerId: z.string().optional() })).parse(req.query);
    res.json({ sessions: await sessionsIn(req.user!.organizationId, q.from, q.to, q.workerId) });
  }),
);
