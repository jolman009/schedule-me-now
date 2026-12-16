import { Router } from 'express';
import { z } from 'zod';
import { effectiveInterval } from '@shift/core';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';
import { APPROVED_TIME_OFF, getWorker, guardGaps, loadWorkers, toTimes, todayIn, wagesByWorker } from '../schedule';
import { notifyOpenShift } from '../notify';
import { AuthAdminError, getAuthAdmin, supabaseConfig } from '../supabase';

export const workersRouter = Router();
workersRouter.use(requireAuth, requireSupervisor);

const hhmm = z.string().regex(/^([01]\d|2[0-4]):[0-5]\d$/, 'Use HH:mm');
const availabilitySchema = z.array(z.object({ dayOfWeek: z.number().int().min(1).max(7), startTime: hhmm, endTime: hhmm }));
const workerSchema = z.object({
  name: z.string().min(1).max(100),
  phone: z.string().max(40).default(''),
  email: z.string().max(254).email().or(z.literal('')).default(''),
  maxWeeklyHours: z.number().int().min(0).max(168).default(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#93c5fd'),
  active: z.boolean().default(true),
  notes: z.string().max(1000).default(''),
  availability: availabilitySchema.optional(),
});

/** Turn Supabase admin failures into clear HTTP errors. */
export function authAdminHttpError(e: unknown): never {
  if (e instanceof AuthAdminError) {
    throw new HttpError(e.code === 'ALREADY_REGISTERED' ? 409 : e.code === 'NOT_CONFIGURED' ? 503 : 502, e.message, {
      code: e.code,
    });
  }
  throw e;
}

workersRouter.get(
  '/',
  ah(async (req, res) => {
    const [workers, wages] = await Promise.all([loadWorkers(req.user!), wagesByWorker(req.user!)]);
    // The browser only needs to know whether a sign-in exists, not the Supabase id.
    // Wages are admin-only (this whole router requires an admin).
    res.json(
      workers.map(({ user, ...w }) => ({
        ...w,
        user: user ? { email: user.email } : null,
        wage: wages.get(w.id)?.current ?? null,
        wageHistory: wages.get(w.id)?.history ?? [],
      })),
    );
  }),
);

// ---------- wages ----------
const wageSchema = z.object({
  /** Dollars per hour, e.g. 18.5. */
  hourlyRate: z.number().min(0).max(10_000),
  /** First day the wage applies (business local date). Defaults to today. */
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
});

/** Set a worker's hourly wage from a date on. Earlier shifts keep the wage they were worked at. */
workersRouter.put(
  '/:id/wage',
  ah(async (req, res) => {
    const org = req.user!;
    const worker = await getWorker(org, req.params.id);
    const body = wageSchema.parse(req.body);
    const effectiveFrom = body.effectiveFrom ?? todayIn(org);
    const cents = Math.round(body.hourlyRate * 100);
    const rate = await prisma.wageRate.upsert({
      where: { workerId_effectiveFrom: { workerId: worker.id, effectiveFrom } },
      create: { organizationId: org.organizationId, workerId: worker.id, cents, effectiveFrom },
      update: { cents },
    });
    await audit(org, 'worker.wage', 'Worker', worker.id, `Set ${worker.name}'s wage to $${(cents / 100).toFixed(2)}/h from ${effectiveFrom}`, undefined, rate);
    res.json(rate);
  }),
);

workersRouter.delete(
  '/:id/wages/:wageId',
  ah(async (req, res) => {
    const org = req.user!;
    const worker = await getWorker(org, req.params.id);
    const rate = await prisma.wageRate.findFirst({ where: { id: req.params.wageId, workerId: worker.id, organizationId: org.organizationId } });
    if (!rate) throw new HttpError(404, 'Wage not found');
    await prisma.wageRate.delete({ where: { id: rate.id } });
    await audit(org, 'worker.wage.remove', 'Worker', worker.id, `Removed ${worker.name}'s wage from ${rate.effectiveFrom}`, rate);
    res.status(204).end();
  }),
);

workersRouter.post(
  '/',
  ah(async (req, res) => {
    const org = req.user!;
    const { availability, ...data } = workerSchema.parse(req.body);
    const worker = await prisma.worker.create({
      data: { ...data, organizationId: org.organizationId, availability: availability ? { create: availability } : undefined },
      include: { availability: true, timeOff: APPROVED_TIME_OFF },
    });
    await audit(org, 'worker.create', 'Worker', worker.id, `Created worker ${worker.name}`, undefined, worker);
    res.status(201).json(worker);
  }),
);

workersRouter.put(
  '/:id',
  ah(async (req, res) => {
    const org = req.user!;
    const before = await getWorker(org, req.params.id);
    const { availability, ...data } = workerSchema.partial().parse(req.body);
    const worker = await prisma.$transaction(async (tx) => {
      if (availability) {
        await tx.availability.deleteMany({ where: { workerId: before.id } });
        await tx.availability.createMany({ data: availability.map((a) => ({ ...a, workerId: before.id })) });
      }
      return tx.worker.update({ where: { id: before.id }, data, include: { availability: true, timeOff: APPROVED_TIME_OFF } });
    });
    const { user: _u, ...beforeLog } = before;
    await audit(org, 'worker.update', 'Worker', worker.id, `Updated worker ${worker.name}`, beforeLog, worker);
    res.json(worker);
  }),
);

workersRouter.delete(
  '/:id',
  ah(async (req, res) => {
    const org = req.user!;
    const before = await getWorker(org, req.params.id);
    // Soft-delete: keep history and assignments for reports.
    await prisma.worker.update({ where: { id: before.id }, data: { active: false } });
    await audit(org, 'worker.deactivate', 'Worker', before.id, `Deactivated worker ${before.name}`);
    res.status(204).end();
  }),
);

workersRouter.post(
  '/:id/timeoff',
  ah(async (req, res) => {
    const org = req.user!;
    const worker = await getWorker(org, req.params.id);
    const body = z
      .object({ startUtc: z.coerce.date(), endUtc: z.coerce.date(), reason: z.string().max(200).default('') })
      .refine((v) => v.endUtc > v.startUtc, 'End must be after start')
      .parse(req.body);
    const t = await prisma.timeOff.create({ data: { ...body, organizationId: org.organizationId, workerId: worker.id } });
    await audit(org, 'timeoff.create', 'TimeOff', t.id, `Added time off for ${worker.name}`, undefined, t);
    res.status(201).json(t);
  }),
);

workersRouter.delete(
  '/:id/timeoff/:timeOffId',
  ah(async (req, res) => {
    const org = req.user!;
    const worker = await getWorker(org, req.params.id);
    const t = await prisma.timeOff.findFirst({ where: { id: req.params.timeOffId, workerId: worker.id } });
    if (!t) throw new HttpError(404, 'Time off not found');
    await prisma.timeOff.delete({ where: { id: t.id } });
    await audit(org, 'timeoff.delete', 'TimeOff', t.id, `Removed time off for ${worker.name}`, t);
    res.status(204).end();
  }),
);

/**
 * Invite a worker to sign in: Supabase creates their account and emails a link
 * where they choose their own password. They then see only their own shifts.
 */
workersRouter.post(
  '/:id/invite',
  ah(async (req, res) => {
    const org = req.user!;
    const worker = await getWorker(org, req.params.id);
    if (worker.user) throw new HttpError(409, `${worker.name} already has a sign-in (${worker.user.email})`);
    const email = worker.email.trim().toLowerCase();
    if (!email) throw new HttpError(400, `Add an email address for ${worker.name} first — it's how they sign in`);
    if (await prisma.user.findUnique({ where: { email } })) {
      throw new HttpError(409, `${email} is already used by another sign-in`);
    }
    const invited = await getAuthAdmin()
      .inviteUser(email, `${supabaseConfig.appUrl}/accept-invite`)
      .catch(authAdminHttpError);
    const user = await prisma.user.create({
      data: {
        organizationId: org.organizationId,
        authUserId: invited.id,
        email,
        name: worker.name,
        role: 'WORKER',
        workerId: worker.id,
      },
    });
    await audit(org, 'user.invite', 'User', user.id, `Invited ${worker.name} (${email}) to sign in`);
    res.status(201).json({ email, invited: true });
  }),
);

/** Email a password-reset link (for a worker who forgot their password). */
workersRouter.post(
  '/:id/send-password-reset',
  ah(async (req, res) => {
    const org = req.user!;
    const worker = await getWorker(org, req.params.id);
    if (!worker.user) throw new HttpError(400, `${worker.name} doesn't have a sign-in yet. Invite them first.`);
    await getAuthAdmin()
      .sendPasswordReset(worker.user.email, `${supabaseConfig.appUrl}/reset-password`)
      .catch(authAdminHttpError);
    await audit(org, 'user.password_reset', 'User', worker.user.id, `Sent a password-reset email to ${worker.user.email}`);
    res.json({ email: worker.user.email, sent: true });
  }),
);

/** Remove a worker's sign-in but keep the worker (they stay on the schedule). */
workersRouter.delete(
  '/:id/sign-in',
  ah(async (req, res) => {
    const org = req.user!;
    const worker = await getWorker(org, req.params.id);
    if (!worker.user) throw new HttpError(404, `${worker.name} has no sign-in`);
    if (worker.user.authUserId) await getAuthAdmin().deleteUser(worker.user.authUserId).catch(authAdminHttpError);
    await prisma.user.delete({ where: { id: worker.user.id } });
    await audit(org, 'user.delete', 'User', worker.user.id, `Removed the sign-in for ${worker.name} (${worker.user.email})`);
    res.status(204).end();
  }),
);

/**
 * Permanently delete a worker: their sign-in, availability, time off and every
 * shift assignment (past and future). Use "Inactive" instead to keep history.
 * Upcoming shifts they were on become OPEN, so this goes through the gap check:
 * 409 with the exact gaps unless re-sent with ?force=true (or blocked by policy).
 */
workersRouter.delete(
  '/:id/permanent',
  ah(async (req, res) => {
    const org = req.user!;
    const worker = await getWorker(org, req.params.id);
    const now = Date.now();
    const upcoming = await prisma.assignment.findMany({
      where: { organizationId: org.organizationId, workerId: worker.id, status: 'ASSIGNED', shift: { endUtc: { gt: new Date(now) } } },
      include: { shift: true, worker: true },
    });
    if (upcoming.length) {
      const ivs = upcoming.map((a) => effectiveInterval(toTimes(a)));
      await guardGaps(org, {
        windowStart: Math.max(now, Math.min(...ivs.map((i) => i.start))),
        windowEnd: Math.max(...ivs.map((i) => i.end)),
        force: req.query.force === 'true',
        apply: (list) => list.filter((a) => a.workerId !== worker.id),
      });
    }
    // Their Supabase sign-in goes first, so a failure there leaves everything intact.
    if (worker.user?.authUserId) await getAuthAdmin().deleteUser(worker.user.authUserId).catch(authAdminHttpError);
    // The app sign-in has to go before the worker: it points at the worker. Everything else cascades.
    await prisma.$transaction([
      prisma.user.deleteMany({ where: { workerId: worker.id, organizationId: org.organizationId } }),
      prisma.worker.delete({ where: { id: worker.id } }),
    ]);
    await audit(
      org,
      'worker.delete',
      'Worker',
      worker.id,
      `Permanently deleted worker ${worker.name}${upcoming.length ? ` (${upcoming.length} upcoming shift(s) now open)` : ''}`,
      { name: worker.name, email: worker.email, phone: worker.phone },
    );
    for (const a of upcoming) {
      const left = await prisma.assignment.count({ where: { shiftId: a.shiftId, status: 'ASSIGNED' } });
      if (!left) await notifyOpenShift(org, a.shift, `${worker.name} was removed from the roster`);
    }
    res.json({ deleted: true, openedShifts: upcoming.length });
  }),
);
