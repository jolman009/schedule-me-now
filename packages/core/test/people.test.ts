import { describe, expect, it } from 'vitest';
import { peopleWeek, type PeopleShift, type PeopleWorker } from '../src';
import { local } from './helpers';

// A Sunday-start week in Chicago: Sun Jan 4 – Sat Jan 10, 2026.
const WEEK = '2026-01-04';
const opts = { tz: 'America/Chicago', weekStartsOn: 7, overtimeWeeklyHours: 40 };
const worker = (id: string, name: string, extra: Partial<PeopleWorker> = {}): PeopleWorker => ({ id, name, color: '#000', active: true, maxWeeklyHours: 0, timeOff: [], ...extra });
let n = 0;
const shift = (date: string, from: string, to: string, people: [string, ('ASSIGNED' | 'CALLED_OUT')?][], headcount = 1, breakMinutes = 0): PeopleShift => {
  const id = `s${++n}`;
  const end = to <= from ? local(addDay(date), to) : local(date, to);
  return { id, name: `Shift ${id}`, localDate: date, startUtc: local(date, from), endUtc: end, headcount, breakMinutes, assignments: people.map(([w, status], i) => ({ id: `${id}-a${i}`, workerId: w, status: status ?? 'ASSIGNED' })) };
};
const addDay = (d: string) => new Date(Date.parse(d + 'T12:00:00Z') + 86_400_000).toISOString().slice(0, 10);

describe('people week', () => {
  it('puts each worker’s shifts under the right day, with paid hours', () => {
    const shifts = [shift('2026-01-05', '09:00', '17:00', [['ann']], 1, 30), shift('2026-01-07', '09:00', '17:00', [['ann']])];
    const w = peopleWeek(WEEK, shifts, [worker('ann', 'Ann'), worker('bob', 'Bob')], opts);
    expect(w.dates).toEqual(['2026-01-04', '2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-10']);
    const ann = w.rows[0];
    expect(ann.worker.name).toBe('Ann');
    expect(ann.days[1].shifts).toHaveLength(1);
    expect(ann.days[3].shifts).toHaveLength(1);
    expect(ann.hours).toBe(15.5);
    expect(ann.overtime).toBe(false);
    expect(w.rows[1]).toMatchObject({ worker: { name: 'Bob' }, unscheduled: true, hours: 0 });
  });

  it('flags overtime, going over the worker’s own maximum, and double-bookings', () => {
    const shifts = ['2026-01-04', '2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'].map((d) => shift(d, '08:00', '17:00', [['ann']]));
    shifts.push(shift('2026-01-08', '16:00', '20:00', [['ann']]));
    const w = peopleWeek(WEEK, shifts, [worker('ann', 'Ann', { maxWeeklyHours: 30 })], opts);
    const ann = w.rows[0];
    expect(ann.hours).toBe(49);
    expect(ann.overtime).toBe(true);
    expect(ann.overMax).toBe(true);
    expect(ann.doubleBookings).toBe(2);
    expect(ann.days[4].shifts.every((c) => c.doubleBooked)).toBe(true);
    expect(ann.days[0].shifts[0].doubleBooked).toBe(false);
  });

  it('counts only the part of an overnight shift inside the week, and skips called-out shifts', () => {
    const shifts = [shift('2026-01-10', '20:00', '08:00', [['ann']]), shift('2026-01-06', '09:00', '17:00', [['ann', 'CALLED_OUT']])];
    const w = peopleWeek(WEEK, shifts, [worker('ann', 'Ann')], opts);
    const ann = w.rows[0];
    expect(ann.hours).toBe(4); // Sat 8pm to midnight; the rest belongs to next week
    expect(ann.days[2].shifts[0].calledOut).toBe(true);
    expect(ann.unscheduled).toBe(false);
  });

  it('marks approved time off and shifts that fall during it', () => {
    const off = { startUtc: local('2026-01-06', '00:00'), endUtc: local('2026-01-08', '00:00') };
    const shifts = [shift('2026-01-07', '09:00', '17:00', [['ann']])];
    const ann = peopleWeek(WEEK, shifts, [worker('ann', 'Ann', { timeOff: [off] })], opts).rows[0];
    expect(ann.days.map((d) => d.timeOff)).toEqual([false, false, true, true, false, false, false]);
    expect(ann.days[3].shifts[0].duringTimeOff).toBe(true);
  });

  it('gives open spots a row of their own and keeps inactive workers only when they have shifts', () => {
    const shifts = [shift('2026-01-05', '09:00', '17:00', [['ann']], 3), shift('2026-01-06', '09:00', '17:00', [['old']])];
    const w = peopleWeek(WEEK, shifts, [worker('ann', 'Ann'), worker('old', 'Olda', { active: false }), worker('gone', 'Gone', { active: false })], opts);
    expect(w.rows.map((r) => r.worker.name)).toEqual(['Ann', 'Olda']);
    expect(w.openShifts[1].shifts).toEqual([expect.objectContaining({ open: 2, headcount: 3 })]);
    expect(w.openSpots).toBe(2);
  });
});
