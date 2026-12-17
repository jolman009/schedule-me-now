import { describe, expect, it } from 'vitest';
import {
  AssignmentTimes,
  DEFAULT_RULES,
  FillShift,
  WorkerProfile,
  autoFill,
  validateAssignment,
  weeklyHours,
} from '../src';
import { NORMAL_MONDAY, byId, local, week } from './helpers';

const shifts = week(NORMAL_MONDAY);
const fillShifts: FillShift[] = shifts.map((s) => ({ id: s.templateId, name: s.name, start: s.startUtc, end: s.endUtc, headcount: 1 }));
const BEFORE = local('2026-01-04', '12:00'); // the Sunday before the week
const people = (n: number, over: Partial<WorkerProfile> = {}): WorkerProfile[] =>
  Array.from({ length: n }, (_, i) => ({ id: `w${i + 1}`, name: `Person ${i + 1}`, maxWeeklyHours: 40, availability: [], timeOff: [], ...over }));

/** The assignments the picks would create, so they can be checked like real ones. */
const asAssignments = (picks: { shiftId: string; workerId: string }[], list: FillShift[] = fillShifts): AssignmentTimes[] =>
  picks.map((p, i) => {
    const s = list.find((x) => x.id === p.shiftId)!;
    return { id: `p${i}`, shiftId: s.id, workerId: p.workerId, officialStart: s.start, officialEnd: s.end };
  });

describe('autoFill', () => {
  it('fills a whole week when there are enough people, breaking no rule and raising no warning', () => {
    const workers = people(8);
    const { picks, unfilled } = autoFill({ shifts: fillShifts, workers, assignments: [], now: BEFORE });
    expect(unfilled).toEqual([]);
    expect(picks).toHaveLength(fillShifts.length);
    const all = asAssignments(picks);
    for (const a of all) {
      const issues = validateAssignment({
        worker: workers.find((w) => w.id === a.workerId)!,
        shift: { id: a.shiftId, start: a.officialStart, end: a.officialEnd },
        workerAssignments: all.filter((x) => x.workerId === a.workerId && x.id !== a.id),
        rules: DEFAULT_RULES,
      });
      expect(issues, `${a.workerId} on ${a.shiftId}`).toEqual([]);
    }
  });

  it('never pushes anyone over their hours, leaving spots open with the reason instead', () => {
    const workers = people(3, { maxWeeklyHours: 24 });
    const { picks, unfilled } = autoFill({ shifts: fillShifts, workers, assignments: [], now: BEFORE });
    const all = asAssignments(picks);
    for (const w of workers) expect(weeklyHours(all.filter((a) => a.workerId === w.id), local(NORMAL_MONDAY, '12:00'))).toBeLessThanOrEqual(24);
    expect(picks.length + unfilled.reduce((n, g) => n + g.missing, 0)).toBe(fillShifts.length);
    expect(unfilled.length).toBeGreaterThan(0);
    expect(unfilled.some((g) => /warning|Nobody free/.test(g.reason))).toBe(true);
  });

  it('counts people already on the schedule', () => {
    const s = byId(shifts, 'mon-day');
    const existing: AssignmentTimes[] = [{ id: 'x', shiftId: 'mon-day', workerId: 'w1', officialStart: s.startUtc, officialEnd: s.endUtc }];
    const { picks } = autoFill({ shifts: fillShifts, workers: people(8), assignments: existing, now: BEFORE });
    expect(picks.find((p) => p.shiftId === 'mon-day')).toBeUndefined();
    // w1's existing 8 hours count: they are never picked for the overlapping or back-to-back evening.
    expect(picks.find((p) => p.shiftId === 'mon-eve')?.workerId).not.toBe('w1');
  });

  it('fills each spot of a shift that needs several people with different people', () => {
    const list: FillShift[] = [{ ...fillShifts[0], headcount: 3 }];
    const { picks } = autoFill({ shifts: list, workers: people(5), assignments: [], now: BEFORE });
    expect(picks).toHaveLength(3);
    expect(new Set(picks.map((p) => p.workerId)).size).toBe(3);
  });

  it('skips shifts that have already started', () => {
    const { picks } = autoFill({ shifts: fillShifts, workers: people(8), assignments: [], now: local('2026-01-07', '12:00') });
    const started = new Set(shifts.filter((s) => s.startUtc.getTime() <= local('2026-01-07', '12:00')).map((s) => s.templateId));
    expect(picks.some((p) => started.has(p.shiftId))).toBe(false);
    expect(picks.length).toBe(fillShifts.length - started.size);
  });

  it('fills the hardest spot first, so one person is not used up on an easy spot', () => {
    // Two overlapping Monday shifts. Only Ana is free for the late one; both can do the early one.
    const mon = byId(shifts, 'mon-day');
    const list: FillShift[] = [
      { id: 'early', name: 'Early', start: mon.startUtc, end: mon.endUtc, headcount: 1 },
      { id: 'late', name: 'Late', start: local(NORMAL_MONDAY, '10:00'), end: local(NORMAL_MONDAY, '18:00'), headcount: 1 },
    ];
    const workers: WorkerProfile[] = [
      { id: 'ana', name: 'Ana', maxWeeklyHours: 40, availability: [], timeOff: [] },
      // Ben has more hours already, so Ana would win the early shift if it were filled first.
      { id: 'ben', name: 'Ben', maxWeeklyHours: 40, availability: [{ dayOfWeek: 1, startTime: '08:00', endTime: '16:00' }], timeOff: [] },
    ];
    const { picks, unfilled } = autoFill({ shifts: list, workers, assignments: [], now: BEFORE });
    expect(unfilled).toEqual([]);
    expect(picks.find((p) => p.shiftId === 'late')?.workerId).toBe('ana');
    expect(picks.find((p) => p.shiftId === 'early')?.workerId).toBe('ben');
  });

  it('explains why a spot stays open', () => {
    const workers = people(2, { timeOff: [{ start: local(NORMAL_MONDAY, '00:00'), end: local('2026-01-12', '00:00') }] });
    const { picks, unfilled } = autoFill({ shifts: fillShifts.slice(0, 1), workers, assignments: [], now: BEFORE });
    expect(picks).toEqual([]);
    expect(unfilled).toEqual([{ shiftId: 'mon-day', missing: 1, reason: 'Nobody free: 2 on time off' }]);
  });

  it('gives a reason for every pick', () => {
    const { picks } = autoFill({ shifts: fillShifts.slice(0, 2), workers: people(3), assignments: [], now: BEFORE });
    expect(picks[0].reason).toMatch(/^0h that week before this shift; 2 others could also take it$/);
  });
});
