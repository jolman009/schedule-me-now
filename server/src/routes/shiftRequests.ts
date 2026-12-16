import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Assignment, Shift, ShiftRequest, Worker } from '@prisma/client';
import { fmtRange } from '@shift/core';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor, type AuthUser } from '../infra';
import { addAlert, notifyAdmins, notifyWorker } from '../notify';
import { applySwap, assertNoErrors, getAssignment, recordCallout, validateFor, validateSwap } from '../assignmentRules';

/**
 * Shift actions from the worker app (Stratos Workforce):
 *  - Call out of one of my shifts. Takes effect at once, like an admin's call-out.
 *  - Ask to pick up an open shift. An admin approves or denies it.
 *  - Ask a coworker to swap shifts. The coworker accepts or declines, then an admin approves or denies.
 * Nothing on the schedule changes until an admin approves (except call-outs), and every
 * approval runs the same checks as the admin's own schedule edits.
 */

const DAY = 86_400_000;
/** How far ahead workers see open shifts and coworkers' shifts to swap with. */
const LOOKAHEAD_DAYS = 14;
const OPEN_STATUSES = ['WAITING_FOR_COWORKER', 'PENDING'];

function workerOf(req: Request) {
  const workerId = req.user!.workerId;
  if (!workerId) throw new HttpError(403, 'Your account isn’t linked to a worker profile. Ask your admin.', { code: 'NO_WORKER' });
  return workerId;
}

const shiftView = (s: Pick<Shift, 'id' | 'name' | 'localDate' | 'startUtc' | 'endUtc'>) => ({
  id: s.id,
  name: s.name,
  localDate: s.localDate,
  startUtc: s.startUtc,
  endUtc: s.endUtc,
});

const withPeople = {
  requester: { select: { id: true, name: true, color: true } },
  targetWorker: { select: { id: true, name: true, color: true } },
  shift: true,
  assignment: { include: { shift: true } },
} as const;

type RequestRow = ShiftRequest & {
  requester: Pick<Worker, 'id' | 'name' | 'color'>;
  targetWorker: Pick<Worker, 'id' | 'name' | 'color'> | null;
  shift: Shift;
  assignment: (Assignment & { shift: Shift }) | null;
};

/** Admin names by email, so workers see who decided. */
async function adminNames(orgId: string, emails: (string | null)[]) {
  const list = [...new Set(emails.filter((e): e is string => !!e))];
  if (!list.length) return new Map<string, string>();
  const users = await prisma.user.findMany({ where: { organizationId: orgId, email: { in: list } }, select: { email: true, name: true } });
  return new Map(users.map((u) => [u.email, u.name]));
}

function requestView(r: RequestRow, names: Map<string, string>) {
  return {
    id: r.id,
    type: r.type as 'PICKUP' | 'SWAP',
    status: r.status,
    requester: r.requester,
    /** The shift the requester gets: the open shift, or the coworker's shift in a swap. */
    shift: shiftView(r.shift),
    /** Swap only: the requester's own shift they give away (null if it was removed meanwhile). */
    giveShift: r.type === 'SWAP' ? (r.assignment ? shiftView(r.assignment.shift) : null) : undefined,
    coworker: r.targetWorker,
    note: r.note,
    createdAt: r.createdAt,
    coworkerRespondedAt: r.coworkerRespondedAt,
    decidedAt: r.decidedAt,
    decidedBy: r.decidedByEmail ? names.get(r.decidedByEmail) ?? r.decidedByEmail : null,
    decisionNote: r.decisionNote,
  };
}

async function loadRequest(org: AuthUser, id: string) {
  const r = await prisma.shiftRequest.findFirst({ where: { id, organizationId: org.organizationId }, include: withPeople });
  if (!r) throw new HttpError(404, 'Request not found');
  return r;
}

/** Shifts in this business that start in the future and still need people. */
async function openShifts(org: AuthUser, from: Date, to: Date) {
  const shifts = await prisma.shift.findMany({
    where: { organizationId: org.organizationId, startUtc: { gt: from, lt: to } },
    include: { assignments: { where: { status: 'ASSIGNED' }, select: { workerId: true } } },
    orderBy: { startUtc: 'asc' },
  });
  return shifts.filter((s) => s.assignments.length < s.headcount);
}

