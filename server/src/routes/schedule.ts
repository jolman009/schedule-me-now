import { Router } from 'express';
import { z } from 'zod';
import {
  effectiveInterval,
  hasErrors,
  rankCandidates,
  relaxForEndedShift,
  weekStartOf,
} from '@shift/core';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';
import { notifyOpenShift, notifyWorker } from '../notify';
import { applySwap, assertNoErrors, getAssignment, getShift, recordCallout, validateFor, validateSwap } from '../assignmentRules';
import {
  coverageFor,
  generateWeekShifts,
  getRules,
  type Org,
  guardGaps,
  loadAssignments,
  loadWorkers,
  payFor,
  toProfile,
  toTimes,
} from '../schedule';

export const scheduleRouter = Router();
scheduleRouter.use(requireAuth, requireSupervisor);

const rangeSchema = z.object({ from: z.coerce.date(), to: z.coerce.date() }).refine((r) => r.to > r.from, 'to must be after from');
const force = (q: unknown) => q === true || q === 'true' || q === '1';
const DAY = 86_400_000;

// ---------- shifts & coverage ----------
scheduleRouter.get(
  '/shifts',
  ah(async (req, res) => {
    const { from, to } = rangeSchema.parse(req.query);
    const shifts = await prisma.shift.findMany({
      where: { organizationId: req.user!.organizationId, startUtc: { lt: to }, endUtc: { gt: from } },
      include: { template: true, assignments: { include: { worker: true }, orderBy: { createdAt: 'asc' } } },
      orderBy: { startUtc: 'asc' },
    });
    // Earnings per person on the shift (this router is admin-only, so wages never reach workers).
    const pay = await payFor(req.user!, from, to);
    res.json(
      shifts.map((s) => {
        const assignments = s.assignments.map((a) => ({ ...a, pay: pay.get(a.id) ?? null }));
        const paid = assignments.map((a) => a.pay).filter((p) => p != null);
        return {
          ...s,
          assignments,
          // Total for the people on the shift; null when nobody on it has a wage set.
          payCents: paid.some((p) => p.cents != null) ? paid.reduce((sum, p) => sum + (p.cents ?? 0), 0) : null,
          missingWage: paid.some((p) => p.cents == null),
        };
      }),
    );
  }),
);

scheduleRouter.get(
  '/coverage',
  ah(async (req, res) => {
    const { from, to } = rangeSchema.parse(req.query);
    res.json(await coverageFor(req.user!, from, to));
  }),
);

scheduleRouter.post(
  '/weeks/:first/generate',
  ah(async (req, res) => {
    const first = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(req.params.first);
    const org = req.user!;
    if (weekStartOf(first, org.tz, org.weekStartsOn) !== first) {
      const day = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][org.weekStartsOn - 1];
      throw new HttpError(400, `${first} isn't the first day of a week (your weeks start on ${day})`);
    }
    const result = await generateWeekShifts(org, first);
    await audit(org, 'week.generate', 'Week', first, `Generated ${result.created} shifts for week of ${first}`);
    if (result.created) {
      const open = await prisma.shift.findMany({
        where: { organizationId: org.organizationId, weekStart: first, assignments: { none: {} } },
      });
      for (const s of open) await notifyOpenShift(org, s, 'newly generated week');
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
        notes: z.string().max(1000).default(''),
        positionId: z.string().max(64).nullable().optional(),
        headcount: z.number().int().min(1).max(50).default(1),
        breakMinutes: z.number().int().min(0).max(240).default(0),
      })
      .refine((v) => v.endUtc > v.startUtc, 'End must be after start')
      .parse(req.body);
    const org = req.user!;
    const { DateTime } = await import('luxon');
    const local = DateTime.fromJSDate(body.startUtc, { zone: org.tz });
    const shift = await prisma.shift.create({
      data: {
        ...body,
        organizationId: org.organizationId,
        localDate: local.toISODate()!,
        weekStart: weekStartOf(body.startUtc, org.tz, org.weekStartsOn),
      },
    });
    await audit(org, 'shift.create', 'Shift', shift.id, `Created extra shift ${shift.name}`, undefined, shift);
    await notifyOpenShift(org, shift, 'new extra shift');
    res.status(201).json(shift);
  }),
);

