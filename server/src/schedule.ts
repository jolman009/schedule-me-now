import {
  AssignmentTimes,
  COVERAGE_24_7,
  CoverageHours,
  DEFAULT_RULES,
  DEFAULT_SHIFT_TEMPLATES,
  Gap,
  RulesConfig,
  ShiftTemplateDef,
  WorkerProfile,
  addDays,
  analyzeEarlyStarts,
  computeCoverage,
  computePay,
  usFederalHolidays,
  weekStartOf,
  fmtRange,
  generateWeek,
  newGapsIntroduced,
  requiredIntervals,
  toCoverageIntervals,
  validateTemplates,
} from '@shift/core';
import type { Assignment, Shift, Worker, Availability, TimeOff, ShiftTemplate } from '@prisma/client';
import { HttpError, prisma } from './infra';

const DAY = 86_400_000;

/**
 * The business a request is acting for. Every query in the app filters by
 * organizationId, and every local date/time uses the business's time zone.
 */
export interface Org {
  organizationId: string;
  tz: string;
  /** ISO weekday the business's week starts on (1 = Monday, 7 = Sunday). */
  weekStartsOn: number;
}

export type AssignmentRow = Assignment & { shift: Shift; worker: Worker };
export type WorkerRow = Worker & { availability: Availability[]; timeOff: TimeOff[] };

/** A shift or template may only point at one of this business's own positions. */
export async function assertPosition(org: Org, positionId: string | null | undefined) {
  if (positionId && !(await prisma.position.findFirst({ where: { id: positionId, organizationId: org.organizationId } }))) {
    throw new HttpError(400, 'Unknown position');
  }
}

// ---------- settings ----------
export async function getRules(org: Org): Promise<RulesConfig> {
  const row = await prisma.setting.findUnique({
    where: { organizationId_key: { organizationId: org.organizationId, key: 'rules' } },
  });
  // The week start lives in the business settings; weekly hours and overtime follow it.
  return { ...DEFAULT_RULES, ...(row ? JSON.parse(row.value) : {}), weekStartsOn: org.weekStartsOn };
}

export async function saveRules(org: Org, { weekStartsOn: _fromBusiness, ...rules }: RulesConfig) {
  await prisma.setting.upsert({
    where: { organizationId_key: { organizationId: org.organizationId, key: 'rules' } },
    create: { organizationId: org.organizationId, key: 'rules', value: JSON.stringify(rules) },
    update: { value: JSON.stringify(rules) },
  });
}

/** When this business needs someone on site. No setting saved = 24/7 (the original behaviour). */
export async function getCoverageHours(org: Org): Promise<CoverageHours> {
  const row = await prisma.setting.findUnique({
    where: { organizationId_key: { organizationId: org.organizationId, key: 'coverageHours' } },
  });
  return row ? (JSON.parse(row.value) as CoverageHours) : COVERAGE_24_7;
}

export async function saveCoverageHours(org: Org, hours: CoverageHours) {
  await prisma.setting.upsert({
    where: { organizationId_key: { organizationId: org.organizationId, key: 'coverageHours' } },
    create: { organizationId: org.organizationId, key: 'coverageHours', value: JSON.stringify(hours) },
    update: { value: JSON.stringify(hours) },
  });
}

/** The real intervals inside [from, to) when the business needs someone on site (in its time zone). */
export async function requiredFor(org: Org, from: number | Date, to: number | Date) {
  return requiredIntervals(await getCoverageHours(org), from, to, org.tz);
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
    timeOff: w.timeOff.filter((t) => t.status === 'APPROVED').map((t) => ({ start: t.startUtc, end: t.endUtc, reason: t.reason })),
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

// ---------- loading (always within one business) ----------
/** Only approved time off blocks scheduling; pending or denied requests from the worker app don't. */
export const APPROVED_TIME_OFF = { where: { status: 'APPROVED' }, orderBy: { startUtc: 'asc' } } as const;

/** Assignments that could touch [from, to): padded by a day for early starts / overnight shifts. */
export async function loadAssignments(org: Org, from: Date, to: Date, where: { workerId?: string } = {}) {
  return prisma.assignment.findMany({
    where: {
      ...where,
      organizationId: org.organizationId,
      shift: { startUtc: { lt: new Date(to.getTime() + DAY) }, endUtc: { gt: new Date(from.getTime() - DAY) } },
    },
    include: { shift: true, worker: true },
    orderBy: { shift: { startUtc: 'asc' } },
  });
}

export async function loadWorkers(org: Org) {
  return prisma.worker.findMany({
    where: { organizationId: org.organizationId },
    include: {
      availability: true,
      timeOff: APPROVED_TIME_OFF,
      // Only whether a sign-in exists and if it's been accepted, never anything sensitive.
      user: { select: { email: true, authUserId: true } },
    },
    orderBy: { name: 'asc' },
  });
}

/** A worker in this business, or 404 (also for ids that belong to another business). */
export async function getWorker(org: Org, id: string) {
  const w = await prisma.worker.findFirst({
    where: { id, organizationId: org.organizationId },
    include: { availability: true, timeOff: APPROVED_TIME_OFF, user: true },
  });
  if (!w) throw new HttpError(404, 'Worker not found');
  return w;
}

/** This business's shifts in [from, to) with fewer active people than their headcount. */
export async function understaffedShifts(org: Org, from: Date, to: Date) {
  const shifts = await prisma.shift.findMany({
    where: { organizationId: org.organizationId, startUtc: { lt: to }, endUtc: { gt: from } },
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
      label: `${s.position ? s.position.name + ' · ' : ''}${s.name} ${fmtRange(s.startUtc, s.endUtc, org.tz)}: ${s.assignments.length} of ${s.headcount}`,
    }));
}

