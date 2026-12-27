/** Something drawn in a day column, in minutes from midnight. */
export interface CardSpan {
  startMinute: number;
  endMinute: number;
  /** How much of its top must stay uncovered: hours, names and buttons, as minutes of height. */
  needMinutes: number;
}

export interface CardPlacement<T> {
  item: T;
  /** The names go in lane `lane` (0-based) of `lanes` equal parts of the column. */
  lane: number;
  lanes: number;
  /** The card's box carries on to the right edge, behind the cards on top of it. */
  extends: boolean;
  /** Steps in from the left, so the edge of the card behind still shows. */
  inset: number;
  /** Drawing order: higher goes on top. */
  order: number;
  /** Minutes from the start until another card covers this one. */
  clearMinutes: number;
}

/**
 * Lay out a day's cards in layers. The earlier (or longer) card keeps the full width and a later
 * one sits on top at its own hours. Only cards that start too close together, where one would
 * cover another's names, share the width. Output keeps the input order.
 */
export function layoutCards<T extends CardSpan>(items: T[]): CardPlacement<T>[] {
  const order = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.startMinute - b.item.startMinute || b.item.endMinute - a.item.endMinute || a.index - b.index);
  const namesEnd = (i: T) => Math.min(i.startMinute + i.needMinutes, i.endMinute);

  // A group is a run of cards whose names are chained together; its cards split the width.
  const placed: (CardPlacement<T> & { index: number; group: number })[] = [];
  let group = 0;
  let groupNamesEnd = -Infinity;
  let laneEnds: number[] = [];
  const close = () => {
    for (const p of placed) if (p.group === group) p.lanes = laneEnds.length;
    group += 1;
    groupNamesEnd = -Infinity;
    laneEnds = [];
  };
  for (const { item, index } of order) {
    if (item.startMinute >= groupNamesEnd) close();
    const free = laneEnds.findIndex((end) => end <= item.startMinute);
    const lane = free === -1 ? laneEnds.length : free;
    laneEnds[lane] = namesEnd(item);
    groupNamesEnd = Math.max(groupNamesEnd, namesEnd(item));
    placed.push({ item, index, group, lane, lanes: 1, extends: true, inset: 0, order: placed.length, clearMinutes: item.endMinute - item.startMinute });
  }
  close();

  for (const p of placed) {
    const { startMinute, endMinute } = p.item;
    const under = placed.slice(0, p.order).filter((o) => o.item.endMinute > startMinute);
    p.extends = !under.some((o) => o.group === p.group && o.lane > p.lane);
    p.inset = Math.max(0, ...under.filter((o) => o.lane / o.lanes === p.lane / p.lanes).map((o) => o.inset + 1));
    const cover = placed.slice(p.order + 1).find((o) => o.item.startMinute < endMinute && (o.group !== p.group || o.lane === p.lane));
    if (cover) p.clearMinutes = cover.item.startMinute - startMinute;
  }

  const out: CardPlacement<T>[] = new Array(items.length);
  for (const { index, group: _group, ...p } of placed) out[index] = p;
  return out;
}
