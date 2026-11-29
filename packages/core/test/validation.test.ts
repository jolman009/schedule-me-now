import { describe, expect, it } from 'vitest';
import {
  AssignmentTimes,
  DEFAULT_RULES,
  WorkerProfile,
  isWithinAvailability,
  newGapsIntroduced,
  nightDates,
  rankCandidates,
  validateAssignment,
  weeklyReport,
  weekWindow,
} from '../src';
import { NORMAL_MONDAY, asIntervals, byId, local, week } from './helpers';

const shifts = week(NORMAL_MONDAY);
const worker = (over: Partial<WorkerProfile> = {}): WorkerProfile => ({
  id: 'w1',
  name: 'Pat',
  maxWeeklyHours: 40,
  availability: [],
  timeOff: [],
  ...over,
});
const assign = (templateId: string, workerId = 'w1', extra: Partial<AssignmentTimes> = {}): AssignmentTimes => {
  const s = byId(shifts, templateId);
  return { id: `a-${templateId}-${workerId}`, shiftId: templateId, workerId, officialStart: s.startUtc, officialEnd: s.endUtc, ...extra };
};
const shiftRef = (templateId: string) => {
  const s = byId(shifts, templateId);
  return { id: templateId, start: s.startUtc, end: s.endUtc };
};
const codes = (xs: { code: string }[]) => xs.map((x) => x.code);

describe('validation rules', () => {
  it('blocks double-booking', () => {
    const issues = validateAssignment({
      worker: worker(),
      shift: shiftRef('tue-day'),
      workerAssignments: [assign('tue-night', 'w1', { actualEnd: local('2026-01-06', '09:00') })],
    });
    expect(codes(issues)).toContain('DOUBLE_BOOKED');
  });

  it('enforces minimum rest (default 8h)', () => {
    const issues = validateAssignment({
      worker: worker(),
      shift: shiftRef('tue-day'),
      workerAssignments: [assign('tue-night')],
    });
    expect(issues).toEqual([expect.objectContaining({ code: 'MIN_REST', severity: 'error' })]);
    const ok = validateAssignment({ worker: worker(), shift: shiftRef('tue-eve'), workerAssignments: [assign('tue-night')] });
    expect(ok).toEqual([]);
  });

  it('warns about overtime over 40h/week', () => {
    const issues = validateAssignment({
      worker: worker({ maxWeeklyHours: 60 }),
      shift: shiftRef('sat-day'),
      workerAssignments: ['mon-day', 'tue-day', 'wed-day', 'thu-day'].map((t) => assign(t)),
    });
    expect(issues).toEqual([expect.objectContaining({ code: 'OVERTIME', severity: 'warning' })]);
  });

  it('warns past the max consecutive nights', () => {
    const nights = ['tue-night', 'wed-night', 'thu-night', 'fri-night', 'sat-night'].map((t) => assign(t));
    const issues = validateAssignment({
      worker: worker({ maxWeeklyHours: 80 }),
      shift: shiftRef('sat-overnight'),
      workerAssignments: nights,
      rules: { ...DEFAULT_RULES, minRestSeverity: 'warning', overtimeWeeklyHours: 80 },
    });
    expect(codes(issues)).toContain('CONSECUTIVE_NIGHTS');
  });

  it('respects time off and availability', () => {
    const tueNight = shiftRef('tue-night');
    expect(
      codes(validateAssignment({ worker: worker({ timeOff: [{ start: tueNight.start, end: tueNight.end }] }), shift: tueNight, workerAssignments: [] })),
    ).toEqual(['TIME_OFF']);
    const daysOnly = [1, 2, 3, 4, 5, 6, 7].map((d) => ({ dayOfWeek: d, startTime: '08:00', endTime: '20:00' }));
    expect(codes(validateAssignment({ worker: worker({ availability: daysOnly }), shift: tueNight, workerAssignments: [] }))).toEqual([
      'UNAVAILABLE',
    ]);
    expect(validateAssignment({ worker: worker({ availability: daysOnly }), shift: shiftRef('tue-day'), workerAssignments: [] })).toEqual([]);
  });

  it('availability windows can wrap past midnight (Sat 20:00–08:00)', () => {
    const sat = byId(shifts, 'sat-overnight');
    expect(isWithinAvailability([{ dayOfWeek: 6, startTime: '20:00', endTime: '08:00' }], sat.startUtc, sat.endUtc)).toBe(true);
    expect(isWithinAvailability([{ dayOfWeek: 6, startTime: '20:00', endTime: '24:00' }], sat.startUtc, sat.endUtc)).toBe(false);
  });

  it('keys nights by the calendar morning they fall on', () => {
    const sat = byId(shifts, 'sat-overnight');
    expect(nightDates(sat.startUtc, sat.endUtc)).toEqual(['2026-01-11']);
    const eve = byId(shifts, 'mon-eve');
    expect(nightDates(eve.startUtc, eve.endUtc)).toEqual([]);
  });
});

describe('gap guard', () => {
  it('reports only gaps the change would newly create', () => {
    const w = weekWindow(shifts)!;
    const before = asIntervals(shifts.filter((s) => s.templateId !== 'wed-day'));
    const after = before.filter((iv) => iv.id !== 'sun-overnight');
    const gaps = newGapsIntroduced(before, after, w.start, w.end);
    expect(gaps).toEqual([{ start: local('2026-01-11', '20:00'), end: local('2026-01-12', '08:00'), minutes: 720 }]);
    expect(newGapsIntroduced(after, before, w.start, w.end)).toEqual([]);
  });
});

describe('replacement ranking', () => {
  it('ranks eligible workers by hours and rest, excludes ineligible', () => {
    const workers = [worker({ id: 'busy', name: 'Busy' }), worker({ id: 'fresh', name: 'Fresh' }), worker({ id: 'off', name: 'Off', timeOff: [{ start: 0, end: Date.now() * 2 }] })];
    const all = [assign('mon-day', 'busy'), assign('tue-day', 'busy'), assign('wed-night', 'busy')];
    const ranked = rankCandidates(shiftRef('thu-eve'), workers, all);
    expect(ranked.map((r) => [r.workerId, r.eligible])).toEqual([
      ['fresh', true],
      ['busy', true],
      ['off', false],
    ]);
    expect(ranked[1].weeklyHours).toBe(24);
  });

  it('weekly report sums hours, early starts and overtime risk', () => {
    const all = [
      assign('tue-night', 'w1', { actualStart: local('2026-01-05', '20:00') }),
      ...['wed-day', 'thu-day', 'fri-day', 'sat-day'].map((t) => assign(t)),
    ];
    const [r] = weeklyReport([worker()], all, shifts[0].startUtc);
    expect(r).toMatchObject({ shifts: 5, hours: 48, earlyStartHours: 4, overtimeHours: 8, risk: 'overtime' });
  });
});
