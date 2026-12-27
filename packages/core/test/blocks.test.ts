import { describe, expect, it } from 'vitest';
import { compactRange, defaultAddTarget, groupShiftBlocks, rowNames, type BlockShift } from '../src';

const at = (h: number) => new Date(Date.UTC(2026, 0, 5, h));
const shift = (id: string, startH: number, endH: number, people: string[], extra: Partial<BlockShift> = {}): BlockShift => ({
  id,
  name: `Shift ${id}`,
  startUtc: at(startH).toISOString(),
  endUtc: at(endH).toISOString(),
  headcount: 1,
  assignments: people.map((name) => ({ id: `${id}-${name}`, status: 'ASSIGNED', worker: { id: name, name, color: '#bfdbfe' } })),
  ...extra,
});

describe('groupShiftBlocks: everyone working the same hours', () => {
  it('puts same-hours shifts for different jobs on one card', () => {
    const [b, ...rest] = groupShiftBlocks([
      shift('c', 9, 17, ['Maria'], { position: { name: 'Cashier' } }),
      shift('s', 9, 17, ['James'], { name: 'Stocker' }),
    ]);
    expect(rest).toEqual([]);
    expect(b.rows.map((r) => [r.kind, r.shiftId, r.job])).toEqual([['person', 'c', 'Cashier'], ['person', 's', 'Stocker']]);
    expect(b.working).toBe(2);
  });

  it('matches a Date with the equivalent ISO string', () => {
    expect(groupShiftBlocks([shift('a', 9, 17, []), shift('b', 9, 17, [], { startUtc: at(9), endUtc: at(17) })])).toHaveLength(1);
  });

  it('keeps same start, different end apart, in time order', () => {
    const blocks = groupShiftBlocks([shift('late', 13, 17, []), shift('long', 9, 17, []), shift('short', 9, 13, [])]);
    expect(blocks.map((b) => b.shifts[0].id)).toEqual(['short', 'long', 'late']);
  });

  it('shows remaining spots as one OPEN row', () => {
    const [b] = groupShiftBlocks([shift('a', 9, 17, ['Maria'], { headcount: 3 })]);
    expect(b.openSpots).toBe(2);
    expect(b.rows).toHaveLength(2);
    expect(b.rows[1]).toMatchObject({ kind: 'open', shiftId: 'a', spots: 2 });
  });

  it('treats a call-out as an open spot', () => {
    const s = shift('a', 9, 17, ['Maria']);
    s.assignments[0].status = 'CALLED_OUT';
    const [b] = groupShiftBlocks([s]);
    expect([b.working, b.openSpots, b.rows.map((r) => r.kind)]).toEqual([0, 1, ['open']]);
  });

  it('has no OPEN row when overfilled', () => {
    const [b] = groupShiftBlocks([shift('a', 9, 17, ['Maria', 'James'])]);
    expect([b.openSpots, b.rows.length]).toEqual([0, 2]);
  });
});

describe('defaultAddTarget: which shift a new person joins', () => {
  it('is the first shift with an open spot, else the first', () => {
    const [mixed] = groupShiftBlocks([shift('full', 9, 17, ['Maria']), shift('open', 9, 17, [])]);
    const [full] = groupShiftBlocks([shift('one', 9, 17, ['Maria']), shift('two', 9, 17, ['James'])]);
    expect([defaultAddTarget(mixed), defaultAddTarget(full)]).toEqual(['open', 'one']);
  });
});

describe('rowNames: short names that stay clear', () => {
  it('uses first names, but full names for people who share one', () => {
    const [b] = groupShiftBlocks([shift('a', 9, 17, ['Maria Lopez', 'James Hall', 'Maria Gray'], { headcount: 4 })]);
    expect(rowNames(b.rows)).toEqual(['Maria Lopez', 'James', 'Maria Gray', 'OPEN']);
  });
  it('also uses full names when the same first name is on another card', () => {
    const blocks = groupShiftBlocks([shift('a', 0, 8, ['Test Worker 1', 'Joel Guzman']), shift('b', 8, 16, ['Test Worker 2']), shift('c', 16, 20, ['Joel Guzman'])]);
    const everyone = blocks.flatMap((b) => b.rows);
    expect(blocks.map((b) => rowNames(b.rows, everyone))).toEqual([['Test Worker 1', 'Joel'], ['Test Worker 2'], ['Joel']]);
  });
});

describe('compactRange: hours in a few characters', () => {
  const tz = 'UTC';
  const t = (h: number, m = 0) => Date.UTC(2026, 0, 5, h, m);
  it('drops zero minutes and a repeated a/p', () => {
    expect(compactRange(t(13), t(17), tz)).toBe('1–5p');
    expect(compactRange(t(9), t(17), tz)).toBe('9a–5p');
    expect(compactRange(t(9, 30), t(11), tz)).toBe('9:30–11a');
    expect(compactRange(t(20), t(32), tz)).toBe('8p–8a');
  });
  it('keeps both a/p marks when it runs past midnight or a full half day', () => {
    expect(compactRange(t(23), t(47), tz)).toBe('11p–11p');
  });
});

describe('jobs with the same position in one block', () => {
  it('adds the shift name so the two can be told apart', () => {
    const position = { name: 'Cashier' };
    const [b] = groupShiftBlocks([shift('f', 9, 17, ['Maria'], { name: 'Front register', position }), shift('d', 9, 17, ['James'], { name: 'Drive-thru', position }), shift('s', 9, 17, ['Ana'], { name: 'Stocker' })]);
    expect(b.rows.map((r) => r.job)).toEqual(['Cashier (Front register)', 'Cashier (Drive-thru)', 'Stocker']);
  });
});
