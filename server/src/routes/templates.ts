import { Router } from 'express';
import { z } from 'zod';
import { computeCrossesMidnight, parseHHMM, validateTemplateChain } from '@shift/core';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';
import { toTemplateDef, type Org } from '../schedule';

export const templatesRouter = Router();
templatesRouter.use(requireAuth, requireSupervisor);

const templateSchema = z.object({
  name: z.string().min(1).max(60),
  dayOfWeek: z.number().int().min(1).max(7),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm'),
  durationMinutes: z.number().int().min(15).max(24 * 60),
  earlyStartAllowed: z.boolean().default(false),
  maxEarlyStartMinutes: z.number().int().min(0).max(12 * 60).default(240),
  active: z.boolean().default(true),
});

/** A template in this business, or 404. */
async function getTemplate(org: Org, id: string) {
  const t = await prisma.shiftTemplate.findFirst({ where: { id, organizationId: org.organizationId } });
  if (!t) throw new HttpError(404, 'Template not found');
  return t;
}

async function chainStatus(org: Org) {
  const all = await prisma.shiftTemplate.findMany({
    where: { organizationId: org.organizationId },
    orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
  });
  return { templates: all, chain: validateTemplateChain(all.map(toTemplateDef)) };
}

templatesRouter.get(
  '/',
  ah(async (req, res) => {
    res.json(await chainStatus(req.user!));
  }),
);

// crossesMidnight is always derived from start + duration so it can't drift out of sync.
const withFlag = <T extends { startTime: string; durationMinutes: number }>(t: T) => ({
  ...t,
  crossesMidnight: computeCrossesMidnight(parseHHMM(t.startTime), t.durationMinutes),
});

templatesRouter.post(
  '/',
  ah(async (req, res) => {
    const org = req.user!;
    const data = withFlag(templateSchema.parse(req.body));
    const t = await prisma.shiftTemplate.create({ data: { ...data, organizationId: org.organizationId } });
    await audit(org, 'template.create', 'ShiftTemplate', t.id, `Created template ${t.name}`, undefined, t);
    res.status(201).json(await chainStatus(org));
  }),
);

templatesRouter.put(
  '/:id',
  ah(async (req, res) => {
    const org = req.user!;
    const before = await getTemplate(org, req.params.id);
    const merged = { ...before, ...templateSchema.partial().parse(req.body) };
    const { id: _id, updatedAt: _u, organizationId: _o, ...data } = withFlag(merged);
    const t = await prisma.shiftTemplate.update({ where: { id: before.id }, data });
    await audit(org, 'template.update', 'ShiftTemplate', t.id, `Updated template ${t.name} (future weeks only)`, before, t);
    res.json(await chainStatus(org));
  }),
);

templatesRouter.delete(
  '/:id',
  ah(async (req, res) => {
    const org = req.user!;
    const before = await getTemplate(org, req.params.id);
    await prisma.shiftTemplate.update({ where: { id: before.id }, data: { active: false } });
    await audit(org, 'template.deactivate', 'ShiftTemplate', before.id, `Deactivated template ${before.name}`, before);
    res.json(await chainStatus(org));
  }),
);
