import { Router } from 'express';
import { z } from 'zod';
import { IANAZone } from 'luxon';
import { usFederalHolidays } from '@shift/core';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';
import { getRules, saveRules } from '../schedule';
import { getTimeOffRules, saveTimeOffRules } from '../timeOffRules';
import { getAuthAdmin, supabaseConfig } from '../supabase';
import { authAdminHttpError } from './workers';
import { log } from '../logging';

export const adminRouter = Router();
adminRouter.use(requireAuth, requireSupervisor);

adminRouter.get(
  '/audit',
  ah(async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 200), 1000);
    res.json(
      await prisma.auditLog.findMany({
        where: { organizationId: req.user!.organizationId },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    );
  }),
);

adminRouter.get(
  '/notifications',
  ah(async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 200), 1000);
    res.json(
      await prisma.notification.findMany({
        where: { organizationId: req.user!.organizationId },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    );
  }),
);

// ---------- validation rules ----------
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
  ah(async (req, res) => {
    res.json(await getRules(req.user!));
  }),
);

adminRouter.put(
  '/settings',
  ah(async (req, res) => {
    const org = req.user!;
    const before = await getRules(org);
    const rules = rulesSchema.parse({ ...before, ...req.body });
    await saveRules(org, rules);
    await audit(org, 'settings.update', 'Setting', 'rules', 'Updated validation rules', before, rules);
    res.json(rules);
  }),
);

// ---------- time-off rules (allowances, notice, no-time-off dates) ----------
const leaveNumbers = (inner: z.ZodTypeAny) =>
  z.object({ VACATION: inner, SICK: inner, PERSONAL: inner, BEREAVEMENT: inner, OTHER: inner });
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const timeOffRulesSchema = z.object({
  allowances: leaveNumbers(z.number().int().min(0).max(366).nullable()),
  noticeDays: leaveNumbers(z.number().int().min(0).max(365)),
  countDays: z.enum(['all', 'weekdays']),
  blackouts: z
    .array(
      z
        .object({ start: isoDay, end: isoDay, label: z.string().trim().max(60).default('') })
        .refine((b) => b.end >= b.start, { message: 'A no-time-off period must end on or after it starts', path: ['end'] }),
    )
    .max(50),
});

adminRouter.get(
  '/time-off-rules',
  ah(async (req, res) => {
    res.json(await getTimeOffRules(req.user!));
  }),
);

adminRouter.put(
  '/time-off-rules',
  ah(async (req, res) => {
    const org = req.user!;
    const before = await getTimeOffRules(org);
    const rules = timeOffRulesSchema.parse({ ...before, ...req.body }) as Awaited<ReturnType<typeof getTimeOffRules>>;
    rules.blackouts.sort((a, b) => a.start.localeCompare(b.start));
    await saveTimeOffRules(org, rules);
    await audit(org, 'settings.update', 'Setting', 'timeOffRules', 'Updated time-off rules', before, rules);
    res.json(rules);
  }),
);

// ---------- paid holidays (time and a half) ----------
const holidayDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const listHolidays = (organizationId: string) => prisma.holiday.findMany({ where: { organizationId }, orderBy: { date: 'asc' } });

adminRouter.get(
  '/holidays',
  ah(async (req, res) => {
    res.json(await listHolidays(req.user!.organizationId));
  }),
);

/** Add a holiday, or rename the one already on that date. */
adminRouter.post(
  '/holidays',
  ah(async (req, res) => {
    const org = req.user!;
    const { date, name } = z.object({ date: holidayDate, name: z.string().trim().min(1).max(60) }).parse(req.body);
    const h = await prisma.holiday.upsert({
      where: { organizationId_date: { organizationId: org.organizationId, date } },
      create: { organizationId: org.organizationId, date, name },
      update: { name },
    });
    await audit(org, 'holiday.save', 'Holiday', h.id, `Holiday ${date}: ${name}`, undefined, h);
    res.status(201).json(await listHolidays(org.organizationId));
  }),
);

