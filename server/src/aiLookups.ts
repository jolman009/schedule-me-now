import { z } from 'zod';
import { DateTime } from 'luxon';
import { addDays, fmtRange, localDateOf, localWallToUtc, weekStartOf, weeklyReport } from '@shift/core';
import { prisma } from './infra';
import { getRules, loadAssignments, loadWorkers, toProfile, toTimes, type Org } from './schedule';

/**
 * The read-only lookups "Ask" may use. The model never writes queries: it picks one of these by
 * name, our code checks the input, and every lookup runs inside the signed-in business only.
 * Results never include email addresses or phone numbers.
 */

/** Longest date range one lookup covers (about three months). */
export const MAX_RANGE_DAYS = 93;
/** Most rows a lookup returns; more is reported as cut off. */
const MAX_ROWS = 150;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are YYYY-MM-DD.');
const range = { from: date, to: date };

/** Words for a lookup the model got wrong; sent back to it so it can try again. */
export class LookupError extends Error {}

function checkRange(org: Org, from: string, to: string) {
  if (!DateTime.fromISO(from, { zone: org.tz }).isValid || !DateTime.fromISO(to, { zone: org.tz }).isValid) throw new LookupError('That isn’t a real date.');
  if (to < from) throw new LookupError('"to" is before "from".');
  const days = DateTime.fromISO(to).diff(DateTime.fromISO(from), 'days').days + 1;
  if (days > MAX_RANGE_DAYS) throw new LookupError(`Ranges can be at most ${MAX_RANGE_DAYS} days. Split it into smaller ranges.`);
  // Whole local days: from 12am on the first day to 12am after the last.
  return { start: localWallToUtc(from, 0, org.tz), end: localWallToUtc(addDays(to, 1, org.tz), 0, org.tz) };
}

const day = (d: Date, tz: string) => DateTime.fromJSDate(d, { zone: tz }).toFormat('ccc LLL d, yyyy');
const nameMatches = (name: string, wanted: string | null) => !wanted || name.toLowerCase().includes(wanted.trim().toLowerCase());
const round2 = (n: number) => Math.round(n * 100) / 100;

function cut<T>(rows: T[]) {
  return { rows: rows.slice(0, MAX_ROWS), total: rows.length, cutOff: rows.length > MAX_ROWS };
}

// ---------- the lookups ----------

const listWorkersInput = z.object({ include_inactive: z.boolean() });

async function listWorkers(org: Org, input: z.infer<typeof listWorkersInput>) {
  const workers = await prisma.worker.findMany({ where: { organizationId: org.organizationId }, orderBy: { name: 'asc' } });
  return {
    workers: workers
      .filter((w) => input.include_inactive || w.active)
      .map((w) => ({ name: w.name, active: w.active, maxWeeklyHours: w.maxWeeklyHours })),
  };
}

const findShiftsInput = z.object({ ...range, worker: z.string().max(100).nullable(), only_open: z.boolean() });

async function findShifts(org: Org, input: z.infer<typeof findShiftsInput>) {
  const { start, end } = checkRange(org, input.from, input.to);
  const shifts = await prisma.shift.findMany({
    where: { organizationId: org.organizationId, startUtc: { gte: start, lt: end } },
    include: { assignments: { include: { worker: { select: { name: true } } } }, position: { select: { name: true } } },
    orderBy: { startUtc: 'asc' },
  });
  const rows = shifts
    .map((s) => {
      const working = s.assignments.filter((a) => a.status === 'ASSIGNED');
      return {
        shift: s.name,
        position: s.position?.name ?? null,
        when: fmtRange(s.startUtc, s.endUtc, org.tz),
        needs: s.headcount,
        working: working.map((a) => a.worker.name),
        calledOut: s.assignments.filter((a) => a.status === 'CALLED_OUT').map((a) => a.worker.name),
        openSpots: Math.max(0, s.headcount - working.length),
        unpaidBreakMinutes: s.breakMinutes,
      };
    })
    .filter((r) => !input.only_open || r.openSpots > 0)
    .filter((r) => !input.worker || [...r.working, ...r.calledOut].some((n) => nameMatches(n, input.worker)));
  const { rows: shown, total, cutOff } = cut(rows);
  return { from: input.from, to: input.to, shiftCount: total, cutOff, totalOpenSpots: rows.reduce((s, r) => s + r.openSpots, 0), shifts: shown };
}

const hoursInput = z.object({ ...range, worker: z.string().max(100).nullable() });

/**
 * Hours per worker, the same numbers as the Reports page: counted per schedule week, using
 * clock-in and clock-out times where they exist (scheduled times otherwise), with overtime over
 * the business's weekly limit. Whole weeks only, so the range is widened to week boundaries.
 */
