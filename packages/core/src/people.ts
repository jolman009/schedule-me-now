import { AssignmentTimes, effectiveInterval } from './assignments';
import { SITE_TZ, addDays, localWallToUtc, toMs } from './time';
import { weeklyHours } from './validation';

/**
 * The People view of a schedule week: one row per worker, one column per day.
 * Each row has the worker's shifts and approved time off, their paid hours for the week, and
 * flags for overtime, going over their own weekly maximum, double-bookings and shifts during
 * time off. Shifts with open spots get a row of their own.
 */

type When = number | Date | string;

export interface PeopleShift {
  id: string;
  name: string;
  localDate: string;
  startUtc: When;
  endUtc: When;
  headcount: number;
  breakMinutes?: number;
  assignments: {
    id: string;
    workerId: string;
    status: 'ASSIGNED' | 'CALLED_OUT';
    actualStartUtc?: When | null;
    actualEndUtc?: When | null;
  }[];
}

export interface PeopleWorker {
  id: string;
  name: string;
  color: string;
  active: boolean;
  /** The worker's own weekly cap (0 = none). */
  maxWeeklyHours: number;
  /** Approved time off only. */
  timeOff: { startUtc: When; endUtc: When }[];
}

export interface PeopleCell {
  shiftId: string;
  assignmentId: string;
  name: string;
  startUtc: number;
  endUtc: number;
  calledOut: boolean;
  /** Overlaps another of the worker's shifts. */
  doubleBooked: boolean;
  /** Falls during the worker's approved time off. */
  duringTimeOff: boolean;
}

export interface PeopleRow {
  worker: Pick<PeopleWorker, 'id' | 'name' | 'color' | 'active' | 'maxWeeklyHours'>;
  /** One entry per day of the week, in order. */
  days: { date: string; shifts: PeopleCell[]; timeOff: boolean }[];
  /** Paid hours worked in this week (unpaid breaks taken off, overnight shifts split at the week's edge). */
  hours: number;
  overtime: boolean;
  overMax: boolean;
  doubleBookings: number;
  /** No shifts this week (called-out shifts don't count). */
  unscheduled: boolean;
}

export interface OpenCell {
  shiftId: string;
  name: string;
  startUtc: number;
  endUtc: number;
  open: number;
  headcount: number;
}

export interface PeopleWeek {
  dates: string[];
  rows: PeopleRow[];
  openShifts: { date: string; shifts: OpenCell[] }[];
  openSpots: number;
}

export interface PeopleOptions {
  tz?: string;
  /** ISO weekday the business's week starts on. */
  weekStartsOn?: number;
  overtimeWeeklyHours: number;
}

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

export function peopleWeek(weekStart: string, shifts: PeopleShift[], workers: PeopleWorker[], opts: PeopleOptions): PeopleWeek {
  const tz = opts.tz ?? SITE_TZ;
  const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i, tz));
  const inWeek = shifts.filter((s) => s.localDate >= dates[0] && s.localDate <= dates[6]);
  const weekStartMs = localWallToUtc(weekStart, 0, tz).getTime();

  const byWorker = new Map<string, { shift: PeopleShift; a: PeopleShift['assignments'][number] }[]>();
  for (const shift of inWeek) {
    for (const a of shift.assignments) byWorker.set(a.workerId, [...(byWorker.get(a.workerId) ?? []), { shift, a }]);
  }

  // Anyone on a shift given here, even one that began the week before.
  const worked = new Set(shifts.flatMap((s) => s.assignments.map((a) => a.workerId)));

  const rows = workers
    .filter((w) => w.active || worked.has(w.id))
    .map((w): PeopleRow => {
      const mine = byWorker.get(w.id) ?? [];
      const times: AssignmentTimes[] = mine.map(({ shift, a }) => ({
        id: a.id,
        shiftId: shift.id,
        workerId: w.id,
        status: a.status,
        officialStart: toMs(shift.startUtc),
        officialEnd: toMs(shift.endUtc),
        actualStart: a.actualStartUtc != null ? toMs(a.actualStartUtc) : null,
        actualEnd: a.actualEndUtc != null ? toMs(a.actualEndUtc) : null,
        breakMinutes: shift.breakMinutes ?? 0,
      }));
      const working = times.filter((t) => t.status === 'ASSIGNED').map((t) => ({ id: t.id, ...effectiveInterval(t) }));
      const off = w.timeOff.map((t) => ({ start: toMs(t.startUtc), end: toMs(t.endUtc) }));

      const cells: PeopleCell[] = mine.map(({ shift, a }) => {
        const iv = working.find((x) => x.id === a.id);
        const calledOut = a.status !== 'ASSIGNED';
        return {
          shiftId: shift.id,
          assignmentId: a.id,
          name: shift.name,
          startUtc: toMs(shift.startUtc),
          endUtc: toMs(shift.endUtc),
          calledOut,
          doubleBooked: !!iv && working.some((x) => x.id !== a.id && overlaps(x, iv)),
          duringTimeOff: !calledOut && off.some((t) => overlaps(t, { start: toMs(shift.startUtc), end: toMs(shift.endUtc) })),
        };
      });

      const hours = Math.round(weeklyHours(times, weekStartMs, tz, opts.weekStartsOn ?? 1) * 100) / 100;
      const days = dates.map((date) => {
        const dayStart = localWallToUtc(date, 0, tz).getTime();
        const dayEnd = localWallToUtc(addDays(date, 1, tz), 0, tz).getTime();
        return {
          date,
          shifts: cells.filter((c) => mine.find((m) => m.a.id === c.assignmentId)!.shift.localDate === date).sort((x, y) => x.startUtc - y.startUtc),
          timeOff: off.some((t) => overlaps(t, { start: dayStart, end: dayEnd })),
        };
      });
      return {
        worker: { id: w.id, name: w.name, color: w.color, active: w.active, maxWeeklyHours: w.maxWeeklyHours },
        days,
        hours,
        overtime: hours > opts.overtimeWeeklyHours,
        overMax: w.maxWeeklyHours > 0 && hours > w.maxWeeklyHours,
        doubleBookings: cells.filter((c) => c.doubleBooked).length,
        unscheduled: !cells.some((c) => !c.calledOut),
      };
    })
    .sort((a, b) => a.worker.name.localeCompare(b.worker.name));

  const openShifts = dates.map((date) => ({
    date,
    shifts: inWeek
      .filter((s) => s.localDate === date)
      .map((s) => ({ s, filled: s.assignments.filter((a) => a.status === 'ASSIGNED').length }))
      .filter(({ s, filled }) => filled < s.headcount)
      .map(({ s, filled }) => ({ shiftId: s.id, name: s.name, startUtc: toMs(s.startUtc), endUtc: toMs(s.endUtc), open: s.headcount - filled, headcount: s.headcount }))
      .sort((x, y) => x.startUtc - y.startUtc),
  }));
  return { dates, rows, openShifts, openSpots: openShifts.reduce((n, d) => n + d.shifts.reduce((m, c) => m + c.open, 0), 0) };
}