/** Add the US federal holidays for a year (skips dates already on the list). */
adminRouter.post(
  '/holidays/us',
  ah(async (req, res) => {
    const org = req.user!;
    const { year } = z.object({ year: z.number().int().min(2000).max(2100) }).parse(req.body);
    const r = await prisma.holiday.createMany({
      data: usFederalHolidays(year).map((h) => ({ ...h, organizationId: org.organizationId })),
      skipDuplicates: true,
    });
    await audit(org, 'holiday.us', 'Holiday', String(year), `Added ${r.count} US holidays for ${year}`);
    res.status(201).json(await listHolidays(org.organizationId));
  }),
);

adminRouter.delete(
  '/holidays/:id',
  ah(async (req, res) => {
    const org = req.user!;
    const h = await prisma.holiday.findFirst({ where: { id: req.params.id, organizationId: org.organizationId } });
    if (!h) throw new HttpError(404, 'Holiday not found');
    await prisma.holiday.delete({ where: { id: h.id } });
    await audit(org, 'holiday.remove', 'Holiday', h.id, `Removed holiday ${h.date} (${h.name})`, h);
    res.json(await listHolidays(org.organizationId));
  }),
);

// ---------- business (name, time zone) ----------
export const timezoneSchema = z
  .string()
  .refine((tz) => IANAZone.isValidZone(tz), 'Unknown time zone');
/** ISO weekday: 1 = Monday … 7 = Sunday. */
export const weekStartsOnSchema = z.number().int().min(1, 'Choose a day').max(7, 'Choose a day');

adminRouter.get(
  '/business',
  ah(async (req, res) => {
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: req.user!.organizationId } });
    res.json({ id: org.id, name: org.name, timezone: org.timezone, weekStartsOn: org.weekStartsOn });
  }),
);

adminRouter.put(
  '/business',
  ah(async (req, res) => {
    const user = req.user!;
    const body = z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        timezone: timezoneSchema.optional(),
        weekStartsOn: weekStartsOnSchema.optional(),
      })
      .parse(req.body);
    const before = await prisma.organization.findUniqueOrThrow({ where: { id: user.organizationId } });
    const org = await prisma.organization.update({ where: { id: user.organizationId }, data: body });
    await audit(user, 'business.update', 'Organization', org.id, 'Updated business settings', { name: before.name, timezone: before.timezone, weekStartsOn: before.weekStartsOn }, body);
    res.json({ id: org.id, name: org.name, timezone: org.timezone, weekStartsOn: org.weekStartsOn });
  }),
);

// ---------- admin accounts ----------
type AdminRow = { id: string; name: string; email: string; isOwner: boolean; authUserId: string | null; createdAt: Date };
const adminView = (u: AdminRow, meId: string) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  isOwner: u.isOwner,
  /** false = an account from before the switch to email sign-in that hasn't been claimed yet */
  hasSignIn: !!u.authUserId,
  createdAt: u.createdAt,
  isYou: u.id === meId,
});

async function getAdmin(organizationId: string, id: string) {
  const u = await prisma.user.findFirst({ where: { id, organizationId, role: 'SUPERVISOR' } });
  if (!u) throw new HttpError(404, 'Admin account not found');
  return u;
}

adminRouter.get(
  '/users',
  ah(async (req, res) => {
    const admins = await prisma.user.findMany({
      where: { organizationId: req.user!.organizationId, role: 'SUPERVISOR' },
      orderBy: { createdAt: 'asc' },
    });
    res.json(admins.map((u) => adminView(u, req.user!.id)));
  }),
);

/** Invite a new admin by email. Supabase sends the link; they choose their own password. */
adminRouter.post(
  '/users',
  ah(async (req, res) => {
    const org = req.user!;
    const body = z.object({ name: z.string().trim().min(1).max(100), email: z.string().trim().toLowerCase().email() }).parse(req.body);
    if (await prisma.user.findUnique({ where: { email: body.email } })) {
      throw new HttpError(409, `${body.email} already has a sign-in`);
    }
    const invited = await getAuthAdmin()
      .inviteUser(body.email, `${supabaseConfig.appUrl}/accept-invite`)
      .catch(authAdminHttpError);
    const u = await prisma.user.create({
      data: { organizationId: org.organizationId, authUserId: invited.id, name: body.name, email: body.email, role: 'SUPERVISOR' },
    });
    await audit(org, 'admin.invite', 'User', u.id, `Invited ${u.email} as an admin`);
    res.status(201).json({ admin: adminView(u, org.id), email: u.email, invited: true });
  }),
);

