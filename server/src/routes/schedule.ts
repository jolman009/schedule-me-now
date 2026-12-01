import { Router } from 'express';
import { z } from 'zod';
import {
  Issue,
  effectiveInterval,
  hasErrors,
  rankCandidates,
  validateActualTimes,
  validateAssignment,
  weekStartMonday,
} from '@shift/core';
import { HttpError, ah, audit, config, prisma, requireAuth, requireSupervisor } from '../infra';
import { notifyOpenShift, notifyWorker } from '../notify';
import {
  coverageFor,
  generateWeekShifts,
  getRules,
  guardGaps,
  loadAssignments,
  loadWorkers,
  toProfile,
  toTimes,
} from '../schedule';

export const scheduleRouter = Router();
scheduleRouter.use(requireAuth, requireSupervisor);

const rangeSchema = z.object({ from: z.coerce.date(), to: z.coerce.date() }).refine((r) => r.to > r.from, 'to must be after from');
const force = (q: unknown) => q === true || q === 'true' || q === '1';
const DAY = 86_400_000;

async function getShift(id: string) {
  const shift = await prisma.shift.findUnique({
    where: { id },
    include: { template: true, assignments: { include: { worker: true } } },
  });
  if (!shift) throw new HttpError(404, 'Shift not found');
  return shift;
}

/** Run all validation for putting a worker on a shift with optional actual times. */
async function validateFor(params: {
  workerId: string;
  shiftId: string;
  actualStart?: Date | null;
  actualEnd?: Date | null;
  ignoreAssignmentIds?: string[];
}): Promise<Issue[]> {
  const shift = await getShift(params.shiftId);
  const worker = await prisma.worker.findUnique({ where: { id: params.workerId }, include: { availability: true, timeOff: true } });
  if (!worker) throw new HttpError(404, 'Worker not found');
  const rules = await getRules();
  const theirs = (await loadAssignments(new Date(shift.startUtc.getTime() - 8 * DAY), new Date(shift.endUtc.getTime() + 8 * DAY), { workerId: worker.id }))
    .filter((a) => !params.ignoreAssignmentIds?.includes(a.id))
    .map(toTimes);
  const issues = validateAssignment({
    worker: toProfile(worker),
    shift: { id: shift.id, start: shift.startUtc, end: shift.endUtc },
    actualStart: params.actualStart,
    actualEnd: params.actualEnd,
    workerAssignments: theirs,
    rules,
    tz: config.tz,
  });
  issues.push(
    ...validateActualTimes({
      officialStart: shift.startUtc,
      officialEnd: shift.endUtc,
      actualStart: params.actualStart,
      actualEnd: params.actualEnd,
      earlyStartAllowed: shift.template?.earlyStartAllowed ?? false,
      maxEarlyStartMinutes: shift.template?.maxEarlyStartMinutes ?? 0,
    }),
  );
  // Headcount: extra people are allowed (handoffs, training) but flagged.
  const others = shift.assignments.filter(
    (a) => a.status === 'ASSIGNED' && a.workerId !== worker.id && !params.ignoreAssignmentIds?.includes(a.id),
  );
  if (others.length >= shift.headcount) {
    issues.push({
      code: 'OVERSTAFFED',
      severity: 'warning',
      message: `${shift.name} needs ${shift.headcount} ${shift.headcount === 1 ? 'person' : 'people'} and already has ${others.length}`,
    });
  }
  return issues;
}

function assertNoErrors(issues: Issue[]) {
  if (hasErrors(issues)) {
    throw new HttpError(422, issues.filter((i) => i.severity === 'error').map((i) => i.message).join('; '), {
      code: 'VALIDATION',
      issues,
    });
  }
}

// ---------- shifts & coverage ----------
scheduleRouter.get(
  '/shifts',
  ah(async (req, res) => {
    const { from, to } = rangeSchema.parse(req.query);
    const shifts = await prisma.shift.findMany({
      where: { startUtc: { lt: to }, endUtc: { gt: from } },
      include: { template: true, assignments: { include: { worker: true }, orderBy: { createdAt: 'asc' } } },
      orderBy: { startUtc: 'asc' },
    });
    res.json(shifts);
  }),
);

scheduleRouter.get(
  '/coverage',
  ah(async (req, res) => {
    const { from, to } = rangeSchema.parse(req.query);
    res.json(await coverageFor(from, to));
  }),
);

