import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Alert } from '@prisma/client';
import { HttpError, ah, audit, prisma, requireAuth } from '../infra';

/**
 * The worker app's (Stratos Workforce) inbox and profile. Workers only ever see and change
 * their own rows; everything is scoped to the signed-in worker and their business.
 */

function workerOf(req: Request) {
  const workerId = req.user!.workerId;
  if (!workerId) throw new HttpError(403, 'Your account isn’t linked to a worker profile. Ask your admin.', { code: 'NO_WORKER' });
  return workerId;
}

const alertView = (a: Alert) => ({
  id: a.id,
  kind: a.kind,
  title: a.title,
  body: a.body,
  shiftId: a.shiftId,
  timeOffId: a.timeOffId,
  punchId: a.punchId,
  read: !!a.readAt,
  createdAt: a.createdAt,
});

// ---------- /api/me/alerts ----------

export const myAlertsRouter = Router();
myAlertsRouter.use(requireAuth);

/** My latest alerts (newest first) and how many are unread. */
myAlertsRouter.get(
  '/',
  ah(async (req, res) => {
    const workerId = workerOf(req);
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    const where = { workerId, organizationId: req.user!.organizationId };
    const [alerts, unread] = await Promise.all([
      prisma.alert.findMany({ where, orderBy: { createdAt: 'desc' }, take: limit }),
      prisma.alert.count({ where: { ...where, readAt: null } }),
    ]);
    res.json({ alerts: alerts.map(alertView), unread });
  }),
);

myAlertsRouter.post(
  '/read-all',
  ah(async (req, res) => {
    const workerId = workerOf(req);
    const { count } = await prisma.alert.updateMany({
      where: { workerId, organizationId: req.user!.organizationId, readAt: null },
      data: { readAt: new Date() },
    });
    res.json({ marked: count, unread: 0 });
  }),
);

/** Mark one alert read (or unread again with { read: false }). */
myAlertsRouter.post(
  '/:id/read',
  ah(async (req, res) => {
    const workerId = workerOf(req);
    const { read } = z.object({ read: z.boolean().default(true) }).parse(req.body ?? {});
    const a = await prisma.alert.findFirst({ where: { id: req.params.id, workerId, organizationId: req.user!.organizationId } });
    if (!a) throw new HttpError(404, 'Alert not found');
    const updated = await prisma.alert.update({ where: { id: a.id }, data: { readAt: read ? a.readAt ?? new Date() : null } });
    res.json(alertView(updated));
  }),
);

// ---------- /api/me/profile ----------

export const myProfileRouter = Router();
myProfileRouter.use(requireAuth);

async function profileOf(req: Request) {
  const me = req.user!;
  const w = await prisma.worker.findFirst({ where: { id: workerOf(req), organizationId: me.organizationId } });
  if (!w) throw new HttpError(404, 'Worker not found');
  return {
    workerId: w.id,
    name: w.name,
    // The sign-in email; changing it goes through the admin (it's the Supabase login).
    email: me.email,
    phone: w.phone,
    color: w.color,
    organizationName: me.organizationName,
    alertsEnabled: w.appAlertsEnabled,
  };
}

myProfileRouter.get('/', ah(async (req, res) => res.json(await profileOf(req))));

const profilePatch = z
  .object({
    // Digits, spaces and the usual phone punctuation, or empty to clear it.
    phone: z
      .string()
      .trim()
      .max(30)
      .regex(/^[0-9+()\-.\s]*$/, 'Use digits and + ( ) - . only')
      .optional(),
    alertsEnabled: z.boolean().optional(),
  })
  .strict();

/**
 * Change my phone number or the app's Notifications switch. Name and email are managed by
 * the admin (name shows on the schedule; email is the sign-in), so they're not editable here.
 */
myProfileRouter.patch(
  '/',
  ah(async (req, res) => {
    const me = req.user!;
    const workerId = workerOf(req);
    const body = profilePatch.parse(req.body ?? {});
    const before = await prisma.worker.findFirst({ where: { id: workerId, organizationId: me.organizationId } });
    if (!before) throw new HttpError(404, 'Worker not found');
    const data = {
      ...(body.phone !== undefined ? { phone: body.phone } : {}),
      ...(body.alertsEnabled !== undefined ? { appAlertsEnabled: body.alertsEnabled } : {}),
    };
    if (Object.keys(data).length) {
      await prisma.worker.update({ where: { id: workerId }, data });
      if (body.phone !== undefined && body.phone !== before.phone) {
        await audit(me, 'worker.self_update', 'Worker', workerId, `${before.name} updated their phone number`, { phone: before.phone }, { phone: body.phone });
      }
    }
    res.json(await profileOf(req));
  }),
);