/** Email a password-reset link to ANOTHER admin (use "Forgot password" for your own). */
adminRouter.post(
  '/users/:id/send-password-reset',
  ah(async (req, res) => {
    const org = req.user!;
    const target = await getAdmin(org.organizationId, req.params.id);
    if (target.id === org.id) throw new HttpError(400, 'Use "Change password" to change your own password');
    await getAuthAdmin()
      .sendPasswordReset(target.email, `${supabaseConfig.appUrl}/reset-password`)
      .catch(authAdminHttpError);
    await audit(org, 'admin.password_reset', 'User', target.id, `Sent a password-reset email to admin ${target.email}`);
    res.json({ email: target.email, sent: true });
  }),
);

/** Remove another admin (e.g. the demo supervisor). Their sign-in stops working immediately. */
adminRouter.delete(
  '/users/:id',
  ah(async (req, res) => {
    const org = req.user!;
    const target = await getAdmin(org.organizationId, req.params.id);
    if (target.id === org.id) throw new HttpError(400, "You can't remove your own account while signed in to it");
    if (target.isOwner) throw new HttpError(400, "The business owner's account can't be removed");
    const count = await prisma.user.count({ where: { organizationId: org.organizationId, role: 'SUPERVISOR' } });
    if (count <= 1) throw new HttpError(400, 'There must always be at least one admin');
    if (target.authUserId) await getAuthAdmin().deleteUser(target.authUserId).catch(authAdminHttpError);
    await prisma.user.delete({ where: { id: target.id } });
    await audit(org, 'admin.delete', 'User', target.id, `Removed admin account ${target.email}`, { email: target.email, name: target.name });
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
    const organizationId = req.user!.organizationId;
    const [workers, workerLogins, shifts, assignments, timeOff, notifications, demoAdmin, exampleWorkers] = await Promise.all([
      prisma.worker.count({ where: { organizationId } }),
      prisma.user.count({ where: { organizationId, role: 'WORKER' } }),
      prisma.shift.count({ where: { organizationId } }),
      prisma.assignment.count({ where: { organizationId } }),
      prisma.timeOff.count({ where: { worker: { organizationId } } }),
      prisma.notification.count({ where: { organizationId } }),
      prisma.user.findFirst({ where: { organizationId, email: DEMO_ADMIN_EMAIL } }),
      prisma.worker.count({ where: { organizationId, email: { endsWith: '@example.com' } } }),
    ]);
    res.json({
      workers,
      workerLogins,
      shifts,
      assignments,
      timeOff,
      notifications,
      demoAdminWillBeRemoved: !!demoAdmin && demoAdmin.id !== req.user!.id,
      demoDataPresent: !!demoAdmin || exampleWorkers > 0,
    });
  }),
);

/**
 * Start fresh: permanently remove this business's workers (and their sign-ins),
 * shifts, assignments, time off and notifications, plus the demo admin account.
 * Keeps admin accounts, shift templates, rules and the audit log.
 */
