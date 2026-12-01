import { Router } from 'express';
import { z } from 'zod';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';
import bcrypt from 'bcryptjs';
import { effectiveInterval } from '@shift/core';
import { guardGaps, loadWorkers, toTimes } from '../schedule';
import { notifyOpenShift } from '../notify';
import { temporaryPassword } from '../passwords';

export const workersRouter = Router();
workersRouter.use(requireAuth, requireSupervisor);

const hhmm = z.string().regex(/^([01]\d|2[0-4]):[0-5]\d$/, 'Use HH:mm');
const availabilitySchema = z.array(z.object({ dayOfWeek: z.number().int().min(1).max(7), startTime: hhmm, endTime: hhmm }));
const workerSchema = z.object({
  name: z.string().min(1).max(100),
  phone: z.string().max(40).default(''),
  email: z.string().email().or(z.literal('')).default(''),
  maxWeeklyHours: z.number().int().min(0).max(168).default(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#93c5fd'),
  active: z.boolean().default(true),
  notes: z.string().max(1000).default(''),
  availability: availabilitySchema.optional(),
});

workersRouter.get(
  '/',
  ah(async (_req, res) => {
    res.json(await loadWorkers());
  }),
);

workersRouter.post(
  '/',
  ah(async (req, res) => {
    const { availability, ...data } = workerSchema.parse(req.body);
    const worker = await prisma.worker.create({
      data: { ...data, availability: availability ? { create: availability } : undefined },
      include: { availability: true, timeOff: true },
    });
    await audit(req.user, 'worker.create', 'Worker', worker.id, `Created worker ${worker.name}`, undefined, worker);
    res.status(201).json(worker);
  }),
);

workersRouter.put(
  '/:id',
  ah(async (req, res) => {
    const before = await prisma.worker.findUnique({ where: { id: req.params.id }, include: { availability: true } });
    if (!before) throw new HttpError(404, 'Worker not found');
    const { availability, ...data } = workerSchema.partial().parse(req.body);
    const worker = await prisma.$transaction(async (tx) => {
      if (availability) {
        await tx.availability.deleteMany({ where: { workerId: before.id } });
        await tx.availability.createMany({ data: availability.map((a) => ({ ...a, workerId: before.id })) });
      }
      return tx.worker.update({ where: { id: before.id }, data, include: { availability: true, timeOff: true } });
    });
    await audit(req.user, 'worker.update', 'Worker', worker.id, `Updated worker ${worker.name}`, before, worker);
    res.json(worker);
  }),
);

workersRouter.delete(
  '/:id',
  ah(async (req, res) => {
    const before = await prisma.worker.findUnique({ where: { id: req.params.id } });
    if (!before) throw new HttpError(404, 'Worker not found');
    // Soft-delete: keep history and assignments for reports.
    await prisma.worker.update({ where: { id: before.id }, data: { active: false } });
    await audit(req.user, 'worker.deactivate', 'Worker', before.id, `Deactivated worker ${before.name}`, before);
    res.status(204).end();
  }),
);

workersRouter.post(
  '/:id/timeoff',
  ah(async (req, res) => {
    const body = z
      .object({ startUtc: z.coerce.date(), endUtc: z.coerce.date(), reason: z.string().max(200).default('') })
      .refine((v) => v.endUtc > v.startUtc, 'End must be after start')
      .parse(req.body);
    const t = await prisma.timeOff.create({ data: { ...body, workerId: req.params.id } });
    await audit(req.user, 'timeoff.create', 'TimeOff', t.id, `Added time off for worker ${req.params.id}`, undefined, t);
    res.status(201).json(t);
  }),
);

workersRouter.delete(
  '/:id/timeoff/:timeOffId',
  ah(async (req, res) => {
    const t = await prisma.timeOff.delete({ where: { id: req.params.timeOffId } });
    await audit(req.user, 'timeoff.delete', 'TimeOff', t.id, `Removed time off`, t);
    res.status(204).end();
  }),
);

/**
 * Give a worker a login, or reset a forgotten password. Returns a temporary
 * password ONCE (it's stored only as a hash). The worker must change it at sign-in.
 */
workersRouter.post(
  '/:id/temporary-password',
  ah(async (req, res) => {
    const worker = await prisma.worker.findUnique({ where: { id: req.params.id }, include: { user: true } });
    if (!worker) throw new HttpError(404, 'Worker not found');
    const email = (worker.user?.email ?? worker.email).trim().toLowerCase();
    if (!email) throw new HttpError(400, `Add an email address for ${worker.name} first — it's their sign-in name`);
    if (!worker.user) {
      const taken = await prisma.user.findUnique({ where: { email } });
      if (taken) throw new HttpError(409, `${email} is already used by another login`);
    }
    const password = temporaryPassword();
    const passwordHash = await bcrypt.hash(password, 10);
    const user = worker.user
      ? await prisma.user.update({ where: { id: worker.user.id }, data: { passwordHash, mustChangePassword: true, passwordChangedAt: new Date() } })
      : await prisma.user.create({
          data: { email, name: worker.name, role: 'WORKER', workerId: worker.id, passwordHash, mustChangePassword: true },
        });
    await audit(
      req.user,
      worker.user ? 'user.password_reset' : 'user.create',
      'User',
      user.id,
      worker.user ? `Reset password for ${email}` : `Created login ${email} for ${worker.name}`,
    );
    res.json({ email, temporaryPassword: password, created: !worker.user });
  }),
);

/**
 * Permanently delete a worker: their login, availability, time off and every
 * shift assignment (past and future). Use "Inactive" instead to keep history.
 * Upcoming shifts they were on become OPEN, so this goes through the gap check:
 * 409 with the exact gaps unless re-sent with ?force=true (or blocked by policy).
 */
workersRouter.delete(
  '/:id/permanent',
  ah(async (req, res) => {
    const worker = await prisma.worker.findUnique({ where: { id: req.params.id } });
    if (!worker) throw new HttpError(404, 'Worker not found');
    const now = Date.now();
    const upcoming = await prisma.assignment.findMany({
      where: { workerId: worker.id, status: 'ASSIGNED', shift: { endUtc: { gt: new Date(now) } } },
      include: { shift: true, worker: true },
    });
    if (upcoming.length) {
      const ivs = upcoming.map((a) => effectiveInterval(toTimes(a)));
      await guardGaps({
        windowStart: Math.max(now, Math.min(...ivs.map((i) => i.start))),
        windowEnd: Math.max(...ivs.map((i) => i.end)),
        force: req.query.force === 'true',
        apply: (list) => list.filter((a) => a.workerId !== worker.id),
      });
    }
    // The login has to go first: it points at the worker. Everything else cascades.
    await prisma.$transaction([
      prisma.user.deleteMany({ where: { workerId: worker.id } }),
      prisma.worker.delete({ where: { id: worker.id } }),
    ]);
    await audit(
      req.user,
      'worker.delete',
      'Worker',
      worker.id,
      `Permanently deleted worker ${worker.name}${upcoming.length ? ` (${upcoming.length} upcoming shift(s) now open)` : ''}`,
      { name: worker.name, email: worker.email, phone: worker.phone },
    );
    for (const a of upcoming) {
      const left = await prisma.assignment.count({ where: { shiftId: a.shiftId, status: 'ASSIGNED' } });
      if (!left) await notifyOpenShift(a.shift, `${worker.name} was removed from the roster`);
    }
    res.json({ deleted: true, openedShifts: upcoming.length });
  }),
);
