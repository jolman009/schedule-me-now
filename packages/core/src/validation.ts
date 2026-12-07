import { DateTime } from 'luxon';
import { AssignmentTimes, effectiveInterval, isActive, paidMinutes } from './assignments';
import { mergeAdjacent, subtractIntervals } from './coverage';
import {
  HOUR,
  MINUTES_PER_DAY,
  MINUTES_PER_WEEK,
  SITE_TZ,
  fmtRange,
  localWallToUtc,
  addDays,
  parseHHMM,
  toLocal,
  toMs,
  weekStartOf,
} from './time';

export type Severity = 'error' | 'warning';

export interface RulesConfig {
  noDoubleBooking: boolean;
  minRestHours: number;
  minRestSeverity: Severity;
  overtimeWeeklyHours: number;
  maxConsecutiveNights: number;
  consecutiveNightsSeverity: Severity;
  enforceAvailability: boolean;
  /** 'block' refuses edits that create a gap; 'warn' requires explicit confirmation. */
  gapPolicy: 'warn' | 'block';
  /**
   * ISO weekday the business's week starts on (1 = Monday, 7 = Sunday): the 7-day
   * window used for weekly hours and overtime. Comes from the business settings.
   */
  weekStartsOn?: number;
}

export const DEFAULT_RULES: RulesConfig = {
  noDoubleBooking: true,
  minRestHours: 8,
  minRestSeverity: 'error',
  overtimeWeeklyHours: 40,
  maxConsecutiveNights: 5,
  consecutiveNightsSeverity: 'warning',
  enforceAvailability: true,
  gapPolicy: 'warn',
};

export interface AvailabilityWindow {
  dayOfWeek: number; // ISO 1-7
  startTime: string; // HH:mm
  endTime: string; // HH:mm; "24:00" = end of day; end <= start means it runs past midnight
}

export interface WorkerProfile {
  id: string;
  name: string;
  maxWeeklyHours: number;
  active?: boolean;
  availability: AvailabilityWindow[];
  timeOff: { start: number | Date; end: number | Date; reason?: string | null }[];
}

export type IssueCode =
  | 'DOUBLE_BOOKED'
  | 'TIME_OFF'
  | 'UNAVAILABLE'
  | 'MIN_REST'
  | 'OVERTIME'
  | 'MAX_HOURS'
  | 'CONSECUTIVE_NIGHTS'
  | 'INACTIVE'
  | 'ALREADY_ASSIGNED'
  | 'OVERSTAFFED';

export interface Issue {
  code: IssueCode;
  severity: Severity;
  message: string;
}

export interface CandidateShift {
  id: string;
  start: number | Date; // official
  end: number | Date; // official
}

export interface ValidateInput {
  worker: WorkerProfile;
  shift: CandidateShift;
  actualStart?: number | Date | null;
  actualEnd?: number | Date | null;
  /** ALL of this worker's assignments (other shifts). The one being edited is excluded by shift id. */
  workerAssignments: AssignmentTimes[];
  rules?: RulesConfig;
  tz?: string;
}

/** Weekly window used for hours/overtime: first day 00:00 to the same day next week, local time. */
export function payWeekWindow(at: number | Date, tz = SITE_TZ, startsOn: number = 1): { start: number; end: number } {
  const first = weekStartOf(at, tz, startsOn);
  return {
    start: localWallToUtc(first, 0, tz).getTime(),
    end: localWallToUtc(addDays(first, 7, tz), 0, tz).getTime(),
  };
}

/**
 * Paid hours (real elapsed, actual times, minus unpaid breaks) worked in the pay week.
 * Hours count toward the week they are worked in: a shift that crosses midnight into a new
 * week (e.g. Sat 8pm–Sun 8am when weeks start on Sunday) is split there, with the unpaid
 * break spread evenly over the shift.
 */
export function weeklyHours(assignments: AssignmentTimes[], at: number | Date, tz = SITE_TZ, startsOn: number = 1): number {
  const w = payWeekWindow(at, tz, startsOn);
  return (
    assignments.filter(isActive).reduce((sum, a) => {
      const iv = effectiveInterval(a);
      const onSite = iv.end - iv.start;
      if (onSite <= 0) return sum;
      const inWeek = Math.max(0, Math.min(iv.end, w.end) - Math.max(iv.start, w.start));
      return sum + (paidMinutes(a) * inWeek) / onSite;
    }, 0) / 60
  );
}