scheduleRouter.post(
  '/weeks/:monday/generate',
  ah(async (req, res) => {
    const monday = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(req.params.monday);
    if (weekStartMonday(monday, config.tz) !== monday) throw new HttpError(400, `${monday} is not a Monday`);
    const result = await generateWeekShifts(monday);
    await audit(req.user, 'week.generate', 'Week', monday, `Generated ${result.created} shifts for week of ${monday}`);
    for (const s of await prisma.shift.findMany({ where: { weekStart: monday, assignments: { none: {} } } })) {
      if (result.created) await notifyOpenShift(s, 'newly generated week');
    }
    res.json(result);
  }),
);

/** One-off extra shift (e.g. to plug a gap). */
scheduleRouter.post(
  '/shifts',
  ah(async (req, res) => {
    const body = z
      .object({
        name: z.string().min(1).max(60),
        startUtc: z.coerce.date(),
        endUtc: z.coerce.date(),
        notes: z.string().default(''),
        positionId: z.string().nullable().optional(),
        headcount: z.number().int().min(1).max(50).default(1),
        breakMinutes: z.number().int().min(0).max(240).default(0),
      })
      .refine((v) => v.endUtc > v.startUtc, 'End must be after start')
      .parse(req.body);
    const { DateTime } = await import('luxon');
    const local = DateTime.fromJSDate(body.startUtc, { zone: config.tz });
    const shift = await prisma.shift.create({
      data: { ...body, localDate: local.toISODate()!, weekStart: weekStartMonday(body.startUtc, config.tz) },
    });
    await audit(req.user, 'shift.create', 'Shift', shift.id, `Created extra shift ${shift.name}`, undefined, shift);
    await notifyOpenShift(shift, 'new extra shift');
    res.status(201).json(shift);
  }),
);

scheduleRouter.patch(
  '/shifts/:id',
  ah(async (req, res) => {
    const before = await getShift(req.params.id);
    const body = z
      .object({ startUtc: z.coerce.date().optional(), endUtc: z.coerce.date().optional(), notes: z.string().optional(), name: z.string().optional() })
      .parse(req.body);
    const start = body.startUtc ?? before.startUtc;
    const end = body.endUtc ?? before.endUtc;
    if (end <= start) throw new HttpError(400, 'End must be after start');
    await guardGaps({
      windowStart: Math.min(start.getTime(), before.startUtc.getTime()) - DAY,
      windowEnd: Math.max(end.getTime(), before.endUtc.getTime()) + DAY,
      force: force(req.query.force),
      apply: (list) => list.map((a) => (a.shiftId === before.id ? { ...a, officialStart: start, officialEnd: end } : a)),
    });
    const shift = await prisma.shift.update({ where: { id: before.id }, data: { ...body } });
    await audit(req.user, 'shift.update', 'Shift', shift.id, `Changed shift ${shift.name} times`, before, shift);
    for (const a of before.assignments.filter((x) => x.status === 'ASSIGNED')) {
      await notifyWorker('CHANGED', a.worker, shift, 'Shift times were changed.');
    }
    res.json(shift);
  }),
);

scheduleRouter.delete(
  '/shifts/:id',
  ah(async (req, res) => {
    const before = await getShift(req.params.id);
    await guardGaps({
      windowStart: before.startUtc.getTime() - DAY,
      windowEnd: before.endUtc.getTime() + DAY,
      force: force(req.query.force),
      // Removing the shift removes everything it contributes, so model it as zero coverage.
      apply: (list) => list.filter((a) => a.shiftId !== before.id),
    });
    await prisma.shift.delete({ where: { id: before.id } });
    await audit(req.user, 'shift.delete', 'Shift', before.id, `Removed shift ${before.name} (${before.localDate})`, before);
    for (const a of before.assignments.filter((x) => x.status === 'ASSIGNED')) {
      await notifyWorker('UNASSIGNED', a.worker, before, 'The shift was removed.');
    }
    res.status(204).end();
  }),
);

scheduleRouter.get(
  '/shifts/:id/candidates',
  ah(async (req, res) => {
    const shift = await getShift(req.params.id);
    const [workers, rules] = await Promise.all([loadWorkers(), getRules()]);
    const all = (await loadAssignments(new Date(shift.startUtc.getTime() - 8 * DAY), new Date(shift.endUtc.getTime() + 8 * DAY))).map(toTimes);
    const onShift = shift.assignments.filter((a) => a.status === 'ASSIGNED').map((a) => a.workerId);
    const ranked = rankCandidates(
      { id: shift.id, start: shift.startUtc, end: shift.endUtc },
      workers.filter((w) => w.active).map(toProfile),
      all,
      rules,
      config.tz,
      onShift,
    );
    res.json(ranked);
  }),
);

