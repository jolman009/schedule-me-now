import { DateTime } from 'luxon';
import * as core from '@shift/core';
import type { DaySegment } from '@shift/core';

/**
 * The signed-in business's time zone. Every date and time on screen is shown in it,
 * whatever zone the browser is in. Set once after sign-in (see auth.tsx).
 */
let businessTz = core.SITE_TZ;
export const getTz = () => businessTz;
export function setBusinessTz(tz: string) {
  businessTz = tz || core.SITE_TZ;
}

/** ISO weekday the business's week starts on (1 = Monday … 7 = Sunday). Set after sign-in. */
let businessWeekStart = 7;
export const getWeekStart = () => businessWeekStart;
export function setBusinessWeekStart(day: number | undefined) {
  businessWeekStart = day && day >= 1 && day <= 7 ? day : 7;
}
/** ISO weekdays (1–7) in the business's week order, e.g. [7, 1, 2, 3, 4, 5, 6] for Sunday weeks. */
export const weekdayOrder = () => Array.from({ length: 7 }, (_, i) => ((businessWeekStart - 1 + i) % 7) + 1);

// Shared helpers, always in the business's time zone. Import these from '../time',
// not straight from '@shift/core' (which would default to America/Chicago).
export const fmtRange = (start: Date | number, end: Date | number) => core.fmtRange(start, end, businessTz);
/** Hours in a few characters, e.g. "1–5p". */
export const compactRange = (start: number, end: number) => core.compactRange(start, end, businessTz);
export const addDays = (localDate: string, days: number) => core.addDays(localDate, days, businessTz);
/** First day (YYYY-MM-DD) of the business week containing `d`. */
export const weekStartOf = (d: Date | number | string) => core.weekStartOf(d, businessTz, businessWeekStart);
export const localWallToUtc = (localDate: string, minutes: number) => core.localWallToUtc(localDate, minutes, businessTz);
export const splitByLocalDay = (start: Date | number, end: Date | number): DaySegment[] =>
  core.splitByLocalDay(start, end, businessTz);
export const dstDayLabel = (localDate: string) => core.dstDayLabel(localDate, businessTz);

/** UTC ISO -> value for <input type="datetime-local">, in business time (not the browser's zone). */
export function toInputValue(iso: string | null | undefined): string {
  if (!iso) return '';
  return DateTime.fromISO(iso, { zone: businessTz }).toFormat("yyyy-LL-dd'T'HH:mm");
}

/** <input type="datetime-local"> value (business time) -> UTC ISO. */
export function fromInputValue(v: string): string | null {
  if (!v) return null;
  const dt = DateTime.fromISO(v, { zone: businessTz });
  return dt.isValid ? dt.toUTC().toISO() : null;
}

/** A luxon DateTime in business time. */
export const inTz = (iso: string | number) =>
  (typeof iso === 'number' ? DateTime.fromMillis(iso) : DateTime.fromISO(iso)).setZone(businessTz);
/** A local date (YYYY-MM-DD) as a luxon DateTime at midnight, business time. */
export const localDay = (localDate: string) => DateTime.fromISO(localDate, { zone: businessTz });

export const fmt = (iso: string | number, pattern = 'ccc LLL d, h:mm a') => inTz(iso).toFormat(pattern);

export const fmtTime = (iso: string | number) => fmt(iso, 'h:mm a');

export const todayLocal = () => DateTime.now().setZone(businessTz).toISODate()!;

export const currentWeekStart = () => weekStartOf(new Date());

/**
 * Coverage window for a week: first day 12am → 8am on the first day of next week
 * (all visible days + the last day's full overnight shift).
 */
export function scheduleWeekRange(firstDay: string) {
  return {
    from: localWallToUtc(firstDay, 0).toISOString(),
    to: localWallToUtc(addDays(firstDay, 7), 8 * 60).toISOString(),
  };
}

/** The calendar week (first day 00:00 → same day next week 00:00) for loading what to draw. */
export function calendarWeekRange(firstDay: string) {
  return {
    from: localWallToUtc(firstDay, 0).toISOString(),
    to: localWallToUtc(addDays(firstDay, 7), 0).toISOString(),
  };
}

export const hours = (mins: number) => {
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  return m ? `${h}h ${m}m` : `${h}h`;
};