async function hoursByWorker(org: Org, input: z.infer<typeof hoursInput>) {
  checkRange(org, input.from, input.to);
  const firstWeek = weekStartOf(input.from, org.tz, org.weekStartsOn);
  const lastWeek = weekStartOf(input.to, org.tz, org.weekStartsOn);
  const weeks: string[] = [];
  for (let w = firstWeek; w <= lastWeek; w = addDays(w, 7, org.tz)) weeks.push(w);
  const [workers, rules] = await Promise.all([loadWorkers(org), getRules(org)]);
  const profiles = workers.map(toProfile);
  const totals = new Map<string, { name: string; shifts: number; hours: number; overtimeHours: number; weeksOverLimit: number }>();
  const perWeek: { week: string; hours: Record<string, number> }[] = [];
  for (const week of weeks) {
    const from = localWallToUtc(week, 0, org.tz);
    const to = localWallToUtc(addDays(week, 7, org.tz), 0, org.tz);
    const rows = await loadAssignments(org, from, to);
    const report = weeklyReport(profiles, rows.map(toTimes), from, rules, org.tz);
    const weekHours: Record<string, number> = {};
    for (const r of report) {
      if (!nameMatches(r.workerName, input.worker) || r.shifts === 0) continue;
      const t = totals.get(r.workerId) ?? { name: r.workerName, shifts: 0, hours: 0, overtimeHours: 0, weeksOverLimit: 0 };
      t.shifts += r.shifts;
      t.hours += r.hours;
      t.overtimeHours += r.overtimeHours;
      if (r.overtimeHours > 0) t.weeksOverLimit += 1;
      totals.set(r.workerId, t);
      weekHours[r.workerName] = r.hours;
    }
    perWeek.push({ week: `${day(from, org.tz)} to ${day(new Date(to.getTime() - 1), org.tz)}`, hours: weekHours });
  }
  const lastDay = addDays(lastWeek, 6, org.tz);
  return {
    countedFrom: firstWeek,
    countedTo: lastDay,
    note:
      firstWeek !== input.from || lastDay !== input.to
        ? `Hours are counted in whole schedule weeks, so this covers ${firstWeek} to ${lastDay}.`
        : null,
    overtimeAfterHoursPerWeek: rules.overtimeWeeklyHours,
    hoursMeaning: 'Paid hours: clock-in to clock-out where recorded, otherwise the scheduled times, minus unpaid breaks.',
    workers: [...totals.values()]
      .map((t) => ({ ...t, hours: round2(t.hours), overtimeHours: round2(t.overtimeHours) }))
      .sort((a, b) => b.hours - a.hours),
    weeks: perWeek,
  };
}

const timeOffInput = z.object({
  ...range,
  worker: z.string().max(100).nullable(),
  status: z.enum(['ANY', 'PENDING', 'APPROVED', 'DENIED', 'CANCELLED']),
});

async function timeOff(org: Org, input: z.infer<typeof timeOffInput>) {
  const { start, end } = checkRange(org, input.from, input.to);
  const rows = await prisma.timeOff.findMany({
    where: {
      organizationId: org.organizationId,
      startUtc: { lt: end },
      endUtc: { gt: start },
      ...(input.status === 'ANY' ? {} : { status: input.status }),
    },
    include: { worker: { select: { name: true } } },
    orderBy: { startUtc: 'asc' },
  });
  const list = rows
    .filter((t) => nameMatches(t.worker.name, input.worker))
    .map((t) => {
      // Requests from the worker app are whole days; admin entries can be any times.
      const first = t.startDate ?? localDateOf(t.startUtc, org.tz);
      const last = t.endDate ?? localDateOf(new Date(t.endUtc.getTime() - 1), org.tz);
      return { worker: t.worker.name, type: t.type, status: t.status, firstDay: first, lastDay: last, note: t.reason || null };
    });
  const { rows: shown, total, cutOff } = cut(list);
  return { from: input.from, to: input.to, count: total, cutOff, timeOff: shown };
}

const activityInput = z.object({ ...range, text: z.string().max(100).nullable() });

async function searchActivity(org: Org, input: z.infer<typeof activityInput>) {
  const { start, end } = checkRange(org, input.from, input.to);
  const text = input.text?.trim();
  const rows = await prisma.auditLog.findMany({
    where: {
      organizationId: org.organizationId,
      createdAt: { gte: start, lt: end },
      ...(text ? { summary: { contains: text, mode: 'insensitive' as const } } : {}),
    },
    include: { user: { select: { name: true } } },
    orderBy: { createdAt: 'desc' },
    take: 51,
  });
  return {
    from: input.from,
    to: input.to,
    cutOff: rows.length > 50,
    // Who did it by name only: an admin's email is never sent.
    entries: rows.slice(0, 50).map((a) => ({
      when: DateTime.fromJSDate(a.createdAt, { zone: org.tz }).toFormat('ccc LLL d, yyyy, h:mm a'),
      who: a.user?.name ?? 'an admin',
      what: a.summary,
    })),
  };
}