/**
 * Local dates of the "nights" a shift works. A night is the 00:00–05:00 local
 * window; it's keyed by the calendar date it falls on (so Sat 8pm → Sun 8am is Sunday's night).
 */
export function nightDates(start: number | Date, end: number | Date, tz = SITE_TZ): string[] {
  const s = toMs(start);
  const e = toMs(end);
  const out: string[] = [];
  let day = toLocal(s, tz).startOf('day');
  while (day.toMillis() < e) {
    const ns = day.toMillis();
    const ne = day.plus({ hours: 5 }).toMillis();
    if (Math.min(e, ne) > Math.max(s, ns)) out.push(day.toISODate()!);
    day = day.plus({ days: 1 }).startOf('day');
  }
  return out;
}

export function isNightShift(start: number | Date, end: number | Date, tz = SITE_TZ): boolean {
  return nightDates(start, end, tz).length > 0;
}

/** Longest run of consecutive dates that includes any of `focus`. */
export function consecutiveRun(dates: string[], focus: string[]): number {
  const set = new Set(dates);
  let best = 0;
  for (const f of focus) {
    if (!set.has(f)) continue;
    let len = 1;
    let d = DateTime.fromISO(f);
    while (set.has(d.minus({ days: 1 }).toISODate()!)) {
      len++;
      d = d.minus({ days: 1 });
    }
    d = DateTime.fromISO(f);
    while (set.has(d.plus({ days: 1 }).toISODate()!)) {
      len++;
      d = d.plus({ days: 1 });
    }
    best = Math.max(best, len);
  }
  return best;
}

/** Minute-of-week span for a real interval, using LOCAL wall-clock positions. */
function wallMinuteOfWeekSpan(start: number, end: number, tz: string): { start: number; end: number } {
  const s = toLocal(start, tz);
  const e = toLocal(end, tz);
  const startMow = (s.weekday - 1) * MINUTES_PER_DAY + s.hour * 60 + s.minute;
  const wallLen = Math.round(
    (e.setZone('UTC', { keepLocalTime: true }).toMillis() - s.setZone('UTC', { keepLocalTime: true }).toMillis()) / 60000,
  );
  return { start: startMow, end: startMow + wallLen };
}

/** Is [start,end) fully inside the worker's weekly availability windows? No windows = always available. */
export function isWithinAvailability(
  windows: AvailabilityWindow[],
  start: number | Date,
  end: number | Date,
  tz = SITE_TZ,
): boolean {
  if (!windows.length) return true;
  const span = wallMinuteOfWeekSpan(toMs(start), toMs(end), tz);
  const expanded: { start: number; end: number }[] = [];
  for (const w of windows) {
    const ws = (w.dayOfWeek - 1) * MINUTES_PER_DAY + parseHHMM(w.startTime);
    let len = parseHHMM(w.endTime) - parseHHMM(w.startTime);
    if (len <= 0) len += MINUTES_PER_DAY; // runs past midnight
    for (const offset of [-MINUTES_PER_WEEK, 0, MINUTES_PER_WEEK]) {
      expanded.push({ start: ws + offset, end: ws + len + offset });
    }
  }
  const remaining = subtractIntervals([span], mergeAdjacent(expanded));
  return remaining.every((r) => r.end - r.start <= 0);
}

/**
 * Planning rules describe what *should* happen. When recording who actually worked a
 * shift that has already ended they only warn; a duplicate, an inactive worker or a
 * clash with another shift still block.
 */
const PLANNING_RULES: ReadonlySet<IssueCode> = new Set<IssueCode>(['TIME_OFF', 'UNAVAILABLE', 'MIN_REST', 'OVERTIME', 'MAX_HOURS', 'CONSECUTIVE_NIGHTS']);
export function relaxForEndedShift(issues: Issue[]): Issue[] {
  return issues.map((i) => (i.severity === 'error' && PLANNING_RULES.has(i.code) ? { ...i, severity: 'warning' as const } : i));
}

