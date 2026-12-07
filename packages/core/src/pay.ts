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

/** Pay figures for one stretch of time. */
export interface PayFigures {
  /** Hourly wage in effect (the first day of the stretch), in cents (null = no wage set). */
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
  /** Paid hours the worker had in the week before / after this stretch. */
  weekHoursBefore: number;
  weekHoursAfter: number;
  /**
   * The moment (epoch ms) when the worker reached the weekly overtime threshold (e.g. 40h);
   * every paid hour after it is overtime. Null if it wasn't reached during this stretch.
   */
  thresholdReachedAt: number | null;
}

/**
 * The part of a shift that falls in one pay week. Most shifts have one part; an overnight
 * shift that crosses the start of a new week (e.g. Sat 8pm → Sun 8am when weeks start on
 * Sunday) has two: its hours before midnight count toward the old week, the rest toward the new one.
 */
export interface PayPart extends PayFigures {
  /** First day of the pay week (YYYY-MM-DD). */
  week: string;
  /** On-site time in this week (epoch ms). */
  start: number;
  end: number;
}

/** Earnings for a whole shift: the totals of its parts. Week figures are from the week it starts in. */
export interface AssignmentPay extends PayFigures {
  assignmentId: string;
  shiftId: string;
  workerId: string;
  parts: PayPart[];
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
 * - Weeks follow the business's week start and run from midnight to midnight. Hours count
 *   toward the week they are worked in: an overnight shift that crosses into a new week is
 *   split at midnight (Sat 8pm–Sun 8am: 4h in the old week, 8h in the new one).
 * - Within a worker's week, hours are counted in time order: the hours that take them past the
 *   overtime threshold, and every hour after, are overtime.
 * - Hours on a holiday's local date (an overnight shift is split at midnight) are holiday hours.
 *   They still count toward the weekly threshold.
 * - An hour that is both holiday and overtime is paid once at time and a half (no stacking).
 * - The unpaid break is spread evenly over the shift.
 * - Each day's hours are paid at the wage in effect that day.
 * - Pass every assignment in the weeks you care about: overtime depends on the whole week.
 */
export function computePay(assignments: AssignmentTimes[], opts: PayOptions): Map<string, AssignmentPay> {
  const tz = opts.tz ?? SITE_TZ;
  const startsOn = opts.weekStartsOn ?? 1;
  const holidays = new Set(opts.holidays);
  const T = opts.overtimeWeeklyHours;

  // Cut every shift into one piece per local day, and group the pieces by worker and week.
  interface Piece { a: AssignmentTimes; start: number; ms: number; localDate: string; week: string; paidShare: number }
  const groups = new Map<string, Piece[]>();
  for (const a of assignments.filter(isActive)) {
    const iv = effectiveInterval(a);
    const onSiteMinutes = (iv.end - iv.start) / MINUTE;
    const paidShare = onSiteMinutes > 0 ? paidMinutes(a) / onSiteMinutes : 0;
    let cursor = iv.start;
    for (const seg of splitByLocalDay(iv.start, iv.end, tz)) {
      const ms = seg.realMinutes * MINUTE;
      const week = weekStartOf(seg.localDate, tz, startsOn);
      const key = `${a.workerId}|${week}`;
      groups.set(key, [...(groups.get(key) ?? []), { a, start: cursor, ms, localDate: seg.localDate, week, paidShare }]);
      cursor += ms;
    }
  }

  // Walk each worker's week in time order, adding each piece to its shift's part for that week.
  interface Acc {
    week: string; start: number; end: number; rate: number | null; noWage: boolean;
    hours: number; overtime: number; holiday: number; premium: number;
    regularCents: number; premiumCents: number; before: number; after: number; reachedAt: number | null;
  }
  const parts = new Map<string, Acc[]>(); // assignment id → its parts
  for (const list of groups.values()) {
    list.sort((x, y) => x.start - y.start || toMs(x.a.officialStart) - toMs(y.a.officialStart));
    let worked = 0;
    for (const piece of list) {
      const mine = parts.get(piece.a.id) ?? [];
      let acc = mine.find((p) => p.week === piece.week);
      const rate = rateOn(opts.rates, piece.a.workerId, piece.localDate);
      if (!acc) {
        acc = {
          week: piece.week, start: piece.start, end: piece.start, rate, noWage: false,
          hours: 0, overtime: 0, holiday: 0, premium: 0, regularCents: 0, premiumCents: 0,
          before: worked, after: worked, reachedAt: null,
        };
        mine.push(acc);
        parts.set(piece.a.id, mine);
      }
      const h = (piece.ms / HOUR) * piece.paidShare;
      if (h > 0 && worked < T && worked + h >= T) acc.reachedAt = Math.round(piece.start + ((T - worked) / h) * piece.ms);
      const ot = Math.max(0, worked + h - Math.max(worked, T));
      const isHoliday = holidays.has(piece.localDate);
      const premium = isHoliday ? h : ot;
      acc.hours += h;
      acc.overtime += ot;
      if (isHoliday) acc.holiday += h;
      acc.premium += premium;
      if (rate == null) acc.noWage = true;
      else {
        acc.regularCents += rate * (h - premium);
        acc.premiumCents += rate * PREMIUM_MULTIPLIER * premium;
      }
      worked += h;
      acc.after = worked;
      acc.end = piece.start + piece.ms;
    }
  }

  const out = new Map<string, AssignmentPay>();
  for (const a of assignments.filter(isActive)) {
    const accs = (parts.get(a.id) ?? []).sort((x, y) => x.start - y.start);
    const list: PayPart[] = accs.map((p) => {
      const regularCents = p.noWage ? null : Math.round(p.regularCents);
      const premiumCents = p.noWage ? null : Math.round(p.premiumCents);
      return {
        week: p.week,
        start: p.start,
        end: p.end,
        rateCents: p.rate,
        hours: round2(p.hours),
        regularHours: round2(p.hours - p.premium),
        premiumHours: round2(p.premium),
        overtimeHours: round2(p.overtime),
        holidayHours: round2(p.holiday),
        cents: regularCents == null || premiumCents == null ? null : regularCents + premiumCents,
        regularCents,
        premiumCents,
        weekHoursBefore: round2(p.before),
        weekHoursAfter: round2(p.after),
        thresholdReachedAt: p.reachedAt,
      };
    });
    const sum = (f: (p: PayPart) => number) => round2(list.reduce((s, p) => s + f(p), 0));
    const money = (f: (p: PayPart) => number | null) => (list.some((p) => f(p) == null) ? null : list.reduce((s, p) => s + (f(p) ?? 0), 0));
    const first = list[0];
    out.set(a.id, {
      assignmentId: a.id,
      shiftId: a.shiftId,
      workerId: a.workerId,
      rateCents: first ? first.rateCents : rateOn(opts.rates, a.workerId, toLocal(a.officialStart, tz).toISODate()!),
      hours: sum((p) => p.hours),
      regularHours: sum((p) => p.regularHours),
      premiumHours: sum((p) => p.premiumHours),
      overtimeHours: sum((p) => p.overtimeHours),
      holidayHours: sum((p) => p.holidayHours),
      cents: money((p) => p.cents),
      regularCents: money((p) => p.regularCents),
      premiumCents: money((p) => p.premiumCents),
      weekHoursBefore: first?.weekHoursBefore ?? 0,
      weekHoursAfter: first?.weekHoursAfter ?? 0,
      thresholdReachedAt: list.find((p) => p.thresholdReachedAt != null)?.thresholdReachedAt ?? null,
      parts: list,
    });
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