// ---------- the list sent to Claude ----------

const nullableText = (description: string) => ({ type: ['string', 'null'], description });
const dateProp = (description: string) => ({ type: 'string', format: 'date', description });

interface Lookup {
  name: string;
  /** Plain words for the answer's "Looked up" list. */
  label: string;
  description: string;
  input_schema: Record<string, unknown>;
  input: z.ZodTypeAny;
  run: (org: Org, input: never) => Promise<unknown>;
}

export const LOOKUPS: Lookup[] = [
  {
    name: 'list_workers',
    label: 'Workers',
    description: 'The business’s workers: name, whether they are active, and their most hours per week.',
    input_schema: {
      type: 'object',
      properties: { include_inactive: { type: 'boolean', description: 'Also list workers who are no longer active.' } },
      required: ['include_inactive'],
      additionalProperties: false,
    },
    input: listWorkersInput,
    run: listWorkers,
  },
  {
    name: 'find_shifts',
    label: 'Shifts',
    description:
      'Shifts that start between two dates (inclusive): name, times, how many people it needs, who is working it, who called out, and open spots. Use only_open for open spots. Use worker to see one person’s shifts.',
    input_schema: {
      type: 'object',
      properties: {
        from: dateProp('First day, YYYY-MM-DD.'),
        to: dateProp('Last day, YYYY-MM-DD (at most 93 days after from).'),
        worker: nullableText('Part of a worker’s name, or null for everyone.'),
        only_open: { type: 'boolean', description: 'Only shifts with at least one open spot.' },
      },
      required: ['from', 'to', 'worker', 'only_open'],
      additionalProperties: false,
    },
    input: findShiftsInput,
    run: findShifts,
  },
  {
    name: 'hours_by_worker',
    label: 'Hours by worker',
    description:
      'Paid hours, shifts and overtime hours per worker, the same numbers as the Reports page. Counted in whole schedule weeks (overtime is per week), so the range is widened to week boundaries; the result says which days it covers. Sorted by most hours.',
    input_schema: {
      type: 'object',
      properties: {
        from: dateProp('First day, YYYY-MM-DD.'),
        to: dateProp('Last day, YYYY-MM-DD (at most 93 days after from).'),
        worker: nullableText('Part of a worker’s name, or null for everyone.'),
      },
      required: ['from', 'to', 'worker'],
      additionalProperties: false,
    },
    input: hoursInput,
    run: hoursByWorker,
  },
  {
    name: 'time_off',
    label: 'Time off',
    description: 'Time off that overlaps two dates (inclusive): who, type, status, first and last day, and the note.',
    input_schema: {
      type: 'object',
      properties: {
        from: dateProp('First day, YYYY-MM-DD.'),
        to: dateProp('Last day, YYYY-MM-DD (at most 93 days after from).'),
        worker: nullableText('Part of a worker’s name, or null for everyone.'),
        status: { type: 'string', enum: ['ANY', 'PENDING', 'APPROVED', 'DENIED', 'CANCELLED'], description: 'APPROVED for people who are off.' },
      },
      required: ['from', 'to', 'worker', 'status'],
      additionalProperties: false,
    },
    input: timeOffInput,
    run: timeOff,
  },
  {
    name: 'search_activity',
    label: 'Activity log',
    description: 'The activity log (who changed what, newest first, up to 50 entries) between two dates, optionally only entries whose text contains some words.',
    input_schema: {
      type: 'object',
      properties: {
        from: dateProp('First day, YYYY-MM-DD.'),
        to: dateProp('Last day, YYYY-MM-DD (at most 93 days after from).'),
        text: nullableText('Words the entry must contain, or null for all entries.'),
      },
      required: ['from', 'to', 'text'],
      additionalProperties: false,
    },
    input: activityInput,
    run: searchActivity,
  },
];

/** The tool definitions sent to Claude (kept identical between calls so they stay cached). */
export const LOOKUP_TOOLS = LOOKUPS.map((l) => ({ name: l.name, description: l.description, input_schema: l.input_schema, strict: true }));

/**
 * Run one lookup for this business. Bad input comes back as { error } for the model to fix;
 * it is never thrown to the caller.
 */
export async function runLookup(org: Org, name: string, raw: unknown): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  const lookup = LOOKUPS.find((l) => l.name === name);
  if (!lookup) return { ok: false, error: `There is no lookup called ${name}.` };
  const parsed = lookup.input.safeParse(raw);
  if (!parsed.success) return { ok: false, error: `Bad input: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}` };
  try {
    return { ok: true, result: await lookup.run(org, parsed.data as never) };
  } catch (e) {
    if (e instanceof LookupError) return { ok: false, error: e.message };
    throw e;
  }
}