/** Validate putting `worker` on `shift`. Errors block; warnings are shown but allowed. */
export function validateAssignment(input: ValidateInput): Issue[] {
  const rules = input.rules ?? DEFAULT_RULES;
  const tz = input.tz ?? SITE_TZ;
  const { worker, shift } = input;
  const issues: Issue[] = [];

  const candidate: AssignmentTimes = {
    id: '__candidate__',
    shiftId: shift.id,
    workerId: worker.id,
    officialStart: shift.start,
    officialEnd: shift.end,
    actualStart: input.actualStart ?? null,
    actualEnd: input.actualEnd ?? null,
  };
  const cand = effectiveInterval(candidate);
  const others = input.workerAssignments.filter(
    (a) => isActive(a) && a.workerId === worker.id && a.shiftId !== shift.id,
  );
  const alreadyOnShift = input.workerAssignments.some(
    (a) => isActive(a) && a.workerId === worker.id && a.shiftId === shift.id,
  );

  if (worker.active === false) {
    issues.push({ code: 'INACTIVE', severity: 'error', message: `${worker.name} is inactive` });
  }
  if (alreadyOnShift) {
    issues.push({ code: 'ALREADY_ASSIGNED', severity: 'error', message: `${worker.name} is already on this shift` });
  }

  // Time off
  for (const t of worker.timeOff) {
    if (toMs(t.start) < cand.end && toMs(t.end) > cand.start) {
      issues.push({
        code: 'TIME_OFF',
        severity: 'error',
        message: `Time off ${fmtRange(t.start, t.end, tz)}${t.reason ? ` (${t.reason})` : ''}`,
      });
    }
  }

  // Availability (official times – an early start is a voluntary extra)
  if (rules.enforceAvailability && !isWithinAvailability(worker.availability, shift.start, shift.end, tz)) {
    issues.push({ code: 'UNAVAILABLE', severity: 'error', message: `Outside ${worker.name}'s availability` });
  }

  // Double booking & rest
  for (const o of others) {
    const oi = effectiveInterval(o);
    if (oi.start < cand.end && oi.end > cand.start) {
      if (rules.noDoubleBooking) {
        issues.push({
          code: 'DOUBLE_BOOKED',
          severity: 'error',
          message: `Double-booked: already working ${fmtRange(oi.start, oi.end, tz)}`,
        });
      }
      continue;
    }
    const rest = oi.end <= cand.start ? cand.start - oi.end : oi.start - cand.end;
    if (rest < rules.minRestHours * HOUR) {
      issues.push({
        code: 'MIN_REST',
        severity: rules.minRestSeverity,
        message: `Only ${(rest / HOUR).toFixed(1)}h rest next to ${fmtRange(oi.start, oi.end, tz)} (min ${rules.minRestHours}h)`,
      });
    }
  }

  // Weekly hours
  // A shift that crosses into a new week adds hours to both weeks: check the busier one.
  const hours = Math.max(
    weeklyHours([...others, candidate], cand.start, tz, rules.weekStartsOn),
    weeklyHours([...others, candidate], cand.end - 1, tz, rules.weekStartsOn),
  );
  if (hours > rules.overtimeWeeklyHours) {
    issues.push({
      code: 'OVERTIME',
      severity: 'warning',
      message: `Overtime: ${hours.toFixed(1)}h this week (over ${rules.overtimeWeeklyHours}h)`,
    });
  }
  if (hours > worker.maxWeeklyHours) {
    issues.push({
      code: 'MAX_HOURS',
      severity: 'warning',
      message: `Exceeds ${worker.name}'s max of ${worker.maxWeeklyHours}h (${hours.toFixed(1)}h)`,
    });
  }

  // Consecutive nights
  const candNights = nightDates(cand.start, cand.end, tz);
  if (candNights.length) {
    const all = [...candNights, ...others.flatMap((o) => {
      const oi = effectiveInterval(o);
      return nightDates(oi.start, oi.end, tz);
    })];
    const run = consecutiveRun(all, candNights);
    if (run > rules.maxConsecutiveNights) {
      issues.push({
        code: 'CONSECUTIVE_NIGHTS',
        severity: rules.consecutiveNightsSeverity,
        message: `${run} consecutive nights (max ${rules.maxConsecutiveNights})`,
      });
    }
  }

  return issues;
}

export const hasErrors = (issues: Issue[]) => issues.some((i) => i.severity === 'error');
