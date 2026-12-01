import {
  AssignmentTimes,
  COVERAGE_24_7,
  CoverageHours,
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
  requiredIntervals,
  toCoverageIntervals,
  validateTemplates,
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

/** When someone must be on site. No setting saved = 24/7 (the original behaviour). */
export async function getCoverageHours(): Promise<CoverageHours> {
  const row = await prisma.setting.findUnique({ where: { key: 'coverageHours' } });
  return row ? (JSON.parse(row.value) as CoverageHours) : COVERAGE_24_7;
}

export async function saveCoverageHours(hours: CoverageHours) {
  await prisma.setting.upsert({
    where: { key: 'coverageHours' },
    create: { key: 'coverageHours', value: JSON.stringify(hours) },
    update: { value: JSON.stringify(hours) },
  });
}

/** The real intervals inside [from, to) when the business needs someone on site. */
export async function requiredFor(from: number | Date, to: number | Date) {
  return requiredIntervals(await getCoverageHours(), from, to, config.tz);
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
    breakMinutes: a.shift.breakMinutes,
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
    positionId: t.positionId,
    headcount: t.headcount,
    breakMinutes: t.breakMinutes,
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

/** Shifts in [from, to) with fewer active people than their headcount. */
export async function understaffedShifts(from: Date, to: Date) {
  const shifts = await prisma.shift.findMany({
    where: { startUtc: { lt: to }, endUtc: { gt: from } },
    include: { position: true, assignments: { where: { status: 'ASSIGNED' }, select: { id: true } } },
    orderBy: { startUtc: 'asc' },
  });
  return shifts
    .filter((s) => s.assignments.length < s.headcount)
    .map((s) => ({
      shiftId: s.id,
      name: s.name,
      position: s.position?.name ?? null,
      start: s.startUtc.getTime(),
      end: s.endUtc.getTime(),
      headcount: s.headcount,
      assigned: s.assignments.length,
      label: `${s.position ? s.position.name + ' · ' : ''}${s.name} ${fmtRange(s.startUtc, s.endUtc, config.tz)}: ${s.assignments.length} of ${s.headcount}`,
    }));
}

/** Coverage (inside the business's coverage hours) + early starts + understaffed shifts for a window. */
export async function coverageFor(from: Date, to: Date) {
  const [rows, hours] = await Promise.all([loadAssignments(from, to), getCoverageHours()]);
  const times = rows.map(toTimes);
  const required = requiredIntervals(hours, from, to, config.tz);
  const coverage = computeCoverage(toCoverageIntervals(times), from, to, { required });
  const earlyStarts = analyzeEarlyStarts(times).filter((e) => e.end > from.getTime() && e.start < to.getTime());
  return {
    ...coverage,
    gaps: coverage.gaps.map((g) => ({ ...g, label: `GAP ${fmtRange(g.start, g.end, config.tz)}` })),
    earlyStarts,
    coverageMode: hours.mode,
    understaffed: await understaffedShifts(from, to),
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
  // Only minutes inside the coverage hours count: a change that empties a closed night is fine.
  const required = await requiredFor(from, to);
  const gaps = newGapsIntroduced(toCoverageIntervals(before), toCoverageIntervals(after), from, to, { required });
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
  const chain = validateTemplates(defs, await getCoverageHours());
  const byId = new Map(templates.map((t) => [t.id, t]));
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
        positionId: byId.get(i.templateId)?.positionId ?? null,
        headcount: byId.get(i.templateId)?.headcount ?? 1,
        breakMinutes: byId.get(i.templateId)?.breakMinutes ?? 0,
      },
    });
  }
  return { created: toCreate.length, skipped: instances.length - toCreate.length, chain };
}