/** Coverage (inside the business's coverage hours) + early starts + understaffed shifts for a window. */
export async function coverageFor(org: Org, from: Date, to: Date) {
  const [rows, hours] = await Promise.all([loadAssignments(org, from, to), getCoverageHours(org)]);
  const times = rows.map(toTimes);
  const required = requiredIntervals(hours, from, to, org.tz);
  const coverage = computeCoverage(toCoverageIntervals(times), from, to, { required });
  const earlyStarts = analyzeEarlyStarts(times).filter((e) => e.end > from.getTime() && e.start < to.getTime());
  return {
    ...coverage,
    gaps: coverage.gaps.map((g) => ({ ...g, label: `GAP ${fmtRange(g.start, g.end, org.tz)}` })),
    earlyStarts,
    coverageMode: hours.mode,
    understaffed: await understaffedShifts(org, from, to),
  };
}

// ---------- gap guard ----------
/**
 * Compare coverage before/after a proposed change over the affected window.
 * If it would create a new gap: with gapPolicy "block" → 409 always; with "warn"
 * → 409 unless the client re-sends with force=true (after showing the user the gap).
 */
export async function guardGaps(
  org: Org,
  opts: {
    windowStart: number;
    windowEnd: number;
    /** Mutates the current assignment list into the proposed state. */
    apply: (current: AssignmentTimes[]) => AssignmentTimes[];
    force?: boolean;
  },
): Promise<Gap[]> {
  const from = new Date(opts.windowStart);
  const to = new Date(opts.windowEnd);
  const before = (await loadAssignments(org, from, to)).map(toTimes);
  const after = opts.apply(before.map((a) => ({ ...a })));
  // Only minutes inside the coverage hours count: a change that empties a closed night is fine.
  const required = await requiredFor(org, from, to);
  const gaps = newGapsIntroduced(toCoverageIntervals(before), toCoverageIntervals(after), from, to, { required });
  if (!gaps.length) return [];
  const rules = await getRules(org);
  const described = gaps.map((g) => ({ ...g, label: `GAP ${fmtRange(g.start, g.end, org.tz)}` }));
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
/**
 * Create the week's shifts from the active templates. `firstDay` is the first day of
 * the business's week. A template's shift is skipped if that day already has one, so
 * generating twice (or after changing which day the week starts on) never duplicates.
 */
export async function generateWeekShifts(org: Org, firstDay: string) {
  const templates = await prisma.shiftTemplate.findMany({ where: { organizationId: org.organizationId, active: true } });
  const defs = templates.map(toTemplateDef);
  const chain = validateTemplates(defs, await getCoverageHours(org));
  const byId = new Map(templates.map((t) => [t.id, t]));
  const instances = generateWeek(defs, firstDay, org.tz, org.weekStartsOn);
  const dates = [...new Set(instances.map((i) => i.localDate))];
  const existing = await prisma.shift.findMany({
    where: { organizationId: org.organizationId, localDate: { in: dates }, templateId: { not: null } },
    select: { templateId: true, localDate: true },
  });
  const have = new Set(existing.map((s) => `${s.templateId}|${s.localDate}`));
  const toCreate = instances.filter((i) => !have.has(`${i.templateId}|${i.localDate}`));
  await prisma.shift.createMany({
    data: toCreate.map((i) => ({
      organizationId: org.organizationId,
      templateId: i.templateId,
      name: i.name,
      weekStart: firstDay,
      localDate: i.localDate,
      startUtc: i.startUtc,
      endUtc: i.endUtc,
      positionId: byId.get(i.templateId)?.positionId ?? null,
      headcount: byId.get(i.templateId)?.headcount ?? 1,
      breakMinutes: byId.get(i.templateId)?.breakMinutes ?? 0,
    })),
  });
  return { created: toCreate.length, skipped: instances.length - toCreate.length, chain };
}

// ---------- new business ----------
/**
 * Create a business with its owner account, the standard shift templates and default
 * rules. Template ids are generated per business (the built-in ids like "mon-day"
 * belong to the original business), so businesses never share a template row.
 */
export async function createBusiness(params: {
  name: string;
  timezone: string;
  weekStartsOn?: number;
  owner: { authUserId: string; email: string; name: string };
}) {
  return prisma.$transaction(async (tx) => {
    const org = await tx.organization.create({ data: { name: params.name, timezone: params.timezone, weekStartsOn: params.weekStartsOn ?? 7 } });
    const owner = await tx.user.create({
      data: {
        organizationId: org.id,
        authUserId: params.owner.authUserId,
        email: params.owner.email,
        name: params.owner.name,
        role: 'SUPERVISOR',
        isOwner: true,
      },
    });
    await tx.shiftTemplate.createMany({
      data: DEFAULT_SHIFT_TEMPLATES.map((t) => ({
        organizationId: org.id,
        name: t.name ?? `${t.startTime} shift`,
        dayOfWeek: t.dayOfWeek,
        startTime: t.startTime,
        durationMinutes: t.durationMinutes,
        crossesMidnight: t.crossesMidnight,
        earlyStartAllowed: t.earlyStartAllowed ?? false,
        maxEarlyStartMinutes: t.maxEarlyStartMinutes ?? 240,
      })),
    });
    await tx.setting.create({ data: { organizationId: org.id, key: 'rules', value: JSON.stringify(DEFAULT_RULES) } });
    // Paid holidays start as the US federal holidays for this year and next; admins can edit them.
    await tx.holiday.createMany({ data: holidaysFrom(new Date()).map((h) => ({ ...h, organizationId: org.id })) });
    await tx.auditLog.create({
      data: {
        organizationId: org.id,
        userId: owner.id,
        userEmail: owner.email,
        action: 'business.create',
        entityType: 'Organization',
        entityId: org.id,
        summary: `Created business "${org.name}"`,
      },
    });
    return { org, owner };
  });
}

// ---------- pay ----------
/** US federal holidays for the year of `now` and the next one. */
export function holidaysFrom(now: Date) {
  const year = now.getUTCFullYear();
  return [...usFederalHolidays(year), ...usFederalHolidays(year + 1)];
}

/** Today's local date in the business's time zone. */
export const todayIn = (org: Org) => new Date().toLocaleDateString('en-CA', { timeZone: org.tz });

/**
 * Earnings for every assignment touching [from, to). Overtime depends on the whole
 * week, so this loads whole weeks (including the one before, for overnight shifts
 * that started in it). Admin-only data: never send it to workers.
 */
export async function payFor(org: Org, from: Date, to: Date) {
  const first = addDays(weekStartOf(from, org.tz, org.weekStartsOn), -7, org.tz);
  const last = addDays(weekStartOf(to, org.tz, org.weekStartsOn), 7, org.tz);
  const [rows, rates, holidays, rules] = await Promise.all([
    loadAssignments(org, new Date(`${first}T00:00:00Z`), new Date(`${last}T00:00:00Z`)),
    prisma.wageRate.findMany({ where: { organizationId: org.organizationId } }),
    prisma.holiday.findMany({ where: { organizationId: org.organizationId }, select: { date: true } }),
    getRules(org),
  ]);
  return computePay(rows.map(toTimes), {
    rates,
    holidays: holidays.map((h) => h.date),
    overtimeWeeklyHours: rules.overtimeWeeklyHours,
    tz: org.tz,
    weekStartsOn: org.weekStartsOn,
  });
}

/** Current wage and history for each worker in the business (admin-only). */
export async function wagesByWorker(org: Org) {
  const rates = await prisma.wageRate.findMany({
    where: { organizationId: org.organizationId },
    orderBy: { effectiveFrom: 'desc' },
  });
  const today = todayIn(org);
  const out = new Map<string, { current: (typeof rates)[number] | null; history: typeof rates }>();
  for (const r of rates) {
    const entry = out.get(r.workerId) ?? { current: null, history: [] };
    entry.history.push(r);
    if (!entry.current && r.effectiveFrom <= today) entry.current = r;
    out.set(r.workerId, entry);
  }
  return out;
}
