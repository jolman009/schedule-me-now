import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SHIFT_TEMPLATES,
  generateWeek,
  payWeekWindow,
  weekStartOf,
  weekStartMonday,
  weeklyHours,
  localWallToUtc,
  HOUR,
} from '../src';

const TZ = 'America/Chicago';

describe('weeks that start on a day other than Monday', () => {
  it('finds the first day of the week for any start day', () => {
    // Wednesday 2026-12-02
    expect(weekStartOf('2026-12-02', TZ, 1)).toBe('2026-11-30'); // Monday
    expect(weekStartOf('2026-12-02', TZ, 7)).toBe('2026-11-29'); // Sunday
    expect(weekStartOf('2026-12-02', TZ, 6)).toBe('2026-11-28'); // Saturday
    // A Sunday is the FIRST day of a Sunday week, but the LAST day of a Monday week.
    expect(weekStartOf('2026-11-29', TZ, 7)).toBe('2026-11-29');
    expect(weekStartOf('2026-11-29', TZ, 1)).toBe('2026-11-23');
    expect(weekStartMonday('2026-11-29', TZ)).toBe('2026-11-23');
  });

  it('generates Sunday through Saturday, still covering all 168 hours', () => {
    const shifts = generateWeek(DEFAULT_SHIFT_TEMPLATES, '2026-11-29', TZ, 7);
    const dates = [...new Set(shifts.map((s) => s.localDate))].sort();
    expect(dates[0]).toBe('2026-11-29');
    expect(dates[dates.length - 1]).toBe('2026-12-05');
    expect(dates).toHaveLength(7);
    expect(shifts.reduce((s, x) => s + x.durationMinutes, 0)).toBe(168 * 60);
    // The same template set as a Monday week, just a different first day.
    expect(shifts).toHaveLength(generateWeek(DEFAULT_SHIFT_TEMPLATES, '2026-11-30', TZ, 1).length);
    expect(() => generateWeek(DEFAULT_SHIFT_TEMPLATES, '2026-11-30', TZ, 7)).toThrow(/ISO weekday 7/);
  });

  it('counts weekly hours and overtime over the business week', () => {
    const w = payWeekWindow(localWallToUtc('2026-12-02', 12 * 60, TZ), TZ, 7);
    expect(new Date(w.start).toISOString()).toBe(localWallToUtc('2026-11-29', 0, TZ).toISOString());
    expect((w.end - w.start) / HOUR).toBe(168);

    // A Sunday shift belongs to the NEW week when weeks start on Sunday.
    const sunday = {
      id: 'a1', shiftId: 's1', workerId: 'w', status: 'ASSIGNED' as const,
      officialStart: localWallToUtc('2026-11-29', 8 * 60, TZ), officialEnd: localWallToUtc('2026-11-29', 20 * 60, TZ),
    };
    const wednesday = localWallToUtc('2026-12-02', 12 * 60, TZ);
    expect(weeklyHours([sunday], wednesday, TZ, 7)).toBe(12);
    expect(weeklyHours([sunday], wednesday, TZ, 1)).toBe(0);
  });

  it('splits a Saturday-night shift at midnight when the new week starts on Sunday', () => {
    const satNight = {
      id: 'a2', shiftId: 's2', workerId: 'w', status: 'ASSIGNED' as const,
      officialStart: localWallToUtc('2026-11-28', 20 * 60, TZ), officialEnd: localWallToUtc('2026-11-29', 8 * 60, TZ),
    };
    expect(weeklyHours([satNight], localWallToUtc('2026-11-25', 12 * 60, TZ), TZ, 7)).toBe(4); // Sat 8pm–12am
    expect(weeklyHours([satNight], localWallToUtc('2026-12-02', 12 * 60, TZ), TZ, 7)).toBe(8); // Sun 12am–8am
    // A break is shared out: 60 min over 12h on site = 20 min in the old week, 40 in the new.
    expect(weeklyHours([{ ...satNight, breakMinutes: 60 }], localWallToUtc('2026-11-25', 12 * 60, TZ), TZ, 7)).toBeCloseTo(4 - 1 / 3);
  });
});
