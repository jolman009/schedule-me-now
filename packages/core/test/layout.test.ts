import { describe, expect, it } from 'vitest';
import { layoutLanes } from '../src';

const b = (id: string, startH: number, endH: number) => ({ id, startMinute: startH * 60, endMinute: endH * 60 });
const placed = (items: ReturnType<typeof b>[]) =>
  Object.fromEntries(layoutLanes(items).map((p) => [p.item.id, `${p.lane}/${p.lanes}`]));

describe('layoutLanes: concurrent shifts in one day column', () => {
  it('a lone shift takes the full width', () => {
    expect(placed([b('day', 8, 20)])).toEqual({ day: '0/1' });
  });

  it('back-to-back shifts (a handoff) stay full width', () => {
    expect(placed([b('night', 0, 8), b('day', 8, 20), b('eve', 20, 24)])).toEqual({ night: '0/1', day: '0/1', eve: '0/1' });
  });

  it('two shifts at the same time sit side by side', () => {
    expect(placed([b('cashier', 9, 17), b('stocker', 9, 17)])).toEqual({ cashier: '0/2', stocker: '1/2' });
  });

  it('three concurrent shifts in one block get three lanes', () => {
    expect(placed([b('a', 8, 20), b('b', 8, 20), b('c', 12, 16)])).toEqual({ a: '0/3', b: '1/3', c: '2/3' });
  });

  it('a lane frees up when its shift ends', () => {
    // a 8–20 runs all day; b 9–12 then c 13–17 can share the second lane.
    expect(placed([b('a', 8, 20), b('b', 9, 12), b('c', 13, 17)])).toEqual({ a: '0/2', b: '1/2', c: '1/2' });
  });

  it('only the shifts that overlap are narrowed', () => {
    expect(placed([b('night', 0, 8), b('day1', 8, 20), b('day2', 10, 14), b('eve', 20, 24)])).toEqual({
      night: '0/1',
      day1: '0/2',
      day2: '1/2',
      eve: '0/1',
    });
  });

  it('keeps the input order', () => {
    const items = [b('late', 12, 16), b('early', 8, 13)];
    expect(layoutLanes(items).map((p) => p.item.id)).toEqual(['late', 'early']);
  });

  it('handles an empty day', () => {
    expect(layoutLanes([])).toEqual([]);
  });
});
