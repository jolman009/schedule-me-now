import { DateTime } from 'luxon';

/** The site's time zone. Everything is stored in UTC and displayed in this zone. */
export const SITE_TZ = 'America/Chicago';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const MINUTES_PER_DAY = 1440;
export const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY; // 10080 nominal minutes

/** "08:30" -> 510. Accepts "24:00" (=1440) for end-of-day availability windows. */
export function parseHHMM(value: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) throw new Error(`Invalid time "${value}" (expected HH:mm)`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) throw new Error(`Invalid time "${value}"`);
  return h * 60 + min;
}

export function formatHHMM(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Convert a local wall-clock date + minutes-after-midnight into a UTC Date. */
export function localWallToUtc(localDate: string, minutesAfterMidnight: number, tz = SITE_TZ): Date {
  const day = DateTime.fromISO(localDate, { zone: tz }).startOf('day');
  if (!day.isValid) throw new Error(`Invalid date "${localDate}"`);
  // fromObject can't express hour >= 24, so handle overflow via a calendar-day add.
  if (minutesAfterMidnight >= MINUTES_PER_DAY) {
    const extraDays = Math.floor(minutesAfterMidnight / MINUTES_PER_DAY);
    return localWallToUtc(day.plus({ days: extraDays }).toISODate()!, minutesAfterMidnight % MINUTES_PER_DAY, tz);
  }
  // Build from components so DST-day lengths don't matter.
  const dt = DateTime.fromObject(
    {
      year: day.year,
      month: day.month,
      day: day.day,
      hour: Math.floor(minutesAfterMidnight / 60),
      minute: minutesAfterMidnight % 60,
    },
    { zone: tz },
  );
  return dt.toUTC().toJSDate();
}

/**
 * Add a *wall-clock* duration to a local start. "8pm + 12h" always lands on 8am local,
 * even across a DST change, so the real elapsed time may be 11h or 13h.
 * This is what keeps the shift chain gap-free on DST weekends.
 */
export function addWallMinutes(startUtc: Date, minutes: number, tz = SITE_TZ): Date {
  const local = DateTime.fromJSDate(startUtc, { zone: tz });
  const naive = local.setZone('UTC', { keepLocalTime: true }).plus({ minutes });
  return naive.setZone(tz, { keepLocalTime: true }).toUTC().toJSDate();
}

export function toLocal(d: Date | number, tz = SITE_TZ): DateTime {
  return DateTime.fromMillis(typeof d === 'number' ? d : d.getTime(), { zone: tz });
}

/** ISO date (YYYY-MM-DD) of the local calendar day an instant falls on. */
export function localDateOf(d: Date | number, tz = SITE_TZ): string {
  return toLocal(d, tz).toISODate()!;
}

/** ISO weekday a business's week starts on: 1 = Monday … 7 = Sunday. */
export type WeekStartDay = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/**
 * ISO date of the first day of the local week containing `d`, for a week that starts
 * on `startsOn` (ISO weekday: 1 = Monday, 7 = Sunday).
 */
export function weekStartOf(d: Date | number | string, tz = SITE_TZ, startsOn: number = 1): string {
  const dt =
    typeof d === 'string' ? DateTime.fromISO(d, { zone: tz }) : toLocal(d, tz);
  return dt.startOf('day').minus({ days: (dt.weekday - startsOn + 7) % 7 }).toISODate()!;
}

/** ISO date of the Monday that starts the local calendar week containing `d`. */
export function weekStartMonday(d: Date | number | string, tz = SITE_TZ): string {
  return weekStartOf(d, tz, 1);
}

export function addDays(localDate: string, days: number, tz = SITE_TZ): string {
  return DateTime.fromISO(localDate, { zone: tz }).plus({ days }).toISODate()!;
}

/** Real (elapsed) length of a local calendar day in minutes: 1380, 1440 or 1500. */
export function localDayLengthMinutes(localDate: string, tz = SITE_TZ): number {
  const start = localWallToUtc(localDate, 0, tz).getTime();
  const end = localWallToUtc(addDays(localDate, 1, tz), 0, tz).getTime();
  return (end - start) / MINUTE;
}

/** Human-friendly local format, e.g. "Mon Mar 9, 8:00 PM". */
export function fmtLocal(d: Date | number, tz = SITE_TZ, withDate = true): string {
  const dt = toLocal(d, tz);
  return withDate ? dt.toFormat('ccc LLL d, h:mm a') : dt.toFormat('h:mm a');
}

/** Range formatter that makes overnight spans explicit: "Sat 8:00 PM → Sun 8:00 AM". */
export function fmtRange(start: Date | number, end: Date | number, tz = SITE_TZ): string {
  const s = toLocal(start, tz);
  const e = toLocal(end, tz);
  const sameDay = s.toISODate() === e.toISODate();
  return sameDay
    ? `${s.toFormat('ccc LLL d, h:mm a')} – ${e.toFormat('h:mm a')}`
    : `${s.toFormat('ccc LLL d, h:mm a')} → ${e.toFormat('ccc LLL d, h:mm a')}`;
}

export function minutesBetween(a: Date | number, b: Date | number): number {
  const av = typeof a === 'number' ? a : a.getTime();
  const bv = typeof b === 'number' ? b : b.getTime();
  return Math.round((bv - av) / MINUTE);
}

export function toMs(d: Date | number | string): number {
  if (typeof d === 'number') return d;
  if (typeof d === 'string') return new Date(d).getTime();
  return d.getTime();
}
