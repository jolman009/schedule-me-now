import { describe, expect, it } from 'vitest';
import { layoutCards } from '../src';

/** Hours in, with `need` = hours of height the card's names and button take up. */
const card = (id: string, start: number, end: number, need = 2.5) => ({ id, startMinute: start * 60, endMinute: end * 60, needMinutes: need * 60 });
const layout = (...cards: ReturnType<typeof card>[]) => Object.fromEntries(layoutCards(cards).map(({ item, ...p }) => [item.id, p]));

describe('layoutCards: overlapping cards in one day column', () => {
  it('keeps the main card full width under a short support shift', () => {
    const { main, support } = layout(card('main', 0, 8), card('support', 6, 8));
    expect(main).toMatchObject({ lane: 0, lanes: 1, inset: 0, extends: true, clearMinutes: 360 });
    expect(support).toMatchObject({ lane: 0, lanes: 1, inset: 1, extends: true, clearMinutes: 120 });
    expect(support.order).toBeGreaterThan(main.order);
  });

  it('puts the later card of a handoff overlap on top', () => {
    const { day, evening } = layout(card('day', 9, 17), card('evening', 13, 21));
    expect([day.lanes, evening.lanes, evening.inset]).toEqual([1, 1, 1]);
    expect(evening.order).toBeGreaterThan(day.order);
  });

  it('gives a card that starts at the same time the right half, over the longer one', () => {
    const { short, long } = layout(card('short', 8, 10), card('long', 8, 16));
    expect(long).toMatchObject({ lane: 0, lanes: 2, extends: true });
    expect(short).toMatchObject({ lane: 1, lanes: 2, extends: true });
    expect(short.order).toBeGreaterThan(long.order);
  });

  it('shares the width when a start would cover names or the add button', () => {
    expect(layout(card('a', 8, 16), card('b', 9, 17)).b).toMatchObject({ lane: 1, lanes: 2 });
    expect(layout(card('a', 8, 16, 4), card('b', 11, 17)).b).toMatchObject({ lane: 1, lanes: 2 });
    expect(layout(card('a', 8, 16, 3), card('b', 11, 17)).b).toMatchObject({ lane: 0, lanes: 1 });
  });

  it('back-to-back shifts do not affect each other', () => {
    const p = layout(card('a', 0, 8), card('b', 8, 16));
    expect(p.b).toMatchObject({ lanes: 1, inset: 0 });
    expect(p.a.clearMinutes).toBe(480);
  });

  it('steps in once per card underneath, and resets when they are over', () => {
    const p = layout(card('a', 0, 12), card('b', 3, 12), card('c', 6, 12), card('d', 12, 20));
    expect(['a', 'b', 'c', 'd'].map((k) => p[k].inset)).toEqual([0, 1, 2, 0]);
  });

  it('never covers names or buttons, whatever the hours', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 500; round++) {
      const cards = Array.from({ length: 2 + rnd(6) }, (_, i) => {
        const start = rnd(44) / 2;
        return card(String(i), start, Math.min(24, start + 0.5 + rnd(20) / 2), 1 + rnd(5) / 2);
      });
      const placed = layoutCards(cards);
      for (const under of placed)
        for (const over of placed) {
          if (over.order <= under.order) continue;
          const namesEnd = Math.min(under.item.startMinute + under.item.needMinutes, under.item.endMinute);
          const sameTime = over.item.startMinute < namesEnd && under.item.startMinute < over.item.endMinute;
          const names = [under.lane / under.lanes, (under.lane + 1) / under.lanes];
          const box = [over.lane / over.lanes, over.extends ? 1 : (over.lane + 1) / over.lanes];
          expect(sameTime && box[0] < names[1] - 1e-9 && names[0] < box[1] - 1e-9, JSON.stringify(cards)).toBe(false);
        }
    }
  });

  it('keeps the order it was given, and handles an empty day', () => {
    expect(layoutCards([card('late', 9, 12), card('early', 6, 12)]).map((p) => p.item.id)).toEqual(['late', 'early']);
    expect(layoutCards([])).toEqual([]);
  });
});

