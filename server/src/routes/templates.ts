import { Router } from 'express';
import { z } from 'zod';
import { CoverageHours, assertValidCoverageHours, computeCrossesMidnight, parseHHMM, validateTemplates } from '@shift/core';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';
import { getCoverageHours, saveCoverageHours, toTemplateDef } from '../schedule';

export const templatesRouter = Router();
templatesRouter.use(requireAuth, requireSupervisor);

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm');

const templateSchema = z.object({
  name: z.string().min(1).max(60),
  dayOfWeek: z.number().int().min(1).max(7),
  startTime: hhmm,
  durationMinutes: z.number().int().min(15).max(24 * 60),
  earlyStartAllowed: z.boolean().default(false),
  maxEarlyStartMinutes: z.number().int().min(0).max(12 * 60).default(240),
  active: z.boolean().default(true),
  positionId: z.string().nullable().default(null),
  headcount: z.number().int().min(1).max(50).default(1),
  breakMinutes: z.number().int().min(0).max(240).default(0),
});

const coverageHoursSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('24/7') }),
  z.object({
    mode: z.literal('custom'),
    windows: z
      .array(
        z.object({
          dayOfWeek: z.number().int().min(1).max(7),
          startTime: hhmm,
          endTime: z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, 'Use HH:mm (24:00 = end of day)'),
        }),
      )
      .max(50),
  }),
]);

/** Everything the Templates page needs, plus the result of checking templates against the coverage hours. */
async function templatesStatus() {
  const [all, coverageHours, positions] = await Promise.all([
    prisma.shiftTemplate.findMany({ orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }] }),
    getCoverageHours(),
    prisma.position.findMany({ orderBy: { name: 'asc' } }),
  ]);
  return { templates: all, coverageHours, positions, chain: validateTemplates(all.map(toTemplateDef), coverageHours) };
}

async function assertPosition(positionId: string | null | undefined) {
  if (positionId && !(await prisma.position.findUnique({ where: { id: positionId } }))) {
    throw new HttpError(400, 'Unknown position');
  }
}

templatesRouter.get(
  '/',
  ah(async (_req, res) => {
    res.json(await templatesStatus());
  }),
);

// ---------- coverage hours ----------
templatesRouter.put(
  '/coverage-hours',
  ah(async (req, res) => {
    const hours = coverageHoursSchema.parse(req.body) as CoverageHours;
    try {
      assertValidCoverageHours(hours);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const before = await getCoverageHours();
    await saveCoverageHours(hours);
    await audit(
      req.user,
      'settings.coverageHours',
      'Setting',
      'coverageHours',
      hours.mode === '24/7' ? 'Set coverage hours to 24/7' : `Set coverage hours (${hours.windows.length} windows)`,
      before,
      hours,
    );
    res.json(await templatesStatus());
  }),
);

// ---------- positions ----------
const positionSchema = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a #rrggbb color').default('#cbd5e1'),
  active: z.boolean().default(true),
});

templatesRouter.post(
  '/positions',
  ah(async (req, res) => {
    const data = positionSchema.parse(req.body);
    if (await prisma.position.findUnique({ where: { name: data.name } })) throw new HttpError(409, `A position named ${data.name} already exists`);
    const p = await prisma.position.create({ data });
    await audit(req.user, 'position.create', 'Position', p.id, `Created position ${p.name}`, undefined, p);
    res.status(201).json(await templatesStatus());
  }),
);

templatesRouter.put(
  '/positions/:id',
  ah(async (req, res) => {
    const before = await prisma.position.findUnique({ where: { id: req.params.id } });
    if (!before) throw new HttpError(404, 'Position not found');
    const data = positionSchema.partial().parse(req.body);
    if (data.name && data.name !== before.name && (await prisma.position.findUnique({ where: { name: data.name } }))) {
      throw new HttpError(409, `A position named ${data.name} already exists`);
    }
    const p = await prisma.position.update({ where: { id: before.id }, data });
    await audit(req.user, 'position.update', 'Position', p.id, `Updated position ${p.name}`, before, p);
    res.json(await templatesStatus());
  }),
);

// ---------- templates ----------
// crossesMidnight is always derived from start + duration so it can't drift out of sync.
const withFlag = <T extends { startTime: string; durationMinutes: number }>(t: T) => ({
  ...t,
  crossesMidnight: computeCrossesMidnight(parseHHMM(t.startTime), t.durationMinutes),
});

/** Create one template, or the same block on several days at once (`days: [1,2,3,4,5]`). */
templatesRouter.post(
  '/',
  ah(async (req, res) => {
    const body = templateSchema
      .omit({ dayOfWeek: true })
      .extend({
        dayOfWeek: z.number().int().min(1).max(7).optional(),
        days: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
      })
      .refine((b) => b.dayOfWeek || b.days, 'Choose at least one day')
      .parse(req.body);
    await assertPosition(body.positionId);
    const { days, dayOfWeek, ...rest } = body;
    const list = [...new Set(days ?? [dayOfWeek!])].sort();
    for (const d of list) {
      const t = await prisma.shiftTemplate.create({ data: withFlag({ ...rest, dayOfWeek: d }) });
      await audit(req.user, 'template.create', 'ShiftTemplate', t.id, `Created template ${t.name}`, undefined, t);
    }
    res.status(201).json(await templatesStatus());
  }),
);

templatesRouter.put(
  '/:id',
  ah(async (req, res) => {
    const before = await prisma.shiftTemplate.findUnique({ where: { id: req.params.id } });
    if (!before) throw new HttpError(404, 'Template not found');
    const patch = templateSchema.partial().parse(req.body);
    await assertPosition(patch.positionId);
    const merged = { ...before, ...patch };
    const { id: _id, updatedAt: _u, ...data } = withFlag(merged);
    const t = await prisma.shiftTemplate.update({ where: { id: before.id }, data });
    await audit(req.user, 'template.update', 'ShiftTemplate', t.id, `Updated template ${t.name} (future weeks only)`, before, t);
    res.json(await templatesStatus());
  }),
);

templatesRouter.delete(
  '/:id',
  ah(async (req, res) => {
    const before = await prisma.shiftTemplate.findUnique({ where: { id: req.params.id } });
    if (!before) throw new HttpError(404, 'Template not found');
    await prisma.shiftTemplate.update({ where: { id: before.id }, data: { active: false } });
    await audit(req.user, 'template.deactivate', 'ShiftTemplate', before.id, `Deactivated template ${before.name}`, before);
    res.json(await templatesStatus());
  }),
);
