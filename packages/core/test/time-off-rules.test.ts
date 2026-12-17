import { describe, expect, it } from 'vitest';
import { DEFAULT_TIME_OFF_RULES, TimeOffRules, checkTimeOff, countedDates, leaveBalances, withDefaults } from '../src';

const rules = (over: Partial<TimeOffRules> = {}): TimeOffRules =>
  withDefaults({
    allowances: { ...DEFAULT_TIME_OFF_RULES.allowances, VACATION: 10, SICK: 5 },
    noticeDays: { ...DEFAULT_TIME_OFF_RULES.noticeDays, VACATION: 14, SICK: 3 },
    ...over,
  });
const codes = (xs: { code: string }[]) => xs.map((x) => x.code);

describe('counting days', () => {
  it('counts every day by default, or only weekdays', () => {
    // Fri Jan 2 to Mon Jan 5, 2026
    expect(countedDates('2026-01-02', '2026-01-05', { countDays: 'all' })).toHaveLength(4);
    expect(countedDates('2026-01-02', '2026-01-05', { countDays: 'weekdays' })).toEqual(['2026-01-02', '2026-01-05']);
  });
});

describe('leaveBalances', () => {
  const records = [
    { type: 'VACATION', status: 'APPROVED', startDate: '2026-03-02', endDate: '2026-03-04' },
    { type: 'VACATION', status: 'PENDING', startDate: '2026-06-01', endDate: '2026-06-02' },
    { type: 'VACATION', status: 'DENIED', startDate: '2026-07-01', endDate: '2026-07-09' },
    { type: 'VACATION', status: 'CANCELLED', startDate: '2026-08-01', endDate: '2026-08-09' },
    // Crosses into the next year: 2 days in 2026, 2 in 2027.
    { type: 'VACATION', status: 'APPROVED', startDate: '2026-12-30', endDate: '2027-01-02' },
    { type: 'PERSONAL', status: 'APPROVED', startDate: '2026-02-02', endDate: '2026-02-02' },
  ];
  it('counts approved as used and pending separately, ignoring denied and cancelled', () => {
    const b = leaveBalances(rules(), records, 2026);
    expect(b.find((x) => x.type === 'VACATION')).toEqual({ type: 'VACATION', allowance: 10, used: 5, pending: 2, left: 3 });
    expect(b.find((x) => x.type === 'PERSONAL')).toEqual({ type: 'PERSONAL', allowance: null, used: 1, pending: 0, left: null });
  });
  it('splits a request across years', () => {
    expect(leaveBalances(rules(), records, 2027).find((x) => x.type === 'VACATION')?.used).toBe(2);
  });
});

describe('checkTimeOff', () => {
  const taken = [{ id: 'a', type: 'VACATION', status: 'APPROVED', startDate: '2026-03-02', endDate: '2026-03-09' }];
  it('is quiet with no rules set', () => {
    expect(checkTimeOff(DEFAULT_TIME_OFF_RULES, { type: 'VACATION', startDate: '2026-01-02', endDate: '2026-02-20' }, [], '2026-01-01')).toEqual([]);
  });
  it('warns when a request goes over what is left', () => {
    const w = checkTimeOff(rules(), { type: 'VACATION', startDate: '2026-05-01', endDate: '2026-05-03' }, taken, '2026-01-01');
    expect(w).toEqual([{ code: 'OVER_ALLOWANCE', message: 'You have 2 vacation days left for 2026 and this asks for 3.' }]);
    expect(checkTimeOff(rules(), { type: 'VACATION', startDate: '2026-05-01', endDate: '2026-05-02' }, taken, '2026-01-01')).toEqual([]);
  });
  it('does not count a pending request against itself', () => {
    const pending = { id: 'p', type: 'VACATION', status: 'PENDING', startDate: '2026-05-01', endDate: '2026-05-02' };
    expect(checkTimeOff(rules(), pending, [...taken, pending], '2026-01-01')).toEqual([]);
  });
  it('words messages for an admin', () => {
    const w = checkTimeOff(rules(), { type: 'VACATION', startDate: '2026-05-01', endDate: '2026-05-05' }, taken, '2026-01-01', { you: false, name: 'Ann' });
    expect(w[0].message).toBe('Ann has 2 vacation days left for 2026 and this asks for 5.');
  });
  it('warns about short notice, but never for sick or bereavement leave', () => {
    expect(checkTimeOff(rules(), { type: 'VACATION', startDate: '2026-01-10', endDate: '2026-01-10' }, [], '2026-01-01')).toEqual([
      { code: 'SHORT_NOTICE', message: 'Vacation needs 14 days’ notice; this starts in 9 days.' },
    ]);
    expect(checkTimeOff(rules(), { type: 'SICK', startDate: '2026-01-01', endDate: '2026-01-01' }, [], '2026-01-01')).toEqual([]);
  });
  it('warns about blackout dates for planned leave only', () => {
    const r = rules({ blackouts: [{ start: '2026-12-20', end: '2026-12-31', label: 'Holiday rush' }] });
    expect(codes(checkTimeOff(r, { type: 'PERSONAL', startDate: '2026-12-31', endDate: '2027-01-02' }, [], '2026-01-01'))).toEqual(['BLACKOUT']);
    expect(checkTimeOff(r, { type: 'PERSONAL', startDate: '2026-12-31', endDate: '2026-12-31' }, [], '2026-01-01')[0].message).toBe(
      'It overlaps Holiday rush (Dec 20 to Dec 31).',
    );
    expect(checkTimeOff(r, { type: 'BEREAVEMENT', startDate: '2026-12-24', endDate: '2026-12-26' }, [], '2026-01-01')).toEqual([]);
  });
  it('checks each year of a request that crosses New Year', () => {
    const full = [{ id: 'x', type: 'VACATION', status: 'APPROVED', startDate: '2026-02-01', endDate: '2026-02-10' }];
    const w = checkTimeOff(rules(), { type: 'VACATION', startDate: '2026-12-31', endDate: '2027-01-01' }, full, '2026-01-01');
    expect(w).toEqual([{ code: 'OVER_ALLOWANCE', message: 'You have 0 vacation days left for 2026 and this asks for 1.' }]);
  });
});
