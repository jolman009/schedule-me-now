import { Router, type Request } from 'express';
import { z } from 'zod';
import type { TimeOff } from '@prisma/client';
import { addDays, fmtRange, localWallToUtc } from '@shift/core';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor, type AuthUser } from '../infra';
import { todayIn } from '../schedule';
import { addAlert, notifyAdmins } from '../notify';

/**
 * Time-off requests from the worker app (Stratos Workforce).
 *
 * A worker asks for whole days off (business local dates). The request is PENDING and does
 * NOT affect scheduling until an admin approves it; then it blocks scheduling like time off
 * an admin adds by hand. Denied and cancelled requests are kept for the record.
 */

export const LEAVE_TYPES = ['VACATION', 'SICK', 'PERSONAL', 'BEREAVEMENT', 'OTHER'] as const;
export const TIME_OFF_STATUSES = ['PENDING', 'APPROVED', 'DENIED', 'CANCELLED'] as const;

const DAY = 86_400_000;
/** Longest single request. Longer leave can be added by an admin. */
const MAX_DAYS = 60;

const LABEL: Record<string, string> = { VACATION: 'Vacation', SICK: 'Sick leave', PERSONAL: 'Personal', BEREAVEMENT: 'Bereavement', OTHER: 'Time off' };

/** The local dates a time-off row covers, for rows an admin added with exact times. */
function datesOf(t: TimeOff, tz: string) {
  const local = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: tz });
  return {
    startDate: t.startDate ?? local(t.startUtc),
    endDate: t.endDate ?? local(new Date(t.endUtc.getTime() - 1)),
  };
}

/** Admin names by email, so the worker sees who decided. */
async function adminNames(orgId: string, emails: (string | null)[]) {
  const list = [...new Set(emails.filter((e): e is string => !!e))];
  if (!list.length) return new Map<string, string>();
  const users = await prisma.user.findMany({ where: { organizationId: orgId, email: { in: list } }, select: { email: true, name: true } });
  return new Map(users.map((u) => [u.email, u.name]));
}

function view(t: TimeOff, tz: string, names: Map<string, string>) {
  return {
    id: t.id,
    type: t.type,
    status: t.status,
    source: t.source,
    ...datesOf(t, tz),
    startUtc: t.startUtc,
    endUtc: t.endUtc,
    notes: t.reason,
    createdAt: t.createdAt,
    decidedAt: t.decidedAt,
    decidedBy: t.decidedByEmail ? names.get(t.decidedByEmail) ?? t.decidedByEmail : null,
    decisionNote: t.decisionNote,
    cancelledAt: t.cancelledAt,
  };
}

function workerOf(req: Request) {
  const workerId = req.user!.workerId;
  if (!workerId) throw new HttpError(403, 'Your account isn’t linked to a worker profile. Ask your admin.', { code: 'NO_WORKER' });
  return workerId;
}

// ---------- worker endpoints: /api/me/time-off ----------

export const myTimeOffRouter = Router();
myTimeOffRouter.use(requireAuth);

/**
 * All my time off: requests in any state and time off my admin added. Newest first.
 * Pending and approved time off that hasn't ended also lists my shifts during it, because
 * approving doesn't take me off them (I may need to swap or call out, or ask my manager).
 */
myTimeOffRouter.get(
  '/',
  ah(async (req, res) => {
    const org = req.user!;
    const rows = await prisma.timeOff.findMany({
      where: { organizationId: org.organizationId, workerId: workerOf(req) },
      orderBy: [{ startUtc: 'desc' }],
      take: 200,
    });
    const names = await adminNames(org.organizationId, rows.map((r) => r.decidedByEmail));
    const now = Date.now();
    const requests = await Promise.all(
      rows.map(async (r) => ({
        ...view(r, org.tz, names),
        shifts: (r.status === 'PENDING' || r.status === 'APPROVED') && r.endUtc.getTime() > now ? await conflictingShifts(org, r) : [],
      })),
    );
    res.json({ requests });
  }),
);