// ---------- assignments ----------
const timesSchema = z.object({
  actualStartUtc: z.coerce.date().nullable().optional(),
  actualEndUtc: z.coerce.date().nullable().optional(),
  earlyStartReason: z.string().max(200).optional(),
});

scheduleRouter.post(
  '/shifts/:id/assignments',
  ah(async (req, res) => {
    const body = timesSchema.extend({ workerId: z.string() }).parse(req.body);
    const shift = await getShift(req.params.id);
    const issues = await validateFor({
      workerId: body.workerId,
      shiftId: shift.id,
      actualStart: body.actualStartUtc,
      actualEnd: body.actualEndUtc,
    });
    assertNoErrors(issues);
    // Shortened actual times could still create a gap.
    if (body.actualStartUtc || body.actualEndUtc) {
      await guardGaps({
        windowStart: shift.startUtc.getTime() - DAY,
        windowEnd: shift.endUtc.getTime() + DAY,
        force: force(req.query.force),
        apply: (list) => [
          ...list,
          {
            id: 'new',
            shiftId: shift.id,
            workerId: body.workerId,
            officialStart: shift.startUtc,
            officialEnd: shift.endUtc,
            actualStart: body.actualStartUtc,
            actualEnd: body.actualEndUtc,
          },
        ],
      });
    }
    const a = await prisma.assignment.create({
      data: {
        shiftId: shift.id,
        workerId: body.workerId,
        actualStartUtc: body.actualStartUtc ?? null,
        actualEndUtc: body.actualEndUtc ?? null,
        earlyStartReason: body.earlyStartReason ?? '',
      },
      include: { worker: true, shift: true },
    });
    await audit(req.user, 'assignment.create', 'Assignment', a.id, `Assigned ${a.worker.name} to ${shift.name} (${shift.localDate})`, undefined, a);
    await notifyWorker('ASSIGNED', a.worker, shift);
    res.status(201).json({ assignment: a, warnings: issues.filter((i) => i.severity === 'warning') });
  }),
);

scheduleRouter.patch(
  '/assignments/:id',
  ah(async (req, res) => {
    const before = await prisma.assignment.findUnique({ where: { id: req.params.id }, include: { worker: true, shift: true } });
    if (!before) throw new HttpError(404, 'Assignment not found');
    const body = timesSchema.extend({ workerId: z.string().optional() }).parse(req.body);
    const next = {
      workerId: body.workerId ?? before.workerId,
      actualStartUtc: body.actualStartUtc === undefined ? before.actualStartUtc : body.actualStartUtc,
      actualEndUtc: body.actualEndUtc === undefined ? before.actualEndUtc : body.actualEndUtc,
    };
    const issues = await validateFor({
      workerId: next.workerId,
      shiftId: before.shiftId,
      actualStart: next.actualStartUtc,
      actualEnd: next.actualEndUtc,
      ignoreAssignmentIds: [before.id],
    });
    assertNoErrors(issues);
    const oldIv = effectiveInterval(toTimes(before));
    await guardGaps({
      windowStart: Math.min(oldIv.start, next.actualStartUtc?.getTime() ?? oldIv.start) - DAY,
      windowEnd: Math.max(oldIv.end, next.actualEndUtc?.getTime() ?? oldIv.end) + DAY,
      force: force(req.query.force),
      apply: (list) =>
        list.map((a) => (a.id === before.id ? { ...a, actualStart: next.actualStartUtc, actualEnd: next.actualEndUtc } : a)),
    });
    const a = await prisma.assignment.update({
      where: { id: before.id },
      data: { ...next, earlyStartReason: body.earlyStartReason ?? before.earlyStartReason },
      include: { worker: true, shift: true },
    });
    await audit(req.user, 'assignment.update', 'Assignment', a.id, `Updated ${a.worker.name} on ${a.shift.name} (${a.shift.localDate})`, before, a);
    await notifyWorker(before.workerId === a.workerId ? 'CHANGED' : 'ASSIGNED', a.worker, a.shift);
    if (before.workerId !== a.workerId) await notifyWorker('UNASSIGNED', before.worker, a.shift);
    res.json({ assignment: a, warnings: issues.filter((i) => i.severity === 'warning') });
  }),
);

