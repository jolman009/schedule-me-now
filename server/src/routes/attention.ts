import { Router } from 'express';
import { looksForgotten } from '@shift/core';
import { ah, prisma, requireAuth, requireSupervisor, type AuthUser } from '../infra';
import { sessionsIn } from './clock';
import { getTimeOffRules, recordsByWorker, toRecord, warningsFor } from '../timeOffRules';

/**
 * Needs attention: everything waiting for an admin, in one list (mounted at /api/attention).
 *
 *  - Time off asked for in the worker app and not decided yet.
 *  - Pickups and swaps waiting for an admin (swaps the coworker hasn't accepted aren't listed:
 *    there's nothing for the admin to do yet).
 *  - Clock-ins that look like a forgotten clock-out.
 *  - Shifts in the next 7 days that still have open spots.
 *
 * `count` (the menu badge) adds up the first three: things only an admin can settle. Open
 * shifts are listed with their own count, because a business may run with some unfilled
 * shifts on purpose and a badge that never clears gets ignored.
 */

const DAY = 86_400_000;
/** How far ahead to look for open shifts. */
export const OPEN_SHIFT_DAYS = 7;
/** How far back to look for forgotten clock-outs. Older ones are on the Time punches page. */
const CLOCK_OUT_LOOKBACK_DAYS = 14;

const person = { select: { id: true, name: true, color: true } } as const;
const shiftFields = { select: { id: true, name: true, localDate: true, startUtc: true, endUtc: true } } as const;

async function timeOffWaiting(org: AuthUser) {
  const rows = await prisma.timeOff.findMany({
    where: { organizationId: org.organizationId, source: 'WORKER_APP', status: 'PENDING' },
    include: { worker: person },
    orderBy: { startUtc: 'asc' },
  });
  const rules = await getTimeOffRules(org);
  const records = await recordsByWorker(org, [...new Set(rows.map((r) => r.workerId))]);
  return Promise.all(
    rows.map(async (t) => {
      const local = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: org.tz });
      // The worker's shifts during the time off: approving doesn't take them off those.
      const conflicts = await prisma.assignment.count({
        where: { organizationId: org.organizationId, workerId: t.workerId, status: 'ASSIGNED', shift: { startUtc: { lt: t.endUtc }, endUtc: { gt: t.startUtc } } },
      });
      return {
        id: t.id,
        worker: t.worker,
        type: t.type,
        startDate: t.startDate ?? local(t.startUtc),
        endDate: t.endDate ?? local(new Date(t.endUtc.getTime() - 1)),
        notes: t.reason,
        createdAt: t.createdAt,
        conflicts,
        // Rule warnings (over the allowance, short notice, no-time-off dates). Approving is still allowed.
        warnings: warningsFor(org, rules, toRecord(t, org.tz), records.get(t.workerId) ?? [], { you: false, name: t.worker.name }),
      };
    }),
  );
}

async function shiftRequestsWaiting(org: AuthUser) {
  const rows = await prisma.shiftRequest.findMany({
    where: { organizationId: org.organizationId, status: 'PENDING' },
    include: { requester: person, targetWorker: person, shift: shiftFields, assignment: { include: { shift: shiftFields } } },
  });
  return rows
    .map((r) => ({
      id: r.id,
      type: r.type as 'PICKUP' | 'SWAP',
      requester: r.requester,
      coworker: r.targetWorker,
      shift: r.shift,
      giveShift: r.type === 'SWAP' ? r.assignment?.shift ?? null : undefined,
      note: r.note,
      createdAt: r.createdAt,
    }))
    .sort((a, b) => a.shift.startUtc.getTime() - b.shift.startUtc.getTime());
}

async function forgottenClockOuts(org: AuthUser, now: Date) {
  const sessions = await sessionsIn(org.organizationId, new Date(now.getTime() - CLOCK_OUT_LOOKBACK_DAYS * DAY), new Date(now.getTime() + 60_000));
  return sessions
    .filter((s) => looksForgotten(s, now.getTime()))
    .map((s) => ({ id: s.id, worker: s.worker, shift: s.shift, clockInAt: s.clockInAt, breaks: s.breaks.map(({ startAt, endAt }) => ({ startAt, endAt })) }))
    .sort((a, b) => a.clockInAt.getTime() - b.clockInAt.getTime());
}

async function openShiftsSoon(org: AuthUser, now: Date) {
  const shifts = await prisma.shift.findMany({
    where: { organizationId: org.organizationId, startUtc: { gte: now, lt: new Date(now.getTime() + OPEN_SHIFT_DAYS * DAY) } },
    include: {
      assignments: { where: { status: 'ASSIGNED' }, select: { id: true } },
      requests: { where: { type: 'PICKUP', status: 'PENDING' }, select: { id: true } },
    },
    orderBy: { startUtc: 'asc' },
  });
  return shifts
    .filter((s) => s.assignments.length < s.headcount)
    .map((s) => ({
      id: s.id,
      name: s.name,
      localDate: s.localDate,
      startUtc: s.startUtc,
      endUtc: s.endUtc,
      headcount: s.headcount,
      filled: s.assignments.length,
      /** Pickup requests waiting for this shift (they're also listed under shift requests). */
      pickupRequests: s.requests.length,
    }));
}

export const attentionRouter = Router();
attentionRouter.use(requireAuth, requireSupervisor);

attentionRouter.get(
  '/',
  ah(async (req, res) => {
    const org = req.user!;
    const now = new Date();
    const [timeOff, shiftRequests, clockOuts, openShifts] = await Promise.all([
      timeOffWaiting(org),
      shiftRequestsWaiting(org),
      forgottenClockOuts(org, now),
      openShiftsSoon(org, now),
    ]);
    res.json({
      count: timeOff.length + shiftRequests.length + clockOuts.length,
      counts: { timeOff: timeOff.length, shiftRequests: shiftRequests.length, clockOuts: clockOuts.length, openShifts: openShifts.length },
      timeOff,
      shiftRequests,
      clockOuts,
      openShifts,
      checkedAt: now,
    });
  }),
);