/** A real calendar date as YYYY-MM-DD (so 2026-02-30 is refused, not rolled over). */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date')
  .refine((s) => {
    const d = new Date(`${s}T12:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'That date doesn’t exist');

const requestBody = z
  .object({
    type: z.enum(LEAVE_TYPES),
    startDate: isoDate,
    endDate: isoDate,
    notes: z.string().trim().max(500).default(''),
  })
  .refine((v) => v.endDate >= v.startDate, { message: 'The end date needs to be on or after the start date.', path: ['endDate'] });

/** Ask for time off. It's PENDING until an admin decides. */
myTimeOffRouter.post(
  '/',
  ah(async (req, res) => {
    const org = req.user!;
    const workerId = workerOf(req);
    const body = requestBody.parse(req.body);

    const today = todayIn(org);
    // Sick days are often logged after the fact, so the recent past is allowed.
    if (body.startDate < addDays(today, -30, org.tz)) throw new HttpError(422, 'That start date is too far in the past.');
    if (body.startDate > addDays(today, 365, org.tz)) throw new HttpError(422, 'Requests can be at most a year ahead.');

    const startUtc = localWallToUtc(body.startDate, 0, org.tz);
    const endUtc = localWallToUtc(addDays(body.endDate, 1, org.tz), 0, org.tz);
    if (endUtc.getTime() - startUtc.getTime() > MAX_DAYS * DAY + 2 * 3_600_000) {
      throw new HttpError(422, `A request can cover at most ${MAX_DAYS} days. Ask your manager for longer leave.`);
    }

    const overlap = await prisma.timeOff.findFirst({
      where: { workerId, status: { in: ['PENDING', 'APPROVED'] }, startUtc: { lt: endUtc }, endUtc: { gt: startUtc } },
    });
    if (overlap) {
      throw new HttpError(409, `You already have ${overlap.status === 'PENDING' ? 'a pending request' : 'approved time off'} for some of those days.`, {
        code: 'OVERLAP',
        timeOffId: overlap.id,
      });
    }

    const t = await prisma.timeOff.create({
      data: {
        organizationId: org.organizationId,
        workerId,
        startUtc,
        endUtc,
        startDate: body.startDate,
        endDate: body.endDate,
        type: body.type,
        reason: body.notes,
        status: 'PENDING',
        source: 'WORKER_APP',
      },
    });
    await audit(org, 'timeoff.request', 'TimeOff', t.id, `${org.name} asked for time off (${LABEL[t.type]})`, undefined, t);
    await notifyAdmins(
      org,
      `Time-off request: ${org.name}`,
      `${org.name} asked for ${LABEL[t.type].toLowerCase()}, ${fmtRange(startUtc, endUtc, org.tz)}.${body.notes ? ` Note: ${body.notes}` : ''} Review it on the Time off page.`,
      'TIME_OFF',
    );
    res.status(201).json(view(t, org.tz, new Map()));
  }),
);

/** Withdraw a pending request, or approved time off from the app that hasn't started yet. */
myTimeOffRouter.post(
  '/:id/cancel',
  ah(async (req, res) => {
    const org = req.user!;
    const workerId = workerOf(req);
    const t = await prisma.timeOff.findFirst({ where: { id: req.params.id, organizationId: org.organizationId, workerId } });
    if (!t) throw new HttpError(404, 'Request not found');
    const cancellable = t.status === 'PENDING' || (t.status === 'APPROVED' && t.source === 'WORKER_APP' && t.startUtc.getTime() > Date.now());
    if (!cancellable) throw new HttpError(409, 'This request can’t be cancelled any more. Ask your manager.', { code: 'BAD_STATE', status: t.status });

    const updated = await prisma.timeOff.update({ where: { id: t.id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    await audit(org, 'timeoff.cancel', 'TimeOff', t.id, `${org.name} cancelled a time-off request`, t, updated);
    if (t.status === 'APPROVED') {
      await notifyAdmins(org, `Time off cancelled: ${org.name}`, `${org.name} cancelled approved time off, ${fmtRange(t.startUtc, t.endUtc, org.tz)}.`, 'TIME_OFF');
    }
    const names = await adminNames(org.organizationId, [updated.decidedByEmail]);
    res.json(view(updated, org.tz, names));
  }),
);

// ---------- admin endpoints: /api/time-off ----------

export const timeOffRouter = Router();
timeOffRouter.use(requireAuth, requireSupervisor);

/** Requests from the worker app (pending first), with how many of the worker's shifts each one overlaps. */
timeOffRouter.get(
  '/',
  ah(async (req, res) => {
    const org = req.user!;
    const { status } = z.object({ status: z.enum([...TIME_OFF_STATUSES, 'ALL']).default('ALL') }).parse(req.query);
    const rows = await prisma.timeOff.findMany({
      where: {
        organizationId: org.organizationId,
        source: 'WORKER_APP',
        ...(status === 'ALL' ? {} : { status }),
        // Old decided requests drop off after 90 days; pending ones always show.
        OR: [{ status: 'PENDING' }, { createdAt: { gte: new Date(Date.now() - 90 * DAY) } }],
      },
      include: { worker: { select: { id: true, name: true, color: true } } },
      orderBy: [{ startUtc: 'asc' }],
    });
    const names = await adminNames(org.organizationId, rows.map((r) => r.decidedByEmail));
    const requests = await Promise.all(
      rows.map(async (r) => ({
        ...view(r, org.tz, names),
        worker: r.worker,
        conflicts: await conflictingShifts(org, r),
      })),
    );
    // Pending first (soonest first), then decided ones (most recent decision first).
    requests.sort((a, b) =>
      a.status === 'PENDING' || b.status === 'PENDING'
        ? Number(b.status === 'PENDING') - Number(a.status === 'PENDING')
        : (b.decidedAt?.getTime() ?? b.createdAt.getTime()) - (a.decidedAt?.getTime() ?? a.createdAt.getTime()),
    );
    res.json({ requests, pending: requests.filter((r) => r.status === 'PENDING').length });
  }),
);

/** The worker's own (not called-out) shifts during the time off. Approving doesn't remove them. Shown to admins and to the worker. */
async function conflictingShifts(org: AuthUser, t: TimeOff) {
  const rows = await prisma.assignment.findMany({
    where: {
      organizationId: org.organizationId,
      workerId: t.workerId,
      status: 'ASSIGNED',
      shift: { startUtc: { lt: t.endUtc }, endUtc: { gt: t.startUtc } },
    },
    include: { shift: { select: { id: true, name: true, localDate: true, startUtc: true, endUtc: true } } },
    orderBy: { shift: { startUtc: 'asc' } },
  });
  return rows.map((a) => ({ assignmentId: a.id, ...a.shift }));
}

const decisionBody = z.object({ note: z.string().trim().max(500).default('') });

async function decide(req: Request, approve: boolean) {
  const org = req.user!;
  const { note } = decisionBody.parse(req.body ?? {});
  const t = await prisma.timeOff.findFirst({
    where: { id: req.params.id, organizationId: org.organizationId },
    include: { worker: { select: { id: true, name: true } } },
  });
  if (!t) throw new HttpError(404, 'Request not found');
  if (t.status !== 'PENDING') throw new HttpError(409, `This request was already ${t.status.toLowerCase()}.`, { code: 'BAD_STATE', status: t.status });

  const { worker, ...before } = t;
  const updated = await prisma.timeOff.update({
    where: { id: t.id },
    data: { status: approve ? 'APPROVED' : 'DENIED', decidedAt: new Date(), decidedByEmail: org.email, decisionNote: note },
  });
  const verb = approve ? 'Approved' : 'Denied';
  await audit(org, `timeoff.${approve ? 'approve' : 'deny'}`, 'TimeOff', t.id, `${verb} time off for ${worker.name}`, before, updated);
  const { startDate, endDate } = datesOf(updated, org.tz);
  const when = startDate === endDate ? startDate : `${startDate} to ${endDate}`;
  await addAlert(org, worker.id, {
    kind: approve ? 'TIME_OFF_APPROVED' : 'TIME_OFF_DENIED',
    title: `Time off ${approve ? 'approved' : 'denied'}`,
    body: `${org.name} ${approve ? 'approved' : 'denied'} your ${LABEL[t.type].toLowerCase()} request (${when}).${note ? ` Note: ${note}` : ''}`,
    timeOffId: t.id,
  });
  return {
    ...view(updated, org.tz, new Map([[org.email, org.name]])),
    worker,
    conflicts: await conflictingShifts(org, updated),
  };
}

timeOffRouter.post('/:id/approve', ah(async (req, res) => res.json(await decide(req, true))));
timeOffRouter.post('/:id/deny', ah(async (req, res) => res.json(await decide(req, false))));