const when = (org: AuthUser, s: Pick<Shift, 'startUtc' | 'endUtc'>) => fmtRange(s.startUtc, s.endUtc, org.tz);

// =====================================================================
// Worker endpoints, mounted at /api/me
// =====================================================================

export const myShiftActionsRouter = Router();

/** Open shifts in the next two weeks that I could ask to pick up, with my request if I already asked. */
myShiftActionsRouter.get(
  '/open-shifts',
  requireAuth,
  ah(async (req, res) => {
    const org = req.user!;
    const workerId = workerOf(req);
    const now = new Date();
    const shifts = (await openShifts(org, now, new Date(now.getTime() + LOOKAHEAD_DAYS * DAY))).filter(
      (s) => !s.assignments.some((a) => a.workerId === workerId),
    );
    const mine = await prisma.shiftRequest.findMany({
      where: { requesterId: workerId, type: 'PICKUP', status: 'PENDING', shiftId: { in: shifts.map((s) => s.id) } },
      select: { id: true, shiftId: true },
    });
    res.json({
      shifts: shifts.map((s) => ({
        ...shiftView(s),
        spotsOpen: s.headcount - s.assignments.length,
        myRequestId: mine.find((m) => m.shiftId === s.id)?.id ?? null,
      })),
    });
  }),
);

/** Call out of one of my shifts. It's recorded at once and my admins are told. */
myShiftActionsRouter.post(
  '/assignments/:id/callout',
  requireAuth,
  ah(async (req, res) => {
    const org = req.user!;
    const workerId = workerOf(req);
    const { reason } = z.object({ reason: z.string().trim().min(1, 'Please say why you can’t make it.').max(200) }).parse(req.body ?? {});
    const a = await prisma.assignment.findFirst({ where: { id: req.params.id, organizationId: org.organizationId, workerId } });
    if (!a) throw new HttpError(404, 'Shift not found');
    const full = await getAssignment(org, a.id);
    if (full.status !== 'ASSIGNED') throw new HttpError(409, 'You already called out of this shift.', { code: 'BAD_STATE' });
    if (full.shift.endUtc.getTime() <= Date.now()) throw new HttpError(409, 'This shift has already ended.', { code: 'ENDED' });
    const { assignment } = await recordCallout(org, full, reason, 'WORKER');
    // Workers don't see the ranked replacement list: that's for admins.
    res.json({ id: assignment.id, status: assignment.status, calloutReason: assignment.calloutReason, shift: shiftView(assignment.shift) });
  }),
);

/** Coworkers' shifts I could swap one of mine for (next two weeks, not ones I'm already on). */
myShiftActionsRouter.get(
  '/swap-options',
  requireAuth,
  ah(async (req, res) => {
    const org = req.user!;
    const workerId = workerOf(req);
    const { assignmentId } = z.object({ assignmentId: z.string().max(64) }).parse(req.query);
    const mine = await prisma.assignment.findFirst({ where: { id: assignmentId, organizationId: org.organizationId, workerId, status: 'ASSIGNED' } });
    if (!mine) throw new HttpError(404, 'Shift not found');
    const now = new Date();
    const myShiftIds = (await prisma.assignment.findMany({ where: { workerId, status: 'ASSIGNED' }, select: { shiftId: true } })).map((a) => a.shiftId);
    const rows = await prisma.assignment.findMany({
      where: {
        organizationId: org.organizationId,
        status: 'ASSIGNED',
        workerId: { not: workerId },
        worker: { active: true },
        shiftId: { notIn: myShiftIds },
        shift: { startUtc: { gt: now, lt: new Date(now.getTime() + LOOKAHEAD_DAYS * DAY) } },
      },
      include: { shift: true, worker: { select: { id: true, name: true, color: true } } },
      orderBy: { shift: { startUtc: 'asc' } },
      take: 200,
    });
    res.json({ options: rows.map((r) => ({ assignmentId: r.id, shift: shiftView(r.shift), coworker: r.worker })) });
  }),
);