scheduleRouter.patch(
  '/shifts/:id',
  ah(async (req, res) => {
    const org = req.user!;
    const before = await getShift(org, req.params.id);
    const body = z
      .object({ startUtc: z.coerce.date().optional(), endUtc: z.coerce.date().optional(), notes: z.string().max(1000).optional(), name: z.string().max(100).optional() })
      .parse(req.body);
    const start = body.startUtc ?? before.startUtc;
    const end = body.endUtc ?? before.endUtc;
    if (end <= start) throw new HttpError(400, 'End must be after start');
    await guardGaps(org, {
      windowStart: Math.min(start.getTime(), before.startUtc.getTime()) - DAY,
      windowEnd: Math.max(end.getTime(), before.endUtc.getTime()) + DAY,
      force: force(req.query.force),
      apply: (list) => list.map((a) => (a.shiftId === before.id ? { ...a, officialStart: start, officialEnd: end } : a)),
    });
    const shift = await prisma.shift.update({ where: { id: before.id }, data: { ...body } });
    await audit(org, 'shift.update', 'Shift', shift.id, `Changed shift ${shift.name} times`, before, shift);
    for (const a of before.assignments.filter((x) => x.status === 'ASSIGNED')) {
      await notifyWorker(org, 'CHANGED', a.worker, shift, 'Shift times were changed.');
    }
    res.json(shift);
  }),
);

scheduleRouter.delete(
  '/shifts/:id',
  ah(async (req, res) => {
    const org = req.user!;
    const before = await getShift(org, req.params.id);
    await guardGaps(org, {
      windowStart: before.startUtc.getTime() - DAY,
      windowEnd: before.endUtc.getTime() + DAY,
      force: force(req.query.force),
      // Removing the shift removes everything it contributes, so model it as zero coverage.
      apply: (list) => list.filter((a) => a.shiftId !== before.id),
    });
    await prisma.shift.delete({ where: { id: before.id } });
    await audit(org, 'shift.delete', 'Shift', before.id, `Removed shift ${before.name} (${before.localDate})`, before);
    for (const a of before.assignments.filter((x) => x.status === 'ASSIGNED')) {
      await notifyWorker(org, 'UNASSIGNED', a.worker, before, 'The shift was removed.');
    }
    res.status(204).end();
  }),
);

scheduleRouter.get(
  '/shifts/:id/candidates',
  ah(async (req, res) => {
    const org = req.user!;
    const shift = await getShift(org, req.params.id);
    const [workers, rules] = await Promise.all([loadWorkers(org), getRules(org)]);
    const all = (await loadAssignments(org, new Date(shift.startUtc.getTime() - 8 * DAY), new Date(shift.endUtc.getTime() + 8 * DAY))).map(toTimes);
    const onShift = shift.assignments.filter((a) => a.status === 'ASSIGNED').map((a) => a.workerId);
    const ranked = rankCandidates(
      { id: shift.id, start: shift.startUtc, end: shift.endUtc },
      workers.filter((w) => w.active).map(toProfile),
      all,
      rules,
      org.tz,
      onShift,
    );
    if (shift.endUtc.getTime() > Date.now()) return void res.json(ranked);
    // A shift that has already ended: anyone who could have worked it can be recorded on it.
    const relaxed = ranked.map((r) => {
      const issues = relaxForEndedShift(r.issues);
      return { ...r, issues, eligible: !hasErrors(issues) };
    });
    res.json(relaxed.sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.score - a.score));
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
    const org = req.user!;
    const body = timesSchema.extend({ workerId: z.string().max(64) }).parse(req.body);
    const shift = await getShift(org, req.params.id);
    const issues = await validateFor(org, {
      workerId: body.workerId,
      shiftId: shift.id,
      actualStart: body.actualStartUtc,
      actualEnd: body.actualEndUtc,
    });
    assertNoErrors(issues);
    // Shortened actual times could still create a gap.
    if (body.actualStartUtc || body.actualEndUtc) {
      await guardGaps(org, {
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
        organizationId: org.organizationId,
        shiftId: shift.id,
        workerId: body.workerId,
        actualStartUtc: body.actualStartUtc ?? null,
        actualEndUtc: body.actualEndUtc ?? null,
        earlyStartReason: body.earlyStartReason ?? '',
      },
      include: { worker: true, shift: true },
    });
    await audit(org, 'assignment.create', 'Assignment', a.id, `Assigned ${a.worker.name} to ${shift.name} (${shift.localDate})`, undefined, a);
    await notifyWorker(org, 'ASSIGNED', a.worker, shift);
    res.status(201).json({ assignment: a, warnings: issues.filter((i) => i.severity === 'warning') });
  }),
);

