import { describe, expect, it } from 'vitest';
import {
  EARLY_START_LABEL,
  HOUR,
  analyzeEarlyStarts,
  computeCoverage,
  dstDayLabel,
  earlyStartMinutes,
  effectiveInterval,
  fmtRange,
  localDayLengthMinutes,
  splitByLocalDay,
  toCoverageIntervals,
  validateAssignment,
  validateActualTimes,
  weekWindow,
  AssignmentTimes,
} from '../src';
import { FALL_MONDAY, NORMAL_MONDAY, SPRING_MONDAY, asIntervals, byId, local, week } from './helpers';

function fullyStaffed(monday: string, overrides: Partial<Record<string, Partial<AssignmentTimes>>> = {}) {
  return week(monday).map((s, i): AssignmentTimes => ({
    id: `a-${s.templateId}`,
    shiftId: s.templateId,
    workerId: `w${i % 8}`,
    workerName: `Worker ${i % 8}`,
    officialStart: s.startUtc,
    officialEnd: s.endUtc,
    ...overrides[s.templateId],
  }));
}

describe('early start: Tuesday 12am shift starting Monday 8pm', () => {
  const shifts = week(NORMAL_MONDAY);
  const tue = byId(shifts, 'tue-night');
  const mondayEightPm = local('2026-01-05', '20:00');
  const assignments = fullyStaffed(NORMAL_MONDAY, {
    'mon-eve': { workerId: 'alice', workerName: 'Alice' },
    'tue-night': { workerId: 'bob', workerName: 'Bob', actualStart: mondayEightPm },
  });
  const bob = assignments.find((a) => a.shiftId === 'tue-night')!;

  it('is flagged with 4 early hours and the pay/overtime review label', () => {
    expect(earlyStartMinutes(bob)).toBe(240);
    const [info] = analyzeEarlyStarts(assignments);
    expect(info.workerName).toBe('Bob');
    expect(info.label).toBe(EARLY_START_LABEL);
    expect(info.label).toBe('early start (pay/overtime review)');
    expect(info.start).toBe(mondayEightPm);
    expect(info.end).toBe(tue.startUtc.getTime());
  });

  it('shows the planned handoff overlap with the previous worker (not a conflict)', () => {
    const [info] = analyzeEarlyStarts(assignments);
    expect(info.handoffs).toEqual([
      {
        assignmentId: bob.id,
        withAssignmentId: 'a-mon-eve',
        withWorkerId: 'alice',
        withWorkerName: 'Alice',
        start: mondayEightPm,
        end: local('2026-01-06', '00:00'),
        minutes: 240,
        planned: true,
      },
    ]);
    // Bob is not double-booked by overlapping Alice.
    const issues = validateAssignment({
      worker: { id: 'bob', name: 'Bob', maxWeeklyHours: 40, availability: [], timeOff: [] },
      shift: { id: 'tue-night', start: tue.startUtc, end: tue.endUtc },
      actualStart: mondayEightPm,
      workerAssignments: [],
    });
    expect(issues).toEqual([]);
  });

  it('only adds coverage: headcount 2 from 8pm–12am, no gaps, template unchanged', () => {
    const w = weekWindow(shifts)!;
    const cov = computeCoverage(toCoverageIntervals(assignments), w.start, w.end);
    expect(cov.fullyCovered).toBe(true);
    expect(cov.overlaps).toHaveLength(1);
    expect(cov.overlaps[0]).toMatchObject({ start: mondayEightPm, end: tue.startUtc.getTime(), count: 2 });
    // Official times still come from the template.
    expect(tue.startUtc.getTime()).toBe(local('2026-01-06', '00:00'));
    expect(byId(week(NORMAL_MONDAY), 'tue-night').startUtc.getTime()).toBe(local('2026-01-06', '00:00'));
  });

  it('displays across Monday evening and Tuesday morning', () => {
    const iv = effectiveInterval(bob);
    const pieces = splitByLocalDay(iv.start, iv.end);
    expect(pieces.map((p) => [p.localDate, p.startMinute, p.endMinute])).toEqual([
      ['2026-01-05', 1200, 1440],
      ['2026-01-06', 0, 480],
    ]);
    expect(fmtRange(iv.start, iv.end)).toBe('Mon Jan 5, 8:00 PM → Tue Jan 6, 8:00 AM');
  });

  it('accepts the early start within the allowed window and warns beyond it', () => {
    const base = { officialStart: tue.startUtc, officialEnd: tue.endUtc, earlyStartAllowed: true, maxEarlyStartMinutes: 240 };
    expect(validateActualTimes({ ...base, actualStart: mondayEightPm })).toEqual([]);
    expect(validateActualTimes({ ...base, actualStart: local('2026-01-05', '19:00') })[0].severity).toBe('warning');
    expect(validateActualTimes({ ...base, earlyStartAllowed: false, actualStart: mondayEightPm })[0].message).toMatch(
      /pay\/overtime review/,
    );
  });

  it('a late arrival (actual start after official) reduces coverage and shows the gap', () => {
    const late = fullyStaffed(NORMAL_MONDAY, { 'tue-night': { actualStart: local('2026-01-06', '01:15') } });
    const w = weekWindow(shifts)!;
    const cov = computeCoverage(toCoverageIntervals(late), w.start, w.end);
    expect(cov.gaps).toEqual([{ start: local('2026-01-06', '00:00'), end: local('2026-01-06', '01:15'), minutes: 75 }]);
  });
});