/** My pickup and swap requests, and swaps coworkers asked me for. Open ones first. */
myShiftActionsRouter.get(
  '/shift-requests',
  requireAuth,
  ah(async (req, res) => {
    const org = req.user!;
    const workerId = workerOf(req);
    const rows = await prisma.shiftRequest.findMany({
      where: {
        organizationId: org.organizationId,
        OR: [{ requesterId: workerId }, { targetWorkerId: workerId }],
        AND: [{ OR: [{ status: { in: OPEN_STATUSES } }, { updatedAt: { gte: new Date(Date.now() - 60 * DAY) } }] }],
      },
      include: withPeople,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const names = await adminNames(org.organizationId, rows.map((r) => r.decidedByEmail));
    res.json({
      requests: rows.map((r) => ({
        ...requestView(r, names),
        direction: r.requesterId === workerId ? 'OUTGOING' : 'INCOMING',
        canCancel: r.requesterId === workerId && OPEN_STATUSES.includes(r.status),
        canRespond: r.targetWorkerId === workerId && r.status === 'WAITING_FOR_COWORKER',
      })),
    });
  }),
);

const newRequest = z.discriminatedUnion('type', [
  z.object({ type: z.literal('PICKUP'), shiftId: z.string(), note: z.string().trim().max(300).default('') }),
  z.object({ type: z.literal('SWAP'), assignmentId: z.string(), targetAssignmentId: z.string(), note: z.string().trim().max(300).default('') }),
]);

/** Ask to pick up an open shift, or ask a coworker to swap. */
myShiftActionsRouter.post(
  '/shift-requests',
  requireAuth,
  ah(async (req, res) => {
    const org = req.user!;
    const workerId = workerOf(req);
    const body = newRequest.parse(req.body ?? {});
    const now = Date.now();

    if (body.type === 'PICKUP') {
      const shift = await prisma.shift.findFirst({
        where: { id: body.shiftId, organizationId: org.organizationId },
        include: { assignments: { where: { status: 'ASSIGNED' }, select: { workerId: true } } },
      });
      if (!shift) throw new HttpError(404, 'Shift not found');
      if (shift.startUtc.getTime() <= now) throw new HttpError(409, 'This shift has already started.', { code: 'STARTED' });
      if (shift.assignments.some((a) => a.workerId === workerId)) throw new HttpError(409, 'You’re already on this shift.', { code: 'ALREADY_ON' });
      if (shift.assignments.length >= shift.headcount) throw new HttpError(409, 'This shift was already filled.', { code: 'FULL' });
      const dup = await prisma.shiftRequest.findFirst({ where: { requesterId: workerId, shiftId: shift.id, type: 'PICKUP', status: 'PENDING' } });
      if (dup) throw new HttpError(409, 'You already asked for this shift.', { code: 'DUPLICATE', requestId: dup.id });
      // Same checks an admin's assignment runs (double-booking, rest, time off, availability, hours).
      assertNoErrors(await validateFor(org, { workerId, shiftId: shift.id }));

      const r = await prisma.shiftRequest.create({
        data: { organizationId: org.organizationId, type: 'PICKUP', status: 'PENDING', requesterId: workerId, shiftId: shift.id, note: body.note },
        include: withPeople,
      });
      await audit(org, 'shiftrequest.pickup', 'ShiftRequest', r.id, `${org.name} asked to pick up ${shift.name} (${shift.localDate})`, undefined, r);
      await notifyAdmins(
        org,
        `Pickup request: ${org.name}`,
        `${org.name} asked to pick up ${shift.name}, ${when(org, shift)}.${body.note ? ` Note: ${body.note}` : ''} Review it on the Shift requests page.`,
        'OPEN',
      );
      res.status(201).json(requestView(r, new Map()));
      return;
    }

    // SWAP
    const mine = await prisma.assignment.findFirst({ where: { id: body.assignmentId, organizationId: org.organizationId, workerId } });
    if (!mine) throw new HttpError(404, 'Your shift wasn’t found');
    const theirs = await prisma.assignment.findFirst({ where: { id: body.targetAssignmentId, organizationId: org.organizationId } });
    if (!theirs) throw new HttpError(404, 'That coworker’s shift wasn’t found');
    const [a, b] = await Promise.all([getAssignment(org, mine.id), getAssignment(org, theirs.id)]);
    if (b.workerId === workerId) throw new HttpError(400, 'Pick a coworker’s shift to swap with.');
    if (a.shift.startUtc.getTime() <= now || b.shift.startUtc.getTime() <= now) {
      throw new HttpError(409, 'Only shifts that haven’t started yet can be swapped.', { code: 'STARTED' });
    }
    const dup = await prisma.shiftRequest.findFirst({
      where: { type: 'SWAP', status: { in: OPEN_STATUSES }, assignmentId: a.id, targetAssignmentId: b.id },
    });
    if (dup) throw new HttpError(409, 'You already asked for this swap.', { code: 'DUPLICATE', requestId: dup.id });
    await validateSwap(org, a, b);

    const r = await prisma.shiftRequest.create({
      data: {
        organizationId: org.organizationId,
        type: 'SWAP',
        status: 'WAITING_FOR_COWORKER',
        requesterId: workerId,
        shiftId: b.shiftId,
        assignmentId: a.id,
        targetAssignmentId: b.id,
        targetWorkerId: b.workerId,
        note: body.note,
      },
      include: withPeople,
    });
    await audit(org, 'shiftrequest.swap', 'ShiftRequest', r.id, `${a.worker.name} asked ${b.worker.name} to swap ${a.shift.name} (${a.shift.localDate}) for ${b.shift.name} (${b.shift.localDate})`, undefined, r);
    await addAlert(org, b.workerId, {
      kind: 'SWAP_REQUEST',
      title: `Swap request from ${a.worker.name}`,
      body: `${a.worker.name} would like your ${b.shift.name} shift (${when(org, b.shift)}) and to give you their ${a.shift.name} shift (${when(org, a.shift)}).${body.note ? ` Note: ${body.note}` : ''}`,
      shiftId: b.shiftId,
    });
    res.status(201).json(requestView(r, new Map()));
  }),
);

/** Withdraw my own request while it's still open. */
myShiftActionsRouter.post(
  '/shift-requests/:id/cancel',
  requireAuth,
  ah(async (req, res) => {
    const org = req.user!;
    const workerId = workerOf(req);
    const r = await loadRequest(org, req.params.id);
    if (r.requesterId !== workerId) throw new HttpError(404, 'Request not found');
    if (!OPEN_STATUSES.includes(r.status)) throw new HttpError(409, `This request was already ${r.status.toLowerCase()}.`, { code: 'BAD_STATE', status: r.status });
    const updated = await prisma.shiftRequest.update({ where: { id: r.id }, data: { status: 'CANCELLED' }, include: withPeople });
    await audit(org, 'shiftrequest.cancel', 'ShiftRequest', r.id, `${org.name} cancelled a ${r.type.toLowerCase()} request`, r, updated);
    if (r.type === 'SWAP' && r.targetWorkerId) {
      await addAlert(org, r.targetWorkerId, { kind: 'SWAP_CANCELLED', title: 'Swap request withdrawn', body: `${r.requester.name} withdrew their swap request for your ${r.shift.name} shift (${when(org, r.shift)}).`, shiftId: r.shiftId });
    }
    res.json(requestView(updated, new Map()));
  }),
);

/** A coworker answers a swap request: accept (it goes to an admin) or decline. */
async function respond(req: Request, accept: boolean) {
  const org = req.user!;
  const workerId = workerOf(req);
  const r = await loadRequest(org, req.params.id);
  if (r.type !== 'SWAP' || r.targetWorkerId !== workerId) throw new HttpError(404, 'Request not found');
  if (r.status !== 'WAITING_FOR_COWORKER') throw new HttpError(409, `This request was already ${r.status.toLowerCase().replace(/_/g, ' ')}.`, { code: 'BAD_STATE', status: r.status });

  if (accept) {
    // Check it still works before bothering an admin.
    if (!r.assignmentId || !r.targetAssignmentId) throw new HttpError(409, 'One of these shifts was removed from the schedule.', { code: 'GONE' });
    await validateSwap(org, await getAssignment(org, r.assignmentId), await getAssignment(org, r.targetAssignmentId));
  }
  const updated = await prisma.shiftRequest.update({
    where: { id: r.id },
    data: { status: accept ? 'PENDING' : 'DECLINED', coworkerRespondedAt: new Date() },
    include: withPeople,
  });
  await audit(org, `shiftrequest.${accept ? 'accept' : 'decline'}`, 'ShiftRequest', r.id, `${org.name} ${accept ? 'accepted' : 'declined'} ${r.requester.name}’s swap request`, r, updated);
  const give = r.assignment?.shift;
  await addAlert(org, r.requesterId, {
    kind: accept ? 'SWAP_ACCEPTED' : 'SWAP_DECLINED',
    title: accept ? 'Swap accepted, waiting for your manager' : 'Swap declined',
    body: `${org.name} ${accept ? 'accepted' : 'declined'} your swap request${give ? ` (your ${give.name} for their ${r.shift.name})` : ''}.${accept ? ' Your manager still needs to approve it.' : ''}`,
    shiftId: r.shiftId,
  });
  if (accept) {
    await notifyAdmins(
      org,
      `Swap request: ${r.requester.name} ↔ ${org.name}`,
      `${r.requester.name} and ${org.name} want to swap ${give ? `${give.name} (${when(org, give)})` : 'a shift'} for ${r.shift.name} (${when(org, r.shift)}). Review it on the Shift requests page.`,
      'CHANGED',
    );
  }
  return requestView(updated, new Map());
}

myShiftActionsRouter.post('/shift-requests/:id/accept', requireAuth, ah(async (req, res) => res.json(await respond(req, true))));
myShiftActionsRouter.post('/shift-requests/:id/decline', requireAuth, ah(async (req, res) => res.json(await respond(req, false))));

// =====================================================================
// Admin endpoints, mounted at /api/shift-requests
// =====================================================================

export const shiftRequestsRouter = Router();
shiftRequestsRouter.use(requireAuth, requireSupervisor);

/** Requests waiting for an admin first (soonest shift first), then recent ones. */
shiftRequestsRouter.get(
  '/',
  ah(async (req, res) => {
    const org = req.user!;
    const rows = await prisma.shiftRequest.findMany({
      where: { organizationId: org.organizationId, OR: [{ status: { in: OPEN_STATUSES } }, { updatedAt: { gte: new Date(Date.now() - 90 * DAY) } }] },
      include: withPeople,
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    const names = await adminNames(org.organizationId, rows.map((r) => r.decidedByEmail));
    const requests = rows.map((r) => requestView(r, names));
    const pending = requests.filter((r) => r.status === 'PENDING').sort((a, b) => a.shift.startUtc.getTime() - b.shift.startUtc.getTime());
    const rest = requests.filter((r) => r.status !== 'PENDING');
    res.json({ requests: [...pending, ...rest], pending: pending.length });
  }),
);

const decisionBody = z.object({ note: z.string().trim().max(500).default('') });

async function decide(req: Request, approve: boolean) {
  const org = req.user!;
  const { note } = decisionBody.parse(req.body ?? {});
  const r = await loadRequest(org, req.params.id);
  if (r.status !== 'PENDING') {
    const why = r.status === 'WAITING_FOR_COWORKER' ? 'The coworker hasn’t accepted this swap yet.' : `This request was already ${r.status.toLowerCase()}.`;
    throw new HttpError(409, why, { code: 'BAD_STATE', status: r.status });
  }
  const label = r.type === 'PICKUP' ? 'pickup' : 'swap';

  if (approve && r.type === 'PICKUP') {
    const shift = await prisma.shift.findFirst({ where: { id: r.shiftId }, include: { assignments: true } });
    if (!shift) throw new HttpError(404, 'Shift not found');
    if (shift.endUtc.getTime() <= Date.now()) throw new HttpError(409, 'This shift has already ended.', { code: 'ENDED' });
    const assigned = shift.assignments.filter((a) => a.status === 'ASSIGNED');
    if (assigned.some((a) => a.workerId === r.requesterId)) throw new HttpError(409, `${r.requester.name} is already on this shift.`, { code: 'ALREADY_ON' });
    if (assigned.length >= shift.headcount) {
      throw new HttpError(409, 'This shift is already full. Deny the request, or add the worker from the schedule.', { code: 'FULL' });
    }
    const issues = await validateFor(org, { workerId: r.requesterId, shiftId: shift.id });
    assertNoErrors(issues);
    // Someone who called out and now wants the shift back gets their old row back.
    const old = shift.assignments.find((a) => a.workerId === r.requesterId);
    const a = old
      ? await prisma.assignment.update({ where: { id: old.id }, data: { status: 'ASSIGNED', calloutReason: '' }, include: { worker: true, shift: true } })
      : await prisma.assignment.create({ data: { organizationId: org.organizationId, shiftId: shift.id, workerId: r.requesterId }, include: { worker: true, shift: true } });
    await audit(org, 'assignment.create', 'Assignment', a.id, `Assigned ${a.worker.name} to ${shift.name} (${shift.localDate}) from a pickup request`, undefined, a);
    await notifyWorker(org, 'ASSIGNED', a.worker, shift, `Your pickup request was approved.${note ? ` Note: ${note}` : ''}`);
  }

  if (approve && r.type === 'SWAP') {
    if (!r.assignmentId || !r.targetAssignmentId) throw new HttpError(409, 'One of these shifts was removed from the schedule. Deny the request.', { code: 'GONE' });
    const [a, b] = await Promise.all([getAssignment(org, r.assignmentId), getAssignment(org, r.targetAssignmentId)]);
    if (a.workerId !== r.requesterId || b.workerId !== r.targetWorkerId) {
      throw new HttpError(409, 'Someone else is on one of these shifts now. Deny the request.', { code: 'CHANGED' });
    }
    await validateSwap(org, a, b);
    // Mark this one approved first: applySwap closes other open swaps for the same shifts.
    await prisma.shiftRequest.update({ where: { id: r.id }, data: { status: 'APPROVED', decidedAt: new Date(), decidedByEmail: org.email, decisionNote: note } });
    await applySwap(org, a, b, `Swap approved.${note ? ` Note: ${note}` : ''}`);
  }

  const updated = await prisma.shiftRequest.update({
    where: { id: r.id },
    data: { status: approve ? 'APPROVED' : 'DENIED', decidedAt: new Date(), decidedByEmail: org.email, decisionNote: note },
    include: withPeople,
  });
  await audit(org, `shiftrequest.${approve ? 'approve' : 'deny'}`, 'ShiftRequest', r.id, `${approve ? 'Approved' : 'Denied'} ${r.requester.name}’s ${label} request (${r.shift.name} ${r.shift.localDate})`, r, updated);

  if (!approve) {
    const body = `${org.name} denied your ${label} request for ${r.shift.name} (${when(org, r.shift)}).${note ? ` Note: ${note}` : ''}`;
    await addAlert(org, r.requesterId, { kind: r.type === 'PICKUP' ? 'PICKUP_DENIED' : 'SWAP_DENIED', title: `${r.type === 'PICKUP' ? 'Pickup' : 'Swap'} denied`, body, shiftId: r.shiftId });
    if (r.type === 'SWAP' && r.targetWorkerId) {
      await addAlert(org, r.targetWorkerId, { kind: 'SWAP_DENIED', title: 'Swap denied', body: `${org.name} denied the swap with ${r.requester.name}. You keep your ${r.shift.name} shift.${note ? ` Note: ${note}` : ''}`, shiftId: r.shiftId });
    }
  }

  if (approve && r.type === 'PICKUP') await closeFilledPickups(org, r.shiftId);
  return requestView(updated, new Map([[org.email, org.name]]));
}

/** Once a shift is full, deny the other pickup requests for it and tell those workers. */
async function closeFilledPickups(org: AuthUser, shiftId: string) {
  const shift = await prisma.shift.findFirst({ where: { id: shiftId }, include: { assignments: { where: { status: 'ASSIGNED' } } } });
  if (!shift || shift.assignments.length < shift.headcount) return;
  const others = await prisma.shiftRequest.findMany({ where: { shiftId, type: 'PICKUP', status: 'PENDING' } });
  for (const o of others) {
    await prisma.shiftRequest.update({ where: { id: o.id }, data: { status: 'DENIED', decidedAt: new Date(), decidedByEmail: org.email, decisionNote: 'The shift was filled.' } });
    await addAlert(org, o.requesterId, { kind: 'PICKUP_DENIED', title: 'Shift filled', body: `${shift.name} (${when(org, shift)}) was filled by someone else.`, shiftId });
  }
}

shiftRequestsRouter.post('/:id/approve', ah(async (req, res) => res.json(await decide(req, true))));
shiftRequestsRouter.post('/:id/deny', ah(async (req, res) => res.json(await decide(req, false))));
