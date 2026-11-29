import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SHIFT_TEMPLATES,
  computeCoverage,
  validateTemplateChain,
  weekWindow,
  toLocal,
  fmtRange,
  splitByLocalDay,
  HOUR,
} from '../src';
import { NORMAL_MONDAY, asIntervals, byId, local, week } from './helpers';

describe('generated week', () => {
  it('covers all 168 hours with no overlaps and no gaps', () => {
    const shifts = week(NORMAL_MONDAY);
    const total = shifts.reduce((s, x) => s + x.durationMinutes, 0);
    expect(total).toBe(168 * 60);

    // Every shift ends exactly when the next begins.
    for (let i = 0; i < shifts.length - 1; i++) {
      expect(shifts[i].endUtc.getTime()).toBe(shifts[i + 1].startUtc.getTime());
    }

    const w = weekWindow(shifts)!;
    expect((w.end - w.start) / HOUR).toBe(168);
    const cov = computeCoverage(asIntervals(shifts), w.start, w.end);
    expect(cov.gaps).toEqual([]);
    expect(cov.overlaps).toEqual([]);
    expect(cov.coveragePct).toBe(100);
    expect(cov.fullyCovered).toBe(true);
  });

  it('template records form a valid continuous chain (including Sunday → Monday wrap)', () => {
    expect(validateTemplateChain(DEFAULT_SHIFT_TEMPLATES)).toEqual({ ok: true, problems: [] });
  });

  it('generates 19 shifts: 2 Mon, 3 each Tue–Fri, 3 Sat, 2 Sun', () => {
    const shifts = week(NORMAL_MONDAY);
    const perDay = shifts.reduce<Record<number, number>>((acc, s) => {
      const d = toLocal(s.startUtc).weekday;
      acc[d] = (acc[d] ?? 0) + 1;
      return acc;
    }, {});
    expect(perDay).toEqual({ 1: 2, 2: 3, 3: 3, 4: 3, 5: 3, 6: 3, 7: 2 });
  });

  it('does not generate a Sunday or Monday 12am–8am shift', () => {
    const shifts = week(NORMAL_MONDAY);
    const midnightStarts = shifts.filter((s) => {
      const l = toLocal(s.startUtc);
      return l.hour === 0 && l.minute === 0;
    });
    const days = midnightStarts.map((s) => toLocal(s.startUtc).weekday);
    expect(days).not.toContain(1); // Monday
    expect(days).not.toContain(7); // Sunday
    expect(days.sort()).toEqual([2, 3, 4, 5, 6]); // Tue–Sat only
  });

  it('detects a broken template chain', () => {
    const broken = DEFAULT_SHIFT_TEMPLATES.filter((t) => t.id !== 'sun-overnight');
    const res = validateTemplateChain(broken);
    expect(res.ok).toBe(false);
    expect(res.problems[0].message).toBe('Gap from Sunday 20:00 to Monday 08:00');

    const overlapping = DEFAULT_SHIFT_TEMPLATES.map((t) =>
      t.id === 'mon-day' ? { ...t, durationMinutes: 540 } : t,
    );
    expect(validateTemplateChain(overlapping).problems[0].kind).toBe('overlap');
  });
});

