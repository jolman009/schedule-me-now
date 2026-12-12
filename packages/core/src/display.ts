import { MINUTES_PER_DAY, SITE_TZ, toLocal, toMs, localDayLengthMinutes } from './time';
import { Issue } from './validation';

export interface DaySegment {
  localDate: string;
  /** Wall-clock minutes after local midnight (0–1440) — for positioning on a 24h grid. */
  startMinute: number;
  endMinute: number;
  /** Real elapsed minutes in this piece (DST-aware). */
  realMinutes: number;
  continuesFromPrevDay: boolean;
  continuesToNextDay: boolean;
}

/**
 * Split a real interval into one piece per local calendar day so overnight
 * shifts render across BOTH days (e.g. Sat 8pm–12am and Sun 12am–8am).
 */
export function splitByLocalDay(start: number | Date, end: number | Date, tz = SITE_TZ): DaySegment[] {
  const s = toMs(start);
  const e = toMs(end);
  const out: DaySegment[] = [];
  let cursor = s;
  while (cursor < e) {
    const local = toLocal(cursor, tz);
    const nextMidnight = local.startOf('day').plus({ days: 1 }).startOf('day').toMillis();
    const pieceEnd = Math.min(e, nextMidnight);
    const pe = toLocal(pieceEnd, tz);
    out.push({
      localDate: local.toISODate()!,
      startMinute: local.hour * 60 + local.minute,
      endMinute: pieceEnd === nextMidnight ? MINUTES_PER_DAY : pe.hour * 60 + pe.minute,
      realMinutes: Math.round((pieceEnd - cursor) / 60000),
      continuesFromPrevDay: cursor !== s,
      continuesToNextDay: pieceEnd < e,
    });
    cursor = pieceEnd;
  }
  return out;
}

/** Label for DST days so the UI can show "23-hour day" / "25-hour day". */
export function dstDayLabel(localDate: string, tz = SITE_TZ): string | null {
  const len = localDayLengthMinutes(localDate, tz);
  if (len === 1380) return 'DST starts: 23-hour day';
  if (len === 1500) return 'DST ends: 25-hour day';
  return null;
}

/** Validate actual start/end against the template's early-start policy. */
export function validateActualTimes(params: {
  officialStart: number | Date;
  officialEnd: number | Date;
  actualStart?: number | Date | null;
  actualEnd?: number | Date | null;
  earlyStartAllowed: boolean;
  maxEarlyStartMinutes: number;
}): Issue[] {
  const issues: Issue[] = [];
  const os = toMs(params.officialStart);
  const oe = toMs(params.officialEnd);
  const as = params.actualStart != null ? toMs(params.actualStart) : os;
  const ae = params.actualEnd != null ? toMs(params.actualEnd) : oe;
  if (ae <= as) {
    issues.push({ code: 'DOUBLE_BOOKED', severity: 'error', message: 'Actual end must be after actual start' });
    return issues;
  }
  const early = (os - as) / 60000;
  if (early > 0) {
    if (!params.earlyStartAllowed) {
      issues.push({
        code: 'OVERTIME',
        severity: 'warning',
        message: `Early start on a shift that doesn't normally allow it (${Math.round(early)} min) — pay/overtime review`,
      });
    } else if (early > params.maxEarlyStartMinutes) {
      issues.push({
        code: 'OVERTIME',
        severity: 'warning',
        message: `Early start of ${Math.round(early / 6) / 10}h exceeds the usual ${params.maxEarlyStartMinutes / 60}h`,
      });
    }
  }
  return issues;
}

/** Where a block sits in a day column: lane `lane` (0-based) of `lanes` side-by-side lanes. */
export interface LanePlacement<T> {
  item: T;
  lane: number;
  lanes: number;
}

/**
 * Lay out blocks that share a day column so concurrent ones sit side by side
 * instead of on top of each other (like a calendar app). Blocks that overlap in
 * time, directly or through a chain of overlaps, form a group; each block gets
 * the first lane that's free when it starts, and every block in a group is drawn
 * at the group's width (1 / lanes). Blocks that only touch (one ends as the next
 * starts, like a shift handoff) don't overlap. Output keeps the input order.
 */
export function layoutLanes<T extends { startMinute: number; endMinute: number }>(items: T[]): LanePlacement<T>[] {
  const order = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.startMinute - b.item.startMinute || b.item.endMinute - a.item.endMinute || a.index - b.index);
  const out: LanePlacement<T>[] = new Array(items.length);
  let group: { index: number; lane: number }[] = [];
  let laneEnds: number[] = [];
  let groupEnd = -Infinity;
  const close = () => {
    for (const g of group) out[g.index] = { item: items[g.index], lane: g.lane, lanes: laneEnds.length };
    group = [];
    laneEnds = [];
  };
  for (const { item, index } of order) {
    if (item.startMinute >= groupEnd) {
      close();
      groupEnd = -Infinity;
    }
    let lane = laneEnds.findIndex((end) => end <= item.startMinute);
    if (lane === -1) lane = laneEnds.push(item.endMinute) - 1;
    else laneEnds[lane] = item.endMinute;
    group.push({ index, lane });
    groupEnd = Math.max(groupEnd, item.endMinute);
  }
  close();
  return out;
}
