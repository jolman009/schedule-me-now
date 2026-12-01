import { describe, expect, it } from 'vitest';
import {
  COVERAGE_24_7,
  COVERAGE_PRESETS,
  CoverageHours,
  CoverageInterval,
  DEFAULT_SHIFT_TEMPLATES,
  HOUR,
  PRESET_TEMPLATES_9_TO_5,
  addDays,
  computeCoverage,
  generateWeek,
  localWallToUtc,
  newGapsIntroduced,
  requiredIntervals,
  validateTemplates,
  weeklyHours,
} from '../src';
import { FALL_MONDAY, NORMAL_MONDAY, SPRING_MONDAY, asIntervals, local, week } from './helpers';

const NINE_TO_FIVE = COVERAGE_PRESETS.find((p) => p.id === 'mon-fri-9-5')!.hours;

/** Monday 00:00 → next Monday 00:00, the full calendar week. */
const fullWeek = (monday: string) => ({
  start: localWallToUtc(monday, 0).getTime(),
  end: localWallToUtc(addDays(monday, 7), 0).getTime(),
});

describe('requiredIntervals', () => {
  it('24/7 is the whole range', () => {
    const w = fullWeek(NORMAL_MONDAY);
    expect(requiredIntervals(COVERAGE_24_7, w.start, w.end)).toEqual([w]);
  });

  it('Mon–Fri 9–5 gives five 8-hour windows and nothing on the weekend', () => {
    const w = fullWeek(NORMAL_MONDAY);
    const req = requiredIntervals(NINE_TO_FIVE, w.start, w.end);
    expect(req).toHaveLength(5);
    expect(req.every((r) => r.end - r.start === 8 * HOUR)).toBe(true);
    expect(req[0]).toEqual({ start: local(NORMAL_MONDAY, '09:00'), end: local(NORMAL_MONDAY, '17:00') });
    expect(req[4].start).toBe(local(addDays(NORMAL_MONDAY, 4), '09:00'));
  });

  it('stays 9–5 local time on daylight-saving weeks', () => {
    for (const monday of [SPRING_MONDAY, FALL_MONDAY]) {
      const w = fullWeek(monday);
      const req = requiredIntervals(NINE_TO_FIVE, w.start, w.end);
      expect(req.map((r) => (r.end - r.start) / HOUR)).toEqual([8, 8, 8, 8, 8]);
    }
  });

  it('a window that runs past midnight (Fri 22:00–02:00) wraps into Saturday', () => {
    const late: CoverageHours = { mode: 'custom', windows: [{ dayOfWeek: 5, startTime: '22:00', endTime: '02:00' }] };
    const w = fullWeek(NORMAL_MONDAY);
    const sat = addDays(NORMAL_MONDAY, 5);
    expect(requiredIntervals(late, w.start, w.end)).toEqual([
      { start: local(addDays(NORMAL_MONDAY, 4), '22:00'), end: local(sat, '02:00') },
    ]);
  });

  it("includes last week's Sunday-night window that spills into Monday morning", () => {
    const sunNight: CoverageHours = { mode: 'custom', windows: [{ dayOfWeek: 7, startTime: '22:00', endTime: '06:00' }] };
    const w = fullWeek(NORMAL_MONDAY);
    expect(requiredIntervals(sunNight, w.start, w.end)[0]).toEqual({ start: w.start, end: local(NORMAL_MONDAY, '06:00') });
  });

  it('"24:00" means end of day', () => {
    const allDayMon: CoverageHours = { mode: 'custom', windows: [{ dayOfWeek: 1, startTime: '00:00', endTime: '24:00' }] };
    const w = fullWeek(NORMAL_MONDAY);
    expect(requiredIntervals(allDayMon, w.start, w.end)).toEqual([{ start: w.start, end: local(addDays(NORMAL_MONDAY, 1), '00:00') }]);
  });
});

