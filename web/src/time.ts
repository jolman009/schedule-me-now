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

// Shared helpers, always in the business's time zone. Import these from '../time',
// not straight from '@shift/core' (which would default to America/Chicago).
export const fmtRange = (start: Date | number, end: Date | number) => core.fmtRange(start, end, businessTz);
export const addDays = (localDate: string, days: number) => core.addDays(localDate, days, businessTz);
export const weekStartMonday = (d: Date | number | string) => core.weekStartMonday(d, businessTz);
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

export const currentMonday = () => weekStartMonday(new Date());

/** Coverage window for a week: Monday 12am → next Monday 8am (all visible days + the full Sunday overnight). */
export function scheduleWeekRange(monday: string) {
  return {
    from: localWallToUtc(monday, 0).toISOString(),
    to: localWallToUtc(addDays(monday, 7), 8 * 60).toISOString(),
  };
}

/** The calendar week (Mon 00:00 → next Mon 00:00) for loading what to draw. */
export function calendarWeekRange(monday: string) {
  return {
    from: localWallToUtc(monday, 0).toISOString(),
    to: localWallToUtc(addDays(monday, 7), 0).toISOString(),
  };
}

export const hours = (mins: number) => {
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  return m ? `${h}h ${m}m` : `${h}h`;
};