describe('gaps from removed shifts', () => {
  it('removing the Sunday 8pm shift shows a gap from Sunday 8pm to Monday 8am', () => {
    const shifts = week(NORMAL_MONDAY);
    const w = weekWindow(shifts)!;
    const remaining = shifts.filter((s) => s.templateId !== 'sun-overnight');
    const cov = computeCoverage(asIntervals(remaining), w.start, w.end);
    expect(cov.gaps).toHaveLength(1);
    expect(cov.gaps[0].start).toBe(local('2026-01-11', '20:00'));
    expect(cov.gaps[0].end).toBe(local('2026-01-12', '08:00'));
    expect(cov.gaps[0].minutes).toBe(12 * 60);
    expect(fmtRange(cov.gaps[0].start, cov.gaps[0].end)).toBe('Sun Jan 11, 8:00 PM → Mon Jan 12, 8:00 AM');
    expect(cov.coveragePct).toBeLessThan(100);
  });

  it('removing the Saturday 12am shift shows a gap from Saturday 12am to 8am', () => {
    const shifts = week(NORMAL_MONDAY);
    const w = weekWindow(shifts)!;
    const remaining = shifts.filter((s) => s.templateId !== 'sat-night');
    const cov = computeCoverage(asIntervals(remaining), w.start, w.end);
    expect(cov.gaps).toEqual([
      { start: local('2026-01-10', '00:00'), end: local('2026-01-10', '08:00'), minutes: 480 },
    ]);
  });

  it('shortening a shift shows the exact gap', () => {
    const shifts = week(NORMAL_MONDAY);
    const w = weekWindow(shifts)!;
    const ivs = asIntervals(shifts).map((iv) =>
      iv.id === 'wed-day' ? { ...iv, end: local('2026-01-07', '14:30') } : iv,
    );
    const cov = computeCoverage(ivs, w.start, w.end);
    expect(cov.gaps).toEqual([
      { start: local('2026-01-07', '14:30'), end: local('2026-01-07', '16:00'), minutes: 90 },
    ]);
  });
});

describe('weekday ↔ weekend and Sunday → Monday transitions', () => {
  const shifts = week(NORMAL_MONDAY);

  it('Friday evening hands off to Saturday 12am, which hands off to Saturday 8am', () => {
    expect(byId(shifts, 'fri-eve').endUtc.getTime()).toBe(local('2026-01-10', '00:00'));
    expect(byId(shifts, 'sat-night').startUtc.getTime()).toBe(local('2026-01-10', '00:00'));
    expect(byId(shifts, 'sat-night').endUtc.getTime()).toBe(byId(shifts, 'sat-day').startUtc.getTime());
  });

  it('Saturday 8am–8pm → Saturday 8pm–Sunday 8am → Sunday 8am', () => {
    expect(byId(shifts, 'sat-day').durationMinutes).toBe(720);
    expect(byId(shifts, 'sat-day').endUtc.getTime()).toBe(local('2026-01-10', '20:00'));
    const satNight = byId(shifts, 'sat-overnight');
    expect(satNight.localDate).toBe('2026-01-10'); // belongs to the day it starts
    expect(satNight.endUtc.getTime()).toBe(local('2026-01-11', '08:00'));
    expect(byId(shifts, 'sun-day').startUtc.getTime()).toBe(satNight.endUtc.getTime());
  });

  it("Sunday 8pm–Monday 8am hands off to next week's Monday 8am shift", () => {
    const next = week('2026-01-12');
    expect(byId(shifts, 'sun-overnight').endUtc.getTime()).toBe(byId(next, 'mon-day').startUtc.getTime());
    // Two consecutive weeks together are gap-free.
    const both = [...shifts, ...next];
    const cov = computeCoverage(asIntervals(both), shifts[0].startUtc, next[next.length - 1].endUtc);
    expect(cov.fullyCovered).toBe(true);
  });

  it('weekend overnight shifts display across two calendar days', () => {
    const satNight = byId(shifts, 'sat-overnight');
    const pieces = splitByLocalDay(satNight.startUtc, satNight.endUtc);
    expect(pieces).toEqual([
      { localDate: '2026-01-10', startMinute: 1200, endMinute: 1440, realMinutes: 240, continuesFromPrevDay: false, continuesToNextDay: true },
      { localDate: '2026-01-11', startMinute: 0, endMinute: 480, realMinutes: 480, continuesFromPrevDay: true, continuesToNextDay: false },
    ]);
    const sunNight = byId(shifts, 'sun-overnight');
    expect(splitByLocalDay(sunNight.startUtc, sunNight.endUtc).map((p) => p.localDate)).toEqual([
      '2026-01-11',
      '2026-01-12',
    ]);
  });

  it('4pm–12am does not spill onto the next day', () => {
    const eve = byId(shifts, 'mon-eve');
    const pieces = splitByLocalDay(eve.startUtc, eve.endUtc);
    expect(pieces).toHaveLength(1);
    expect(pieces[0].endMinute).toBe(1440);
  });
});