describe('coverage for a business open Mon–Fri 9–5', () => {
  const shifts = generateWeek(PRESET_TEMPLATES_9_TO_5, NORMAL_MONDAY);
  const w = fullWeek(NORMAL_MONDAY);
  const required = requiredIntervals(NINE_TO_FIVE, w.start, w.end);

  it('is 100% when the open hours are staffed: no GAPs at night or on the weekend', () => {
    const cov = computeCoverage(asIntervals(shifts), w.start, w.end, { required });
    expect(cov.gaps).toEqual([]);
    expect(cov.coveragePct).toBe(100);
    expect(cov.fullyCovered).toBe(true);
    expect(cov.totalMinutes).toBe(5 * 8 * 60);
    // Nights and the weekend are reported as closed, not as gaps.
    expect(cov.closed.reduce((s, c) => s + (c.end - c.start), 0) / HOUR).toBe(168 - 40);
  });

  it('without coverage hours the same staffing would show night and weekend GAPs (old behaviour)', () => {
    const cov = computeCoverage(asIntervals(shifts), w.start, w.end);
    expect(cov.fullyCovered).toBe(false);
    expect(cov.closed).toEqual([]);
  });

  it('an unstaffed Wednesday lunch hour is a 1-hour GAP', () => {
    const wed = addDays(NORMAL_MONDAY, 2);
    const ivs = asIntervals(shifts).flatMap((iv): CoverageInterval[] =>
      iv.id === 'wed-9to5'
        ? [
            { id: 'wed-am', start: local(wed, '09:00'), end: local(wed, '12:00') },
            { id: 'wed-pm', start: local(wed, '13:00'), end: local(wed, '17:00') },
          ]
        : [iv],
    );
    const cov = computeCoverage(ivs, w.start, w.end, { required });
    expect(cov.gaps).toEqual([{ start: local(wed, '12:00'), end: local(wed, '13:00'), minutes: 60 }]);
    expect(cov.coveragePct).toBe(97.5);
  });

  it('the gap guard ignores closed hours', () => {
    const before = asIntervals(shifts);
    // Shortening Monday to end at 5pm → 4pm creates a real gap; a Saturday shift removed creates none.
    const after = before.map((iv) => (iv.id === 'mon-9to5' ? { ...iv, end: local(NORMAL_MONDAY, '16:00') } : iv));
    expect(newGapsIntroduced(before, after, w.start, w.end, { required })).toHaveLength(1);
    const withSat = [...before, { id: 'sat', start: local(addDays(NORMAL_MONDAY, 5), '10:00'), end: local(addDays(NORMAL_MONDAY, 5), '14:00') }];
    expect(newGapsIntroduced(withSat, before, w.start, w.end, { required })).toEqual([]);
  });

  it('a window with no open hours at all reads as fully covered', () => {
    const sat = addDays(NORMAL_MONDAY, 5);
    const from = local(sat, '00:00');
    const to = local(addDays(sat, 1), '00:00');
    const cov = computeCoverage([], from, to, { required: requiredIntervals(NINE_TO_FIVE, from, to) });
    expect(cov).toMatchObject({ gaps: [], coveragePct: 100, fullyCovered: true, totalMinutes: 0 });
  });
});

describe('24/7 behaviour is unchanged', () => {
  it('passing 24/7 required hours gives the same result as passing none (incl. DST weeks)', () => {
    for (const monday of [NORMAL_MONDAY, SPRING_MONDAY, FALL_MONDAY]) {
      const shifts = week(monday).filter((s) => s.templateId !== 'wed-eve');
      const w = fullWeek(monday);
      const plain = computeCoverage(asIntervals(shifts), w.start, w.end);
      const withHours = computeCoverage(asIntervals(shifts), w.start, w.end, {
        required: requiredIntervals(COVERAGE_24_7, w.start, w.end),
      });
      expect(withHours).toEqual(plain);
    }
  });
});

