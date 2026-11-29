import { DEFAULT_SHIFT_TEMPLATES, ShiftInstance, generateWeek, localWallToUtc, SITE_TZ } from '../src';

export const NORMAL_MONDAY = '2026-01-05';
/** DST starts Sun 2026-03-08 02:00 (spring forward). */
export const SPRING_MONDAY = '2026-03-02';
/** DST ends Sun 2026-11-01 02:00 (fall back). */
export const FALL_MONDAY = '2026-10-26';

export const week = (monday: string) => generateWeek(DEFAULT_SHIFT_TEMPLATES, monday);

/** Treat each shift as fully staffed by one person. */
export const asIntervals = (shifts: ShiftInstance[]) =>
  shifts.map((s) => ({ id: s.templateId, start: s.startUtc, end: s.endUtc }));

export const local = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return localWallToUtc(date, h * 60 + m, SITE_TZ).getTime();
};

export const byId = (shifts: ShiftInstance[], id: string) => {
  const s = shifts.find((x) => x.templateId === id);
  if (!s) throw new Error(`no shift ${id}`);
  return s;
};
