import { DateTime } from 'luxon';
import { SITE_TZ, weekStartMonday, addDays, localWallToUtc } from '@shift/core';

export { SITE_TZ };

/** UTC ISO -> value for <input type="datetime-local">, in site time (not the browser's zone). */
export function toInputValue(iso: string | null | undefined): string {
  if (!iso) return '';
  return DateTime.fromISO(iso, { zone: SITE_TZ }).toFormat("yyyy-LL-dd'T'HH:mm");
}

/** <input type="datetime-local"> value (site time) -> UTC ISO. */
export function fromInputValue(v: string): string | null {
  if (!v) return null;
  const dt = DateTime.fromISO(v, { zone: SITE_TZ });
  return dt.isValid ? dt.toUTC().toISO() : null;
}

export const fmt = (iso: string | number, pattern = 'ccc LLL d, h:mm a') =>
  (typeof iso === 'number' ? DateTime.fromMillis(iso) : DateTime.fromISO(iso)).setZone(SITE_TZ).toFormat(pattern);

export const fmtTime = (iso: string | number) => fmt(iso, 'h:mm a');

export const todayLocal = () => DateTime.now().setZone(SITE_TZ).toISODate()!;

export const currentMonday = () => weekStartMonday(new Date(), SITE_TZ);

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
