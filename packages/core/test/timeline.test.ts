import { describe, expect, it } from 'vitest';
import { computeCoverage, coverageDays, dayFilled, placeBars, weekTimeline, type PeopleShift, type PeopleWorker } from '../src';

const tz = 'UTC';
const opts = { tz, weekStartsOn: 1, overtimeWeeklyHours: 40 };
const WEEK = '2026-01-05'; // a Monday
const at = (day: number, h: number) => new Date(Date.UTC(2026, 0, 5 + day, h)).toISOString();
const worker = (id: string, extra: Partial<PeopleWorker> = {}): PeopleWorker => ({ id, name: id, color: '#fff', active: true, maxWeeklyHours: 0, timeOff: [], ...extra });
const shift = (id: string, day: number, from: number, to: number, people: string[], extra: Partial<PeopleShift> = {}): PeopleShift => ({
  id, name: `Shift ${id}`, localDate: at(day, 0).slice(0, 10), startUtc: at(day, from), endUtc: at(day, to), headcount: Math.max(1, people.length),
  assignments: people.map((p) => ({ id: `${id}-${p}`, workerId: p, status: 'ASSIGNED' as const })), ...extra,
});
const brief = (bars: { shiftId: string; startMinute: number; endMinute: number }[]) => bars.map((b) => `${b.shiftId} ${b.startMinute / 60}-${b.endMinute / 60}`);

describe('weekTimeline: a row per person, bars at their real hours', () => {
  it('puts people who work at the same time on their own rows', () => {
    const w = weekTimeline(WEEK, [shift('night', 0, 0, 8, ['Ana']), shift('support', 0, 6, 8, ['Ben'])], [worker('Ana'), worker('Ben')], opts);
    expect(w.rows.map((r) => [r.worker.id, brief(r.bars[0])])).toEqual([['Ana', ['night 0-8']], ['Ben', ['support 6-8']]]);
  });

  it('runs an overnight shift across midnight and labels the longer part', () => {
    const [ana] = weekTimeline(WEEK, [shift('n', 0, 20, 32, ['Ana'])], [worker('Ana')], opts).rows;
    expect(ana.bars[0]).toMatchObject([{ startMinute: 1200, endMinute: 1440, fromPrevDay: false, toNextDay: true, labelled: false }]);
    expect(ana.bars[1]).toMatchObject([{ startMinute: 0, endMinute: 480, fromPrevDay: true, toNextDay: false, labelled: true }]);
  });

  it('shows the end of a shift that began the week before, and only this week of one that runs over', () => {
    const w = weekTimeline(WEEK, [shift('old', -1, 20, 32, ['Ana']), shift('last', 6, 20, 32, ['Ana'])], [worker('Ana')], opts);
    expect(brief(w.rows[0].bars[0])).toEqual(['old 0-8']);
    expect(w.rows[0].bars[6]).toMatchObject([{ shiftId: 'last', labelled: true, toNextDay: true }]);
  });

  it('keeps a row for an inactive worker finishing last week’s shift', () => {
    const w = weekTimeline(WEEK, [shift('old', -1, 20, 32, ['Ana'])], [worker('Ana', { active: false }), worker('Gone', { active: false })], opts);
    expect(w.rows.map((r) => r.worker.id)).toEqual(['Ana']);
  });

  it('puts unfilled spots in the open row, including last week’s overnight', () => {
    const w = weekTimeline(WEEK, [shift('old', -1, 20, 32, []), shift('a', 1, 9, 17, ['Ana'], { headcount: 3 })], [worker('Ana')], opts);
    expect(w.open[0]).toMatchObject([{ shiftId: 'old', spots: 1 }]);
    expect(w.open[1]).toMatchObject([{ shiftId: 'a', spots: 2 }]);
  });

  it('marks called-out, double-booked and time-off shifts, and early starts', () => {
    const early = shift('e', 1, 8, 16, ['Ana']);
    early.assignments[0].actualStartUtc = at(1, 6);
    const out = shift('out', 2, 8, 16, ['Ana']);
    out.assignments[0].status = 'CALLED_OUT';
    const [ana] = weekTimeline(WEEK, [shift('x', 0, 8, 16, ['Ana']), shift('y', 0, 15, 20, ['Ana']), early, out, shift('off', 4, 8, 16, ['Ana'])],
      [worker('Ana', { timeOff: [{ startUtc: at(4, 0), endUtc: at(5, 0) }] })], opts).rows;
    expect(ana.bars[0].map((b) => b.doubleBooked)).toEqual([true, true]);
    expect(ana.bars[1].map((b) => [b.kind, b.startMinute / 60, b.endMinute / 60])).toEqual([['early', 6, 8], ['person', 8, 16]]);
    expect(ana.bars[2][0].calledOut).toBe(true);
    expect(ana.bars[4][0].duringTimeOff).toBe(true);
    expect(ana.days[4].timeOff).toBe(true);
  });
});

