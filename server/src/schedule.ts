import {
  AssignmentTimes,
  DEFAULT_RULES,
  Gap,
  RulesConfig,
  ShiftTemplateDef,
  WorkerProfile,
  analyzeEarlyStarts,
  computeCoverage,
  fmtRange,
  generateWeek,
  newGapsIntroduced,
  toCoverageIntervals,
  validateTemplateChain,
} from '@shift/core';
import type { Assignment, Shift, Worker, Availability, TimeOff, ShiftTemplate } from '@prisma/client';
import { HttpError, config, prisma } from './infra';

const DAY = 86_400_000;

export type AssignmentRow = Assignment & { shift: Shift; worker: Worker };
export type WorkerRow = Worker & { availability: Availability[]; timeOff: TimeOff[] };

// ---------- settings ----------
export async function getRules(): Promise<RulesConfig> {
  const row = await prisma.setting.findUnique({ where: { key: 'rules' } });
  return { ...DEFAULT_RULES, ...(row ? JSON.parse(row.value) : {}) };
}

export async function saveRules(rules: RulesConfig) {
  await prisma.setting.upsert({
    where: { key: 'rules' },
    create: { key: 'rules', value: JSON.stringify(rules) },
    update: { value: JSON.stringify(rules) },
  });
}

// ---------- mapping DB rows -> core types ----------
export function toTimes(a: AssignmentRow): AssignmentTimes {
  return {
    id: a.id,
    shiftId: a.shiftId,
    workerId: a.workerId,
    workerName: a.worker.name,
    status: a.status as AssignmentTimes['status'],
    officialStart: a.shift.startUtc,
    officialEnd: a.shift.endUtc,
    actualStart: a.actualStartUtc,
    actualEnd: a.actualEndUtc,
  };
}

export function toProfile(w: WorkerRow): WorkerProfile {
  return {
    id: w.id,
    name: w.name,
    maxWeeklyHours: w.maxWeeklyHours,
    active: w.active,
    availability: w.availability.map((x) => ({ dayOfWeek: x.dayOfWeek, startTime: x.startTime, endTime: x.endTime })),
    timeOff: w.timeOff.map((t) => ({ start: t.startUtc, end: t.endUtc, reason: t.reason })),
  };
}

export function toTemplateDef(t: ShiftTemplate): ShiftTemplateDef {
  return {
    id: t.id,
    name: t.name,
    dayOfWeek: t.dayOfWeek,
    startTime: t.startTime,
    durationMinutes: t.durationMinutes,
    crossesMidnight: t.crossesMidnight,
    earlyStartAllowed: t.earlyStartAllowed,
    maxEarlyStartMinutes: t.maxEarlyStartMinutes,
    active: t.active,
  };
}

// ---------- loading ----------
/** Assignments that could touch [from, to): padded by a day for early starts / overnight shifts. */
export async function loadAssignments(from: Date, to: Date, where: { workerId?: string } = {}) {
  return prisma.assignment.findMany({
    where: {
      ...where,
      shift: { startUtc: { lt: new Date(to.getTime() + DAY) }, endUtc: { gt: new Date(from.getTime() - DAY) } },
    },
    include: { shift: true, worker: true },
    orderBy: { shift: { startUtc: 'asc' } },
  });
}

export async function loadWorkers() {
  return prisma.worker.findMany({
    include: {
      availability: true,
      timeOff: true,
      // Only whether a login exists — never the password hash.
      user: { select: { email: true, mustChangePassword: true } },
    },
    orderBy: { name: 'asc' },
  });
}

/** Coverage + early-start analysis for a window. */
export async function coverageFor(from: Date, to: Date) {
  const rows = await loadAssignments(from, to);
  const times = rows.map(toTimes);
  const coverage = computeCoverage(toCoverageIntervals(times), from, to);
  const earlyStarts = analyzeEarlyStarts(times).filter((e) => e.end > from.getTime() && e.start < to.getTime());
  return {
    ...coverage,
    gaps: coverage.gaps.map((g) => ({ ...g, label: `GAP ${fmtRange(g.start, g.end, config.tz)}` })),
    earlyStarts,
  };
}

// ---------- gap guard ----------
/**
 * Compare coverage before/after a proposed change over the affected window.
 * If it would create a new gap: with gapPolicy "block" → 409 always; with "warn"
 * → 409 unless the client re-sends with force=true (after showing the user the gap).
 */
export async function guardGaps(opts: {
  windowStart: number;
  windowEnd: number;
  /** Mutates the current assignment list into the proposed state. */
  apply: (current: AssignmentTimes[]) => AssignmentTimes[];
  force?: boolean;
}): Promise<Gap[]> {
  const from = new Date(opts.windowStart);
  const to = new Date(opts.windowEnd);
  const before = (await loadAssignments(from, to)).map(toTimes);
  const after = opts.apply(before.map((a) => ({ ...a })));
  const gaps = newGapsIntroduced(toCoverageIntervals(before), toCoverageIntervals(after), from, to);
  if (!gaps.length) return [];
  const rules = await getRules();
  const described = gaps.map((g) => ({ ...g, label: `GAP ${fmtRange(g.start, g.end, config.tz)}` }));
  if (rules.gapPolicy === 'block') {
    throw new HttpError(409, 'This change would leave the site unattended and gap blocking is on.', {
      code: 'GAP_BLOCKED',
      gaps: described,
    });
  }
  if (!opts.force) {
    throw new HttpError(409, 'This change would leave the site unattended.', {
      code: 'GAP_WARNING',
      requiresConfirmation: true,
      gaps: described,
    });
  }
  return gaps;
}

// ---------- week generation ----------
export async function generateWeekShifts(monday: string) {
  const templates = await prisma.shiftTemplate.findMany({ where: { active: true } });
  const defs = templates.map(toTemplateDef);
  const chain = validateTemplateChain(defs);
  const instances = generateWeek(defs, monday, config.tz);
  const existing = await prisma.shift.findMany({ where: { weekStart: monday } });
  const have = new Set(existing.map((s) => s.templateId));
  const toCreate = instances.filter((i) => !have.has(i.templateId));
  for (const i of toCreate) {
    await prisma.shift.create({
      data: {
        templateId: i.templateId,
        name: i.name,
        weekStart: monday,
        localDate: i.localDate,
        startUtc: i.startUtc,
        endUtc: i.endUtc,
      },
    });
  }
  return { created: toCreate.length, skipped: instances.length - toCreate.length, chain };
}