adminRouter.post(
  '/reset-data',
  ah(async (req, res) => {
    const org = req.user!;
    const organizationId = org.organizationId;
    const { confirm } = z.object({ confirm: z.string().max(200) }).parse(req.body ?? {});
    if (confirm.trim() !== RESET_CONFIRMATION) throw new HttpError(400, `Type ${RESET_CONFIRMATION} to confirm`);

    // Supabase sign-ins of everyone being removed go first.
    const leaving = await prisma.user.findMany({
      where: {
        organizationId,
        OR: [{ role: 'WORKER' }, { email: DEMO_ADMIN_EMAIL, id: { not: org.id } }],
        authUserId: { not: null },
      },
      select: { authUserId: true },
    });
    for (const u of leaving) await getAuthAdmin().deleteUser(u.authUserId!).catch(authAdminHttpError);

    // If the demo admin owned the business, the admin starting fresh becomes the owner.
    const demoOwner = await prisma.user.findFirst({
      where: { organizationId, email: DEMO_ADMIN_EMAIL, id: { not: org.id }, isOwner: true },
    });
    const [notifications, , assignments, shifts, timeOff, availability, workerLogins, workers, demoAdmin] = await prisma.$transaction([
      prisma.notification.deleteMany({ where: { organizationId } }),
      // AI call records hold worker names in their prompts.
      prisma.aiCall.deleteMany({ where: { organizationId } }),
      prisma.assignment.deleteMany({ where: { organizationId } }),
      prisma.shift.deleteMany({ where: { organizationId } }),
      prisma.timeOff.deleteMany({ where: { worker: { organizationId } } }),
      prisma.availability.deleteMany({ where: { worker: { organizationId } } }),
      prisma.user.deleteMany({ where: { organizationId, role: 'WORKER' } }),
      prisma.worker.deleteMany({ where: { organizationId } }),
      prisma.user.deleteMany({ where: { organizationId, email: DEMO_ADMIN_EMAIL, id: { not: org.id } } }),
    ]);
    if (demoOwner) await prisma.user.update({ where: { id: org.id }, data: { isOwner: true } });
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
      org,
      'data.reset',
      'Organization',
      organizationId,
      `Started fresh: removed ${removed.workers} workers, ${removed.shifts} shifts, ${removed.assignments} assignments` +
        (removed.demoAdmin ? ' and the demo admin account' : ''),
      removed,
    );
    res.json({ removed });
  }),
);

/** How much "Delete this business" would remove, for the confirmation dialog. Owner only. */
adminRouter.get(
  '/business-deletion',
  ah(async (req, res) => {
    const org = req.user!;
    if (!org.isOwner) throw new HttpError(403, 'Only the business owner can delete the business');
    const organizationId = org.organizationId;
    const [business, admins, workers, shifts, timePunches, timeOff] = await Promise.all([
      prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } }),
      prisma.user.count({ where: { organizationId, role: 'SUPERVISOR' } }),
      prisma.worker.count({ where: { organizationId } }),
      prisma.shift.count({ where: { organizationId } }),
      prisma.timePunch.count({ where: { organizationId } }),
      prisma.timeOff.count({ where: { organizationId } }),
    ]);
    res.json({ businessName: business.name, admins, workers, shifts, timePunches, timeOff });
  }),
);

/**
 * Delete this business: every sign-in (admins and workers, the owner included) and every
 * record the business has, including the activity log. Owner only, and only after typing the
 * business name. Cannot be undone; the dialog offers "Download all data" first.
 */
adminRouter.post(
  '/delete-business',
  ah(async (req, res) => {
    const org = req.user!;
    if (!org.isOwner) throw new HttpError(403, 'Only the business owner can delete the business');
    const organizationId = org.organizationId;
    const { confirm } = z.object({ confirm: z.string().max(300) }).parse(req.body ?? {});
    const business = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } });
    const norm = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase();
    if (norm(confirm) !== norm(business.name)) throw new HttpError(400, `Type the business name, ${business.name}, to confirm`);

    // Sign-ins go first: if Supabase fails part-way, the business is still whole and the owner
    // can try again (sign-ins already removed count as done).
    const people = await prisma.user.findMany({ where: { organizationId, authUserId: { not: null } }, select: { authUserId: true } });
    for (const u of people) await getAuthAdmin().deleteUser(u.authUserId!).catch(authAdminHttpError);

    // Every table points at the business with ON DELETE CASCADE, so this removes everything.
    await prisma.organization.delete({ where: { id: organizationId } });
    // No names here: only ids and counts, so the log doesn't keep what was just deleted.
    log.info('business.deleted', { orgId: organizationId, signIns: people.length });
    res.json({ deleted: true });
  }),
);