scheduleRouter.delete(
  '/assignments/:id',
  ah(async (req, res) => {
    const before = await prisma.assignment.findUnique({ where: { id: req.params.id }, include: { worker: true, shift: true } });
    if (!before) throw new HttpError(404, 'Assignment not found');
    const iv = effectiveInterval(toTimes(before));
    await guardGaps({
      windowStart: iv.start - DAY,
      windowEnd: iv.end + DAY,
      force: force(req.query.force),
      apply: (list) => list.filter((a) => a.id !== before.id),
    });
    await prisma.assignment.delete({ where: { id: before.id } });
    await audit(req.user, 'assignment.delete', 'Assignment', before.id, `Unassigned ${before.worker.name} from ${before.shift.name} (${before.shift.localDate})`, before);
    await notifyWorker('UNASSIGNED', before.worker, before.shift);
    const remaining = await prisma.assignment.count({ where: { shiftId: before.shiftId, status: 'ASSIGNED' } });
    if (!remaining) await notifyOpenShift(before.shift, `${before.worker.name} was unassigned`);
    res.status(204).end();
  }),
);

/** Call-out: always allowed (it's a fact, not a choice) — returns ranked replacements. */
scheduleRouter.post(
  '/assignments/:id/callout',
  ah(async (req, res) => {
    const { reason } = z.object({ reason: z.string().max(200).default('') }).parse(req.body ?? {});
    const before = await prisma.assignment.findUnique({ where: { id: req.params.id }, include: { worker: true, shift: true } });
    if (!before) throw new HttpError(404, 'Assignment not found');
    const a = await prisma.assignment.update({
      where: { id: before.id },
      data: { status: 'CALLED_OUT', calloutReason: reason },
      include: { worker: true, shift: true },
    });
    await audit(req.user, 'assignment.callout', 'Assignment', a.id, `${a.worker.name} called out of ${a.shift.name} (${a.shift.localDate})${reason ? ': ' + reason : ''}`, before, a);
    await notifyWorker('CALLOUT', a.worker, a.shift, reason);
    await notifyOpenShift(a.shift, `${a.worker.name} called out`);

    const [workers, rules] = await Promise.all([loadWorkers(), getRules()]);
    const all = (await loadAssignments(new Date(a.shift.startUtc.getTime() - 8 * DAY), new Date(a.shift.endUtc.getTime() + 8 * DAY))).map(toTimes);
    const replacements = rankCandidates(
      { id: a.shiftId, start: a.shift.startUtc, end: a.shift.endUtc },
      workers.filter((w) => w.active).map(toProfile),
      all,
      rules,
      config.tz,
      [a.workerId],
    );
    // Offer the open shift to the top 3 eligible replacements (stubbed SMS/email).
    for (const r of replacements.filter((x) => x.eligible).slice(0, 3)) {
      const w = workers.find((x) => x.id === r.workerId)!;
      await notifyWorker('OPEN', w, a.shift, 'Reply to your supervisor if you can cover.');
    }
    res.json({ assignment: a, replacements });
  }),
);

/** Swap the workers on two assignments. Both directions are validated. */
scheduleRouter.post(
  '/assignments/swap',
  ah(async (req, res) => {
    const { a: aId, b: bId } = z.object({ a: z.string(), b: z.string() }).parse(req.body);
    const [a, b] = await Promise.all(
      [aId, bId].map((id) => prisma.assignment.findUnique({ where: { id }, include: { worker: true, shift: true } })),
    );
    if (!a || !b) throw new HttpError(404, 'Assignment not found');
    if (a.workerId === b.workerId) throw new HttpError(400, 'Both assignments belong to the same worker');
    const ignore = [a.id, b.id];
    const issuesA = await validateFor({ workerId: b.workerId, shiftId: a.shiftId, ignoreAssignmentIds: ignore });
    const issuesB = await validateFor({ workerId: a.workerId, shiftId: b.shiftId, ignoreAssignmentIds: ignore });
    assertNoErrors([...issuesA, ...issuesB]);
    await prisma.$transaction([
      prisma.assignment.update({ where: { id: a.id }, data: { workerId: b.workerId, actualStartUtc: null, actualEndUtc: null } }),
      prisma.assignment.update({ where: { id: b.id }, data: { workerId: a.workerId, actualStartUtc: null, actualEndUtc: null } }),
    ]);
    await audit(req.user, 'assignment.swap', 'Assignment', `${a.id},${b.id}`, `Swapped ${a.worker.name} (${a.shift.name} ${a.shift.localDate}) with ${b.worker.name} (${b.shift.name} ${b.shift.localDate})`, { a, b });
    await notifyWorker('CHANGED', a.worker, b.shift, 'Swap approved.');
    await notifyWorker('CHANGED', b.worker, a.shift, 'Swap approved.');
    res.json({ ok: true, warnings: [...issuesA, ...issuesB].filter((i) => i.severity === 'warning') });
  }),
);