describe('coverageDays: how many are on site through each day', () => {
  const cov = (iv: [string, number, number, number][], required?: { start: number; end: number }[]) =>
    computeCoverage(iv.map(([id, d, s, e]) => ({ id, start: new Date(at(d, s)), end: new Date(at(d, e)) })), new Date(at(0, 0)), new Date(at(7, 8)), required ? { required } : {});
  const show = (days: ReturnType<typeof coverageDays>, d: number) => days[d].map((p) => `${p.startMinute / 60}-${p.endMinute / 60} ${p.kind === 'on' ? p.count : p.kind}`);

  it('counts people, joins a handoff with the same count, and shows gaps', () => {
    const days = coverageDays(cov([['a', 0, 0, 8], ['b', 0, 6, 8], ['c', 0, 8, 20]]), WEEK, tz);
    expect(days).toHaveLength(7);
    expect(show(days, 0)).toEqual(['0-6 1', '6-8 2', '8-20 1', '20-24 gap']);
    expect(show(days, 6)).toEqual(['0-24 gap']);
  });

  it('shows closed hours as closed, not a gap', () => {
    const days = coverageDays(cov([['a', 0, 9, 12]], [{ start: Date.parse(at(0, 9)), end: Date.parse(at(0, 17)) }]), WEEK, tz);
    expect(show(days, 0)).toEqual(['0-9 closed', '9-12 1', '12-17 gap', '17-24 closed']);
  });
});

describe('dayFilled: a day with no gaps and no open spots', () => {
  /** Which days of the week are filled, with coverage worked out from the same shifts. */
  const filled = (shifts: PeopleShift[], required?: { start: number; end: number }[]) => {
    const on = shifts.flatMap((s) => s.assignments.filter((a) => a.status === 'ASSIGNED').map((a) => ({ id: a.id, start: new Date(s.startUtc), end: new Date(s.endUtc) })));
    const cover = coverageDays(computeCoverage(on, new Date(at(0, 0)), new Date(at(7, 8)), required ? { required } : {}), WEEK, tz);
    const { open } = weekTimeline(WEEK, shifts, [worker('Ana'), worker('Ben')], opts);
    return cover.map((parts, i) => dayFilled(parts, open[i])).flatMap((yes, i) => (yes ? [i] : []));
  };
  const hours = (day: number, from: number, to: number) => ({ start: Date.parse(at(day, from)), end: Date.parse(at(day, to)) });

  it('needs every minute covered, counting an overnight shift from the day before', () => {
    expect(filled([shift('a', 0, 0, 20, ['Ana']), shift('n', 0, 20, 32, ['Ben']), shift('b', 1, 8, 24, ['Ana'])])).toEqual([0, 1]);
    expect(filled([shift('a', 0, 0, 20, ['Ana']), shift('b', 0, 21, 24, ['Ben'])])).toEqual([]);
  });

  it('is not filled while a shift still needs someone, even with no gap', () => {
    expect(filled([shift('a', 0, 0, 24, ['Ana'], { headcount: 2 })])).toEqual([]);
    expect(filled([shift('a', 0, 0, 24, ['Ana', 'Ben'], { headcount: 2 })])).toEqual([0]);
  });

  it('is not filled on either day of an open overnight shift', () => {
    expect(filled([shift('a', 0, 0, 24, ['Ana']), shift('b', 1, 0, 24, ['Ana']), shift('n', 0, 20, 32, [])])).toEqual([]);
  });

  it('is not filled when someone called out and left a gap', () => {
    const out = shift('b', 0, 12, 24, ['Ben']);
    out.assignments[0].status = 'CALLED_OUT';
    expect(filled([shift('a', 0, 0, 12, ['Ana']), out])).toEqual([]);
  });

  it('ignores closed hours, but a day with nobody working is not filled', () => {
    expect(filled([shift('a', 0, 9, 17, ['Ana'])], [hours(0, 9, 17)])).toEqual([0]);
  });
});

describe('placeBars: hours are always readable', () => {
  const bar = (from: number, to: number, label = '8a–4p') => ({ startMinute: from * 60, endMinute: to * 60, label });
  const text = (l: string) => l.length * 7 + 8;
  const place = (bars: ReturnType<typeof bar>[], width = 168) => placeBars(bars, width, text);

  it('writes hours inside a bar that has room, else beside it on the side that fits', () => {
    expect(place([bar(8, 16)])[0]).toMatchObject({ side: 'inside', lane: 0, from: 480, to: 960 });
    expect(place([bar(6, 8, '6–8a')])[0]).toMatchObject({ side: 'right', from: 360 });
    expect(place([bar(22, 24, '10p–12a')])[0]).toMatchObject({ side: 'left', to: 1440 });
  });

  it('moves a bar to a second line only when it or its hours would run into another', () => {
    expect(place([bar(6, 8, '6–8a'), bar(16, 24)]).map((p) => p.lane)).toEqual([0, 0]);
    expect(place([bar(6, 8, '6–8a'), bar(9, 17)]).map((p) => p.lane)).toEqual([0, 1]);
    expect(place([bar(8, 16), bar(12, 20)]).map((p) => p.lane)).toEqual([0, 1]);
    expect(place([bar(0, 8), bar(8, 16)]).map((p) => p.lane)).toEqual([0, 0]);
  });

  it('never overlaps on a line or leaves the day, whatever the hours and width', () => {
    let seed = 11;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 500; round++) {
      const bars = Array.from({ length: 1 + rnd(6) }, () => {
        const s = rnd(47) / 2;
        return bar(s, Math.min(24, s + 0.5 + rnd(24) / 2), ['6–8a', '10:30a–2p', '', '8a–4p'][rnd(4)]);
      });
      const placed = place(bars, 110 + rnd(200));
      placed.forEach((p, i) => {
        expect(p.from).toBeGreaterThanOrEqual(0);
        expect(p.to).toBeLessThanOrEqual(1440);
        expect(p.from <= bars[i].startMinute && p.to >= bars[i].endMinute).toBe(true);
        placed.forEach((q, j) => i < j && p.lane === q.lane && expect(p.to <= q.from + 1e-6 || q.to <= p.from + 1e-6, JSON.stringify(bars)).toBe(true));
      });
    }
  });
});