scheduleRouter.patch(
  '/assignments/:id',
  ah(async (req, res) => {
    const org = req.user!;
    const before = await getAssignment(org, req.params.id);
    const body = timesSchema.extend({ workerId: z.string().max(64).optional() }).parse(req.body);
    const next = {
      workerId: body.workerId ?? before.workerId,
      actualStartUtc: body.actualStartUtc === undefined ? before.actualStartUtc : body.actualStartUtc,
      actualEndUtc: body.actualEndUtc === undefined ? before.actualEndUtc : body.actualEndUtc,
    };
    const issues = await validateFor(org, {
      workerId: next.workerId,
      shiftId: before.shiftId,
      actualStart: next.actualStartUtc,
      actualEnd: next.actualEndUtc,
      ignoreAssignmentIds: [before.id],
    });
    assertNoErrors(issues);
    const oldIv = effectiveInterval(toTimes(before));
    await guardGaps(org, {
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
    await audit(org, 'assignment.update', 'Assignment', a.id, `Updated ${a.worker.name} on ${a.shift.name} (${a.shift.localDate})`, before, a);
    await notifyWorker(org, before.workerId === a.workerId ? 'CHANGED' : 'ASSIGNED', a.worker, a.shift);
    if (before.workerId !== a.workerId) await notifyWorker(org, 'UNASSIGNED', before.worker, a.shift);
    res.json({ assignment: a, warnings: issues.filter((i) => i.severity === 'warning') });
  }),
);

scheduleRouter.delete(
  '/assignments/:id',
  ah(async (req, res) => {
    const org = req.user!;
    const before = await getAssignment(org, req.params.id);
    const iv = effectiveInterval(toTimes(before));
    await guardGaps(org, {
      windowStart: iv.start - DAY,
      windowEnd: iv.end + DAY,
      force: force(req.query.force),
      apply: (list) => list.filter((a) => a.id !== before.id),
    });
    await prisma.assignment.delete({ where: { id: before.id } });
    await audit(org, 'assignment.delete', 'Assignment', before.id, `Unassigned ${before.worker.name} from ${before.shift.name} (${before.shift.localDate})`, before);
    await notifyWorker(org, 'UNASSIGNED', before.worker, before.shift);
    const remaining = await prisma.assignment.count({ where: { shiftId: before.shiftId, status: 'ASSIGNED' } });
    if (!remaining) await notifyOpenShift(org, before.shift, `${before.worker.name} was unassigned`);
    res.status(204).end();
  }),
);

/** Call-out: always allowed (it's a fact, not a choice) — returns ranked replacements. */
scheduleRouter.post(
  '/assignments/:id/callout',
  ah(async (req, res) => {
    const { reason } = z.object({ reason: z.string().max(200).default('') }).parse(req.body ?? {});
    const org = req.user!;
    res.json(await recordCallout(org, await getAssignment(org, req.params.id), reason, 'ADMIN'));
  }),
);

/** Swap the workers on two assignments. Both directions are validated. */
scheduleRouter.post(
  '/assignments/swap',
  ah(async (req, res) => {
    const org = req.user!;
    const { a: aId, b: bId } = z.object({ a: z.string().max(64), b: z.string().max(64) }).parse(req.body);
    const [a, b] = await Promise.all([getAssignment(org, aId), getAssignment(org, bId)]);
    if (a.workerId === b.workerId) throw new HttpError(400, 'Both assignments belong to the same worker');
    const warnings = await validateSwap(org, a, b);
    await applySwap(org, a, b);
    res.json({ ok: true, warnings });
  }),
);