describe('daylight saving transitions', () => {
  it('spring forward: Sat 8pm–Sun 8am is 11 real hours, week is 167h and 100% covered', () => {
    const shifts = week(SPRING_MONDAY);
    const sat = byId(shifts, 'sat-overnight');
    expect(sat.nominalMinutes).toBe(720);
    expect(sat.durationMinutes).toBe(660);
    expect(sat.endUtc.getTime()).toBe(local('2026-03-08', '08:00'));
    expect(localDayLengthMinutes('2026-03-08')).toBe(1380);
    expect(dstDayLabel('2026-03-08')).toBe('DST starts: 23-hour day');

    const total = shifts.reduce((s, x) => s + x.durationMinutes, 0);
    expect(total).toBe(167 * 60);
    const w = weekWindow(shifts)!;
    expect((w.end - w.start) / HOUR).toBe(167);
    const cov = computeCoverage(asIntervals(shifts), w.start, w.end);
    expect(cov.fullyCovered).toBe(true);
    expect(cov.coveragePct).toBe(100);
    expect(cov.totalMinutes).toBe(167 * 60);
    for (let i = 0; i < shifts.length - 1; i++) {
      expect(shifts[i].endUtc.getTime()).toBe(shifts[i + 1].startUtc.getTime());
    }
  });

  it('fall back: Sat 8pm–Sun 8am is 13 real hours, week is 169h and 100% covered', () => {
    const shifts = week(FALL_MONDAY);
    const sat = byId(shifts, 'sat-overnight');
    expect(sat.durationMinutes).toBe(780);
    expect(sat.endUtc.getTime()).toBe(local('2026-11-01', '08:00'));
    expect(localDayLengthMinutes('2026-11-01')).toBe(1500);
    expect(dstDayLabel('2026-11-01')).toBe('DST ends: 25-hour day');

    const total = shifts.reduce((s, x) => s + x.durationMinutes, 0);
    expect(total).toBe(169 * 60);
    const w = weekWindow(shifts)!;
    const cov = computeCoverage(asIntervals(shifts), w.start, w.end);
    expect(cov.fullyCovered).toBe(true);
    expect(cov.totalMinutes).toBe(169 * 60);
  });

  it('a gap across the fall-back night is measured in real minutes (13h)', () => {
    const shifts = week(FALL_MONDAY);
    const w = weekWindow(shifts)!;
    const cov = computeCoverage(asIntervals(shifts.filter((s) => s.templateId !== 'sat-overnight')), w.start, w.end);
    expect(cov.gaps).toEqual([{ start: local('2026-10-31', '20:00'), end: local('2026-11-01', '08:00'), minutes: 780 }]);
  });

  it('DST-night shift splits across days with real minutes per piece', () => {
    const sat = byId(week(FALL_MONDAY), 'sat-overnight');
    const pieces = splitByLocalDay(sat.startUtc, sat.endUtc);
    expect(pieces.map((p) => [p.localDate, p.startMinute, p.endMinute, p.realMinutes])).toEqual([
      ['2026-10-31', 1200, 1440, 240],
      ['2026-11-01', 0, 480, 540],
    ]);
  });

  it('weekly hours count real time: 12h nominal fall-back shift pays 13h', () => {
    const shifts = week(FALL_MONDAY);
    const sat = byId(shifts, 'sat-overnight');
    const issues = validateAssignment({
      worker: { id: 'w', name: 'W', maxWeeklyHours: 40, availability: [], timeOff: [] },
      shift: { id: sat.templateId, start: sat.startUtc, end: sat.endUtc },
      workerAssignments: ['mon-day', 'tue-day', 'wed-day'].map((id) => {
        const s = byId(shifts, id);
        return { id, shiftId: id, workerId: 'w', officialStart: s.startUtc, officialEnd: s.endUtc };
      }),
    });
    // 3 × 8h + 13h = 37h: no overtime yet
    expect(issues.find((i) => i.code === 'OVERTIME')).toBeUndefined();
  });
});
