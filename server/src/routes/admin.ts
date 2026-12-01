import { Router } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';
import { temporaryPassword } from '../passwords';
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

// ---------- admin (supervisor) accounts ----------
const adminView = (u: { id: string; name: string; email: string; mustChangePassword: boolean; createdAt: Date; passwordChangedAt: Date | null }, meId: string) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  mustChangePassword: u.mustChangePassword,
  createdAt: u.createdAt,
  passwordChangedAt: u.passwordChangedAt,
  isYou: u.id === meId,
});

async function getAdmin(id: string) {
  const u = await prisma.user.findUnique({ where: { id } });
  if (!u || u.role !== 'SUPERVISOR') throw new HttpError(404, 'Admin account not found');
  return u;
}

adminRouter.get(
  '/users',
  ah(async (req, res) => {
    const admins = await prisma.user.findMany({ where: { role: 'SUPERVISOR' }, orderBy: { createdAt: 'asc' } });
    res.json(admins.map((u) => adminView(u, req.user!.id)));
  }),
);

/** Create a new admin. Returns a one-time temporary password; they must change it at first sign-in. */
adminRouter.post(
  '/users',
  ah(async (req, res) => {
    const body = z.object({ name: z.string().trim().min(1).max(100), email: z.string().trim().toLowerCase().email() }).parse(req.body);
    if (await prisma.user.findUnique({ where: { email: body.email } })) {
      throw new HttpError(409, `${body.email} already has a login`);
    }
    const password = temporaryPassword();
    const u = await prisma.user.create({
      data: {
        name: body.name,
        email: body.email,
        role: 'SUPERVISOR',
        passwordHash: await bcrypt.hash(password, 10),
        mustChangePassword: true,
      },
    });
    await audit(req.user, 'admin.create', 'User', u.id, `Created admin account ${u.email}`);
    res.status(201).json({ admin: adminView(u, req.user!.id), email: u.email, temporaryPassword: password });
  }),
);

/** Reset ANOTHER admin's password (use "Change password" for your own). */
adminRouter.post(
  '/users/:id/temporary-password',
  ah(async (req, res) => {
    const target = await getAdmin(req.params.id);
    if (target.id === req.user!.id) throw new HttpError(400, 'Use "Change password" to change your own password');
    const password = temporaryPassword();
    await prisma.user.update({
      where: { id: target.id },
      // passwordChangedAt also signs them out everywhere.
      data: { passwordHash: await bcrypt.hash(password, 10), mustChangePassword: true, passwordChangedAt: new Date() },
    });
    await audit(req.user, 'admin.password_reset', 'User', target.id, `Reset password for admin ${target.email}`);
    res.json({ email: target.email, temporaryPassword: password });
  }),
);

/** Remove another admin account (e.g. the demo supervisor). Signs them out immediately. */
adminRouter.delete(
  '/users/:id',
  ah(async (req, res) => {
    const target = await getAdmin(req.params.id);
    if (target.id === req.user!.id) throw new HttpError(400, "You can't remove your own account while signed in to it");
    const count = await prisma.user.count({ where: { role: 'SUPERVISOR' } });
    if (count <= 1) throw new HttpError(400, 'There must always be at least one admin');
    await prisma.user.delete({ where: { id: target.id } });
    await audit(req.user, 'admin.delete', 'User', target.id, `Removed admin account ${target.email}`, { email: target.email, name: target.name });
    res.status(204).end();
  }),
);

// ---------- start fresh (remove demo / all roster data) ----------
const DEMO_ADMIN_EMAIL = 'supervisor@example.com';
export const RESET_CONFIRMATION = 'DELETE ALL DATA';

/** What "Start fresh" would remove, so the page can show it before anyone confirms. */
adminRouter.get(
  '/data-summary',
  ah(async (req, res) => {
    const [workers, workerLogins, shifts, assignments, timeOff, notifications, demoAdmin] = await Promise.all([
      prisma.worker.count(),
      prisma.user.count({ where: { role: 'WORKER' } }),
      prisma.shift.count(),
      prisma.assignment.count(),
      prisma.timeOff.count(),
      prisma.notification.count(),
      prisma.user.findUnique({ where: { email: DEMO_ADMIN_EMAIL } }),
    ]);
    res.json({
      workers,
      workerLogins,
      shifts,
      assignments,
      timeOff,
      notifications,
      demoAdminWillBeRemoved: !!demoAdmin && demoAdmin.id !== req.user!.id,
      demoDataPresent: !!demoAdmin || (await prisma.worker.count({ where: { email: { endsWith: '@example.com' } } })) > 0,
    });
  }),
);

/**
 * Start fresh: permanently remove every worker (and their logins), shift,
 * assignment, time-off entry and notification, plus the demo admin account.
 * Keeps admin accounts, shift templates, rules and the audit log.
 */
adminRouter.post(
  '/reset-data',
  ah(async (req, res) => {
    const { confirm } = z.object({ confirm: z.string() }).parse(req.body ?? {});
    if (confirm.trim() !== RESET_CONFIRMATION) {
      throw new HttpError(400, `Type ${RESET_CONFIRMATION} to confirm`);
    }
    const meId = req.user!.id;
    const [notifications, assignments, shifts, timeOff, availability, workerLogins, workers, demoAdmin] =
      await prisma.$transaction([
        prisma.notification.deleteMany(),
        prisma.assignment.deleteMany(),
        prisma.shift.deleteMany(),
        prisma.timeOff.deleteMany(),
        prisma.availability.deleteMany(),
        prisma.user.deleteMany({ where: { role: 'WORKER' } }),
        prisma.worker.deleteMany(),
        prisma.user.deleteMany({ where: { email: DEMO_ADMIN_EMAIL, id: { not: meId } } }),
      ]);
    const removed = {
      workers: workers.count,
      workerLogins: workerLogins.count,
      shifts: shifts.count,
      assignments: assignments.count,
      timeOff: timeOff.count,
      availability: availability.count,
      notifications: notifications.count,
      demoAdmin: demoAdmin.count,
    };
    await audit(
      req.user,
      'data.reset',
      'Database',
      '-',
      `Started fresh: removed ${removed.workers} workers, ${removed.shifts} shifts, ${removed.assignments} assignments` +
        (removed.demoAdmin ? ' and the demo admin account' : ''),
      removed,
    );
    res.json({ removed });
  }),
);
