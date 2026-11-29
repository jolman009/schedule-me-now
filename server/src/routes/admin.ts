import { Router } from 'express';
import { z } from 'zod';
import { ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';
import { getRules, saveRules } from '../schedule';

export const adminRouter = Router();
adminRouter.use(requireAuth, requireSupervisor);

adminRouter.get(
  '/audit',
  ah(async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 200), 1000);
    res.json(await prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: limit }));
  }),
);

adminRouter.get(
  '/notifications',
  ah(async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 200), 1000);
    res.json(await prisma.notification.findMany({ orderBy: { createdAt: 'desc' }, take: limit }));
  }),
);

const rulesSchema = z.object({
  noDoubleBooking: z.boolean(),
  minRestHours: z.number().min(0).max(48),
  minRestSeverity: z.enum(['error', 'warning']),
  overtimeWeeklyHours: z.number().min(1).max(168),
  maxConsecutiveNights: z.number().int().min(1).max(14),
  consecutiveNightsSeverity: z.enum(['error', 'warning']),
  enforceAvailability: z.boolean(),
  gapPolicy: z.enum(['warn', 'block']),
});

adminRouter.get(
  '/settings',
  ah(async (_req, res) => {
    res.json(await getRules());
  }),
);

adminRouter.put(
  '/settings',
  ah(async (req, res) => {
    const before = await getRules();
    const rules = rulesSchema.parse({ ...before, ...req.body });
    await saveRules(rules);
    await audit(req.user, 'settings.update', 'Setting', 'rules', 'Updated validation rules', before, rules);
    res.json(rules);
  }),
);
