import { DateTime } from 'luxon';
import { AssignmentTimes, effectiveInterval, isActive, paidMinutes } from './assignments';
import { splitByLocalDay } from './display';
import { HOUR, MINUTE, SITE_TZ, toLocal, toMs, weekStartOf } from './time';

/** Overtime and holiday hours are paid at time and a half. */
export const PREMIUM_MULTIPLIER = 1.5;

/** A worker's hourly wage from a local date (YYYY-MM-DD) on, until the next rate. */
export interface WageRate {
  workerId: string;
  /** Hourly wage in cents. */
  cents: number;
  effectiveFrom: string;
}

export interface Holiday {
  date: string; // YYYY-MM-DD, local
  name: string;
}

export interface PayOptions {
  rates: WageRate[];
  /** Local dates that are paid holidays. */
  holidays: Iterable<string>;
  /** Weekly hours after which pay is overtime (the business's overtime rule). */
  overtimeWeeklyHours: number;
  tz?: string;
  weekStartsOn?: number;
}

export interface AssignmentPay {
  assignmentId: string;
  shiftId: string;
  workerId: string;
  /** Hourly wage in effect on the shift's day, in cents (null = no wage set). */
  rateCents: number | null;
  /** Paid hours (time on site minus the unpaid break). */
  hours: number;
  /** Paid at the normal rate. */
  regularHours: number;
  /** Paid at time and a half: every holiday hour plus overtime hours that aren't holiday hours. */
  premiumHours: number;
  overtimeHours: number;
  holidayHours: number;
  /** Earnings in cents (null when the worker has no wage set). */
  cents: number | null;
  /** Part of `cents` paid at the hourly wage / at time and a half. */
  regularCents: number | null;
  premiumCents: number | null;
  /** Paid hours the worker had this week before / after this shift. */
  weekHoursBefore: number;
  weekHoursAfter: number;
  /**
   * The moment (epoch ms) during this shift when the worker reached the weekly overtime
   * threshold (e.g. 40h); every paid hour after it is overtime. Null if it wasn't reached during this shift.
   */
  thresholdReachedAt: number | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The wage in effect for a worker on a local date: the latest rate that started on or before it. */
export function rateOn(rates: WageRate[], workerId: string, localDate: string): number | null {
  let best: WageRate | null = null;
  for (const r of rates) {
    if (r.workerId !== workerId || r.effectiveFrom > localDate) continue;
    if (!best || r.effectiveFrom > best.effectiveFrom) best = r;
  }
  return best ? best.cents : null;
}

/**
 * Earnings for each assignment.
 *
 * - Weeks follow the business's week start; a shift belongs to the week it officially starts in
 *   (the same rule as weekly hours).
 * - Within a worker's week, hours are counted in time order: the hours that take them past the
 *   overtime threshold, and every hour after, are overtime.
 * - Hours on a holiday's local date (an overnight shift is split at midnight) are holiday hours.
 *   They still count toward the weekly threshold.
 * - An hour that is both holiday and overtime is paid once at time and a half (no stacking).
 * - The unpaid break is spread evenly over the shift.
 * - Pass every assignment in the weeks you care about: overtime depends on the whole week.
 */
export function computePay(assignments: AssignmentTimes[], opts: PayOptions): Map<string, AssignmentPay> {
  const tz = opts.tz ?? SITE_TZ;
  const startsOn = opts.weekStartsOn ?? 1;
  const holidays = new Set(opts.holidays);
  const out = new Map<string, AssignmentPay>();

  const groups = new Map<string, AssignmentTimes[]>();
  for (const a of assignments.filter(isActive)) {
    const key = `${a.workerId}|${weekStartOf(a.officialStart, tz, startsOn)}`;
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }

  for (const list of groups.values()) {
    list.sort((x, y) => effectiveInterval(x).start - effectiveInterval(y).start || toMs(x.officialStart) - toMs(y.officialStart));
    let worked = 0;
    for (const a of list) {
      const iv = effectiveInterval(a);
      const onSiteMinutes = (iv.end - iv.start) / MINUTE;
      const paidShare = onSiteMinutes > 0 ? paidMinutes(a) / onSiteMinutes : 0;
      let hours = 0;
      let overtime = 0;
      let holiday = 0;
      let premium = 0;
      const before = worked;
      let reachedAt: number | null = null;
      let cursor = iv.start;
      for (const piece of splitByLocalDay(iv.start, iv.end, tz)) {
        const pieceMs = piece.realMinutes * MINUTE;
        const h = (pieceMs / HOUR) * paidShare;
        const T = opts.overtimeWeeklyHours;
        if (h > 0 && worked < T && worked + h >= T) reachedAt = Math.round(cursor + ((T - worked) / h) * pieceMs);
        cursor += pieceMs;
        const ot = Math.max(0, worked + h - Math.max(worked, opts.overtimeWeeklyHours));
        const isHoliday = holidays.has(piece.localDate);
        hours += h;
        overtime += ot;
        if (isHoliday) holiday += h;
        premium += isHoliday ? h : ot;
        worked += h;
      }
      const localDate = toLocal(a.officialStart, tz).toISODate()!;
      const rate = rateOn(opts.rates, a.workerId, localDate);
      const regular = hours - premium;
      out.set(a.id, {
        assignmentId: a.id,
        shiftId: a.shiftId,
        workerId: a.workerId,
        rateCents: rate,
        hours: round2(hours),
        regularHours: round2(regular),
        premiumHours: round2(premium),
        overtimeHours: round2(overtime),
        holidayHours: round2(holiday),
        cents: rate == null ? null : Math.round(rate * regular) + Math.round(rate * PREMIUM_MULTIPLIER * premium),
        regularCents: rate == null ? null : Math.round(rate * regular),
        premiumCents: rate == null ? null : Math.round(rate * PREMIUM_MULTIPLIER * premium),
        weekHoursBefore: round2(before),
        weekHoursAfter: round2(worked),
        thresholdReachedAt: reachedAt,
      });
    }
  }
  return out;
}

/** "$1,234.50" from cents. */
export function formatMoney(cents: number): string {
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

// ---------- US federal holidays ----------
const nthWeekday = (year: number, month: number, weekday: number, n: number) => {
  const first = DateTime.utc(year, month, 1);
  return first.plus({ days: ((weekday - first.weekday + 7) % 7) + (n - 1) * 7 });
};
const lastWeekday = (year: number, month: number, weekday: number) => {
  const last = DateTime.utc(year, month, 1).endOf('month').startOf('day');
  return last.minus({ days: (last.weekday - weekday + 7) % 7 });
};
const iso = (d: DateTime) => d.toISODate()!;

/**
 * The 11 US federal holidays for a year, on their actual dates (not the weekday a
 * government office observes them on), because a 24/7 business works the real day.
 */
export function usFederalHolidays(year: number): Holiday[] {
  return [
    { date: `${year}-01-01`, name: "New Year's Day" },
    { date: iso(nthWeekday(year, 1, 1, 3)), name: 'Martin Luther King Jr. Day' },
    { date: iso(nthWeekday(year, 2, 1, 3)), name: "Presidents' Day" },
    { date: iso(lastWeekday(year, 5, 1)), name: 'Memorial Day' },
    { date: `${year}-06-19`, name: 'Juneteenth' },
    { date: `${year}-07-04`, name: 'Independence Day' },
    { date: iso(nthWeekday(year, 9, 1, 1)), name: 'Labor Day' },
    { date: iso(nthWeekday(year, 10, 1, 2)), name: 'Columbus Day' },
    { date: `${year}-11-11`, name: 'Veterans Day' },
    { date: iso(nthWeekday(year, 11, 4, 4)), name: 'Thanksgiving Day' },
    { date: `${year}-12-25`, name: 'Christmas Day' },
  ];
}
