import { describe, expect, it } from 'vitest';
import { AssignmentTimes, addDays, computePay, formatMoney, rateOn, usFederalHolidays } from '../src';
import { NORMAL_MONDAY, SPRING_MONDAY, local } from './helpers';

const RATE = [{ workerId: 'w1', cents: 2000, effectiveFrom: '2020-01-01' }]; // $20/h

/** An assignment for w1 on `day` (offset from Monday) from start to end, local time. */
const shift = (id: string, day: number, start: string, end: string, extra: Partial<AssignmentTimes> = {}): AssignmentTimes => {
  const d = addDays(NORMAL_MONDAY, day);
  const s = local(d, start);
  let e = local(d, end);
  if (e <= s) e = local(addDays(d, 1), end);
  return { id, shiftId: id, workerId: 'w1', officialStart: s, officialEnd: e, ...extra };
};
const pay = (list: AssignmentTimes[], holidays: string[] = [], rates = RATE) =>
  computePay(list, { rates, holidays, overtimeWeeklyHours: 40, weekStartsOn: 1 });

describe('computePay', () => {
  it('pays a 40-hour week at the normal rate', () => {
    const r = pay([0, 1, 2, 3, 4].map((d) => shift(`s${d}`, d, '09:00', '17:00')));
    expect([...r.values()].every((p) => p.cents === 16000 && p.premiumHours === 0)).toBe(true);
  });

  it('pays hours past 40 at time and a half, splitting the shift that crosses the line', () => {
    const list = [0, 1, 2, 3, 4].map((d) => shift(`s${d}`, d, '09:00', '17:00'));
    list.push(shift('sat', 5, '09:00', '13:00'));
    list.splice(4, 1, shift('s4', 4, '09:00', '19:00')); // Friday runs 10h: 2h over 40
    const r = pay(list);
    expect(r.get('s4')).toMatchObject({ hours: 10, regularHours: 8, overtimeHours: 2, cents: 8 * 2000 + 2 * 3000 });
    expect(r.get('sat')).toMatchObject({ overtimeHours: 4, premiumHours: 4, cents: 4 * 3000 });
  });

  it('records the moment the worker reached 40 hours, and the running weekly total', () => {
    const list = [0, 1, 2, 3].map((d) => shift(`s${d}`, d, '09:00', '17:00'));
    list.push(shift('fri', 4, '09:00', '19:00'), shift('sat', 5, '09:00', '13:00'));
    const r = pay(list);
    const fri = addDays(NORMAL_MONDAY, 4);
    expect(r.get('fri')).toMatchObject({ weekHoursBefore: 32, weekHoursAfter: 42, thresholdReachedAt: local(fri, '17:00') });
    expect(r.get('fri')).toMatchObject({ regularCents: 8 * 2000, premiumCents: 2 * 3000 });
    expect(r.get('s0')?.thresholdReachedAt).toBeNull();
    expect(r.get('sat')).toMatchObject({ weekHoursBefore: 42, thresholdReachedAt: null });
  });

  it('an unpaid break moves the 40-hour mark later in the shift', () => {
    const list = [0, 1, 2, 3].map((d) => shift(`s${d}`, d, '09:00', '17:00'));
    // Friday 9:00–19:00 with a 60-minute break = 9 paid hours over 10 on site; 40h is reached 8/9 of the way in.
    list.push(shift('fri', 4, '09:00', '19:00', { breakMinutes: 60 }));
    const r = pay(list).get('fri')!;
    const fri = addDays(NORMAL_MONDAY, 4);
    expect(r.overtimeHours).toBe(1);
    expect(r.thresholdReachedAt).toBe(local(fri, '09:00') + Math.round((8 / 9) * 10 * 3_600_000));
  });

  it('pays holiday hours at time and a half, and they still count toward 40', () => {
    const wed = addDays(NORMAL_MONDAY, 2);
    const list = [0, 1, 2, 3, 4].map((d) => shift(`s${d}`, d, '09:00', '17:00'));
    list.push(shift('sat', 5, '09:00', '11:00'));
    const r = pay(list, [wed]);
    expect(r.get('s2')).toMatchObject({ holidayHours: 8, premiumHours: 8, cents: 8 * 3000 });
    expect(r.get('sat')).toMatchObject({ overtimeHours: 2, cents: 2 * 3000 });
  });

  it('does not stack: an overtime hour on a holiday is paid once at 1.5x', () => {
    const sat = addDays(NORMAL_MONDAY, 5);
    const list = [0, 1, 2, 3, 4].map((d) => shift(`s${d}`, d, '09:00', '17:00'));
    list.push(shift('sat', 5, '09:00', '13:00'));
    const r = pay(list, [sat]);
    expect(r.get('sat')).toMatchObject({ overtimeHours: 4, holidayHours: 4, premiumHours: 4, cents: 4 * 3000 });
  });

  it('splits an overnight shift at midnight: only the hours on the holiday are holiday pay', () => {
    const tue = addDays(NORMAL_MONDAY, 1);
    const r = pay([shift('night', 0, '20:00', '08:00')], [tue]); // Mon 8pm → Tue 8am
    expect(r.get('night')).toMatchObject({ hours: 12, holidayHours: 8, regularHours: 4, cents: 4 * 2000 + 8 * 3000 });
  });

  it('deducts the unpaid break', () => {
    const r = pay([shift('s', 0, '09:00', '17:30', { breakMinutes: 30 })]);
    expect(r.get('s')).toMatchObject({ hours: 8, cents: 16000 });
  });

  it('uses actual times when they were recorded (an early start is paid)', () => {
    const s = shift('s', 0, '09:00', '17:00');
    const r = pay([{ ...s, actualStart: local(NORMAL_MONDAY, '08:00') }]);
    expect(r.get('s')).toMatchObject({ hours: 9, cents: 18000 });
  });

  it('uses the wage in effect on the day of the shift', () => {
    const rates = [...RATE, { workerId: 'w1', cents: 2500, effectiveFrom: addDays(NORMAL_MONDAY, 2) }];
    const r = pay([shift('mon', 0, '09:00', '17:00'), shift('wed', 2, '09:00', '17:00')], [], rates);
    expect(r.get('mon')?.rateCents).toBe(2000);
    expect(r.get('wed')).toMatchObject({ rateCents: 2500, cents: 20000 });
    expect(rateOn(rates, 'w1', '2019-12-31')).toBeNull();
  });

  it('shows hours but no earnings when the worker has no wage, and ignores called-out shifts', () => {
    const r = pay([shift('a', 0, '09:00', '17:00'), shift('b', 1, '09:00', '17:00', { status: 'CALLED_OUT' })], [], []);
    expect(r.get('a')).toMatchObject({ hours: 8, cents: null, rateCents: null });
    expect(r.has('b')).toBe(false);
  });

  it('counts real hours on the daylight-saving night (spring forward loses an hour)', () => {
    const sat = addDays(SPRING_MONDAY, 5);
    const s = local(sat, '20:00');
    const e = local(addDays(sat, 1), '08:00');
    const r = pay([{ id: 'n', shiftId: 'n', workerId: 'w1', officialStart: s, officialEnd: e }]);
    expect(r.get('n')).toMatchObject({ hours: 11, cents: 22000 });
  });

  it('splits an overnight shift at the start of a new week: only the hours before midnight count toward the old week', () => {
    // Weeks start on Sunday. Mon–Thu 9am–6pm is 36h; Saturday 8pm–Sunday 8am adds 4h to this week and 8h to the next.
    const list = [0, 1, 2, 3].map((d) => shift(`s${d}`, d, '09:00', '18:00'));
    list.push(shift('satnight', 5, '20:00', '08:00'));
    const r = computePay(list, { rates: RATE, holidays: [], overtimeWeeklyHours: 40, weekStartsOn: 7 }).get('satnight')!;
    const sun = addDays(NORMAL_MONDAY, 6);
    expect(r.parts).toHaveLength(2);
    expect(r.parts[0]).toMatchObject({ week: addDays(NORMAL_MONDAY, -1), hours: 4, overtimeHours: 0, weekHoursAfter: 40, end: local(sun, '00:00') });
    expect(r.parts[0].thresholdReachedAt).toBe(local(sun, '00:00'));
    // A fresh week: Sunday's 8 hours are all at the normal rate.
    expect(r.parts[1]).toMatchObject({ week: sun, hours: 8, overtimeHours: 0, weekHoursBefore: 0, weekHoursAfter: 8, cents: 8 * 2000 });
    expect(r).toMatchObject({ hours: 12, overtimeHours: 0, cents: 12 * 2000 });

    // With weeks starting on Monday the same shift stays in one week (and 8h of it are overtime).
    const mon = computePay(list, { rates: RATE, holidays: [], overtimeWeeklyHours: 40, weekStartsOn: 1 }).get('satnight')!;
    expect(mon.parts).toHaveLength(1);
    expect(mon).toMatchObject({ hours: 12, overtimeHours: 8 });
  });

  it('formats money', () => {
    expect(formatMoney(123450)).toBe('$1,234.50');
  });
});

describe('usFederalHolidays', () => {
  it('lists the 11 federal holidays on their real dates', () => {
    const h = usFederalHolidays(2026);
    expect(h).toHaveLength(11);
    const byName = Object.fromEntries(h.map((x) => [x.name, x.date]));
    expect(byName).toMatchObject({
      'Martin Luther King Jr. Day': '2026-01-19',
      "Presidents' Day": '2026-02-16',
      'Memorial Day': '2026-05-25',
      'Labor Day': '2026-09-07',
      'Columbus Day': '2026-10-12',
      'Thanksgiving Day': '2026-11-26',
      'Independence Day': '2026-07-04',
    });
    expect(usFederalHolidays(2027).find((x) => x.name === 'Thanksgiving Day')?.date).toBe('2027-11-25');
  });
});