describe('validateTemplates', () => {
  it('the default 24/7 templates pass 24/7 hours with no problems at all', () => {
    expect(validateTemplates(DEFAULT_SHIFT_TEMPLATES, COVERAGE_24_7)).toEqual({ ok: true, problems: [] });
  });

  it('9–5 templates pass 9–5 hours (no 168-hour chain needed)', () => {
    expect(validateTemplates(PRESET_TEMPLATES_9_TO_5, NINE_TO_FIVE)).toEqual({ ok: true, problems: [] });
  });

  it('9–5 templates fail 24/7 hours with gaps', () => {
    const r = validateTemplates(PRESET_TEMPLATES_9_TO_5, COVERAGE_24_7);
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.kind === 'gap' && p.message === 'Gap from Friday 17:00 to Monday 09:00')).toBe(true);
  });

  it('a missing Wednesday is a gap inside open hours', () => {
    const r = validateTemplates(PRESET_TEMPLATES_9_TO_5.filter((t) => t.dayOfWeek !== 3), NINE_TO_FIVE);
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([
      { kind: 'gap', severity: 'error', message: 'Gap from Wednesday 09:00 to Wednesday 17:00', templateIds: [] },
    ]);
  });

  it('overlapping templates (cashier + stocker) are warnings, not errors', () => {
    const stocker = { id: 'mon-stock', name: 'Mon Stocker', dayOfWeek: 1, startTime: '10:00', durationMinutes: 240, crossesMidnight: false, positionId: 'stock' };
    const r = validateTemplates([...PRESET_TEMPLATES_9_TO_5.map((t) => ({ ...t, positionId: 'cash' })), stocker], NINE_TO_FIVE);
    expect(r.ok).toBe(true);
    expect(r.problems).toEqual([
      {
        kind: 'overlap',
        severity: 'warning',
        message: 'Mon 9–5 overlaps Mon Stocker from Monday 10:00 to Monday 14:00',
        templateIds: ['mon-9to5', 'mon-stock'],
      },
    ]);
  });

  it('overlap with the same position suggests headcount', () => {
    const twin = { ...PRESET_TEMPLATES_9_TO_5[0], id: 'mon-2', name: 'Mon 9–5 #2' };
    const r = validateTemplates([...PRESET_TEMPLATES_9_TO_5, twin], NINE_TO_FIVE);
    expect(r.problems[0].message).toContain('use headcount');
  });

  it('a Saturday cleaning shift while closed is an outside-hours warning', () => {
    const clean = { id: 'sat-clean', name: 'Sat Cleaning', dayOfWeek: 6, startTime: '10:00', durationMinutes: 180, crossesMidnight: false };
    const r = validateTemplates([...PRESET_TEMPLATES_9_TO_5, clean], NINE_TO_FIVE);
    expect(r.ok).toBe(true);
    expect(r.problems.map((p) => p.kind)).toEqual(['outside-hours']);
  });

  it('a gap across the Sunday → Monday boundary is reported once', () => {
    const r = validateTemplates(DEFAULT_SHIFT_TEMPLATES.filter((t) => t.id !== 'sun-overnight'), COVERAGE_24_7);
    expect(r.problems.filter((p) => p.kind === 'gap').map((p) => p.message)).toEqual(['Gap from Sunday 20:00 to Monday 08:00']);
  });

  it('still reports malformed templates as errors', () => {
    const bad = { ...PRESET_TEMPLATES_9_TO_5[0], crossesMidnight: true };
    expect(validateTemplates([bad, ...PRESET_TEMPLATES_9_TO_5.slice(1)], NINE_TO_FIVE).ok).toBe(false);
  });
});

describe('unpaid breaks', () => {
  it('reduce paid weekly hours but not time on site', () => {
    const shifts = generateWeek(PRESET_TEMPLATES_9_TO_5, NORMAL_MONDAY);
    const assignments = shifts.map((s) => ({
      id: s.templateId, shiftId: s.templateId, workerId: 'w1', officialStart: s.startUtc, officialEnd: s.endUtc, breakMinutes: 30,
    }));
    expect(weeklyHours(assignments, shifts[0].startUtc)).toBe(37.5);
    expect(weeklyHours(assignments.map((a) => ({ ...a, breakMinutes: undefined })), shifts[0].startUtc)).toBe(40);
  });
});
