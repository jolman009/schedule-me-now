import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { DateTime } from 'luxon';
import { HttpError, ah, prisma, requireAuth, requireSupervisor } from '../infra';
import { toSessions } from './clock';

/**
 * The Activity log with filters, and the history of one item (mounted at /api/admin/activity).
 *
 * GET /api/admin/audit still returns the latest entries as a plain list for older callers.
 */

/** Types of change an admin can filter by, and the records each covers. */
export const ACTIVITY_TYPES = {
  schedule: { label: 'Schedule and shifts', entityTypes: ['Shift', 'Assignment', 'Week', 'ShiftTemplate'] },
  timeoff: { label: 'Time off', entityTypes: ['TimeOff'] },
  requests: { label: 'Pickups and swaps', entityTypes: ['ShiftRequest'] },
  punches: { label: 'Clock-ins', entityTypes: ['TimePunch'] },
  people: { label: 'Workers and accounts', entityTypes: ['Worker', 'User'] },
  settings: { label: 'Business settings', entityTypes: ['Setting', 'Organization', 'Holiday', 'Position'] },
} as const;
type ActivityType = keyof typeof ACTIVITY_TYPES;

const PAGE = 50;
const HISTORY_LIMIT = 200;

const listQuery = z.object({
  /** Who made the change (a user id). */
  userId: z.string().min(1).max(64).optional(),
  type: z.enum(Object.keys(ACTIVITY_TYPES) as [ActivityType, ...ActivityType[]]).optional(),
  /** Business-local dates, both inclusive (YYYY-MM-DD). */
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Words in the description, e.g. a worker's name. */
  q: z.string().trim().max(100).optional(),
  /** The last entry id of the previous page. */
  cursor: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(PAGE),
});

const entryView = (a: Prisma.AuditLogGetPayload<{ include: { user: { select: { name: true } } } }>) => ({
  id: a.id,
  createdAt: a.createdAt,
  /** Who made the change: their current name, or the email it was made with if the account is gone. */
  who: a.user?.name ?? a.userEmail,
  userId: a.userId,
  userEmail: a.userEmail,
  action: a.action,
  entityType: a.entityType,
  entityId: a.entityId,
  summary: a.summary,
  before: a.before ? (JSON.parse(a.before) as unknown) : null,
  after: a.after ? (JSON.parse(a.after) as unknown) : null,
});

export const activityRouter = Router();
activityRouter.use(requireAuth, requireSupervisor);

/** Newest first, filtered, 50 at a time. `nextCursor` is set when there are more. */
activityRouter.get(
  '/',
  ah(async (req, res) => {
    const org = req.user!;
    const f = listQuery.parse(req.query);
    const day = (d: string) => DateTime.fromISO(d, { zone: org.tz });
    if (f.from && f.to && f.to < f.from) throw new HttpError(400, 'The end date is before the start date.', { code: 'BAD_RANGE' });

    const where: Prisma.AuditLogWhereInput = {
      organizationId: org.organizationId,
      ...(f.userId ? { userId: f.userId } : {}),
      ...(f.type ? { entityType: { in: [...ACTIVITY_TYPES[f.type].entityTypes] } } : {}),
      ...(f.from || f.to
        ? { createdAt: { ...(f.from ? { gte: day(f.from).toJSDate() } : {}), ...(f.to ? { lt: day(f.to).plus({ days: 1 }).toJSDate() } : {}) } }
        : {}),
      ...(f.q ? { summary: { contains: f.q, mode: 'insensitive' } } : {}),
    };
    const rows = await prisma.auditLog.findMany({
      where,
      include: { user: { select: { name: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: f.limit + 1,
      ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}),
    });
    const more = rows.length > f.limit;
    const page = rows.slice(0, f.limit);
    res.json({ entries: page.map(entryView), nextCursor: more ? page[page.length - 1].id : null });
  }),
);

/** Filter choices: people who have made changes in this business, and the types of change. */
activityRouter.get(
  '/options',
  ah(async (req, res) => {
    const org = req.user!;
    const users = await prisma.user.findMany({
      where: { organizationId: org.organizationId, auditLogs: { some: {} } },
      select: { id: true, name: true, role: true },
      orderBy: { name: 'asc' },
    });
    res.json({
      people: users.map((u) => ({ id: u.id, name: u.name, role: u.role === 'SUPERVISOR' ? 'Admin' : 'Worker' })),
      types: Object.entries(ACTIVITY_TYPES).map(([id, t]) => ({ id, label: t.label })),
    });
  }),
);

const historyQuery = z.object({ entityType: z.enum(['TimeOff', 'ShiftRequest', 'TimePunch']), entityId: z.string().min(1).max(64) });

/**
 * Every change made to one time-off request, shift request or clock-in, oldest first.
 * For a clock-in (entityId = its clock-in punch id) this includes the worker's own punches in
 * that session (break, clock-out) and every admin fix.
 */
activityRouter.get(
  '/history',
  ah(async (req, res) => {
    const org = req.user!;
    const { entityType, entityId } = historyQuery.parse(req.query);
    let ids = [entityId];

    if (entityType === 'TimePunch') {
      const clockIn = await prisma.timePunch.findFirst({ where: { id: entityId, organizationId: org.organizationId } });
      if (clockIn) {
        const punches = await prisma.timePunch.findMany({
          where: { workerId: clockIn.workerId, atUtc: { gte: clockIn.atUtc, lt: new Date(clockIn.atUtc.getTime() + 2 * 86_400_000) } },
          orderBy: [{ atUtc: 'asc' }, { createdAt: 'asc' }],
        });
        const session = toSessions(punches, new Date()).find((s) => s.punches[0].id === clockIn.id);
        ids = [...new Set([entityId, ...(session?.punches.map((p) => p.id) ?? [])])];
      }
    }

    const rows = await prisma.auditLog.findMany({
      where: { organizationId: org.organizationId, entityType, entityId: { in: ids } },
      include: { user: { select: { name: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: HISTORY_LIMIT,
    });
    res.json({ entries: rows.map(entryView) });
  }),
);
