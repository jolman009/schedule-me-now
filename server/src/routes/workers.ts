import { Router } from 'express';
import { z } from 'zod';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';
import { loadWorkers } from '../schedule';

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
