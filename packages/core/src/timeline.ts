import type { CoverageResult } from './coverage';
import { splitByLocalDay } from './display';
import { peopleWeek, type PeopleOptions, type PeopleRow, type PeopleShift, type PeopleWorker } from './people';
import { SITE_TZ, addDays, toMs } from './time';

/**
 * The Week view: one row per person, each day drawn as a 24-hour line from midnight to midnight.
 * Everyone has their own row, so any number of people can work at once without covering each other.
 */

const DAY = 1440;

/** A shift (or an early start) on one day's line. A shift that crosses midnight has a bar in each day. */
export interface TimelineBar {
  key: string;
  shiftId: string;
  kind: 'person' | 'open' | 'early';
  name: string;
  /** The whole shift, in milliseconds (UTC). */
  start: number;
  end: number;
  /** This day's part, in minutes from midnight. */
  startMinute: number;
  endMinute: number;
  fromPrevDay: boolean;
  toNextDay: boolean;
  /** This part shows the hours (the longest one on screen). */
  labelled: boolean;
  /** Open bars: how many people are still needed. */
  spots: number;
  calledOut: boolean;
  doubleBooked: boolean;
  duringTimeOff: boolean;
}

export interface TimelineRow extends PeopleRow {
  /** One list per day of the week. */
  bars: TimelineBar[][];
}

export interface WeekTimeline {
  dates: string[];
  open: TimelineBar[][];
  rows: TimelineRow[];
}

type Entry = Pick<TimelineBar, 'key' | 'shiftId' | 'kind' | 'name' | 'start' | 'end'> & Partial<TimelineBar>;

export function weekTimeline(weekStart: string, shifts: PeopleShift[], workers: PeopleWorker[], opts: PeopleOptions): WeekTimeline {
  const tz = opts.tz ?? SITE_TZ;
  const { dates, rows } = peopleWeek(weekStart, shifts, workers, opts);

  const byDay = (entries: Entry[]): TimelineBar[][] => {
    const bars = entries.flatMap((e) => {
      const pieces = splitByLocalDay(e.start, e.end, tz).filter((p) => dates.includes(p.localDate));
      const longest = Math.max(...pieces.map((p) => p.endMinute - p.startMinute));
      const labelAt = pieces.findIndex((p) => p.endMinute - p.startMinute === longest);
      return pieces.map((p, i) => ({
        date: p.localDate,
        bar: {
          spots: 0, calledOut: false, doubleBooked: false, duringTimeOff: false, ...e,
          startMinute: p.startMinute, endMinute: p.endMinute, fromPrevDay: p.continuesFromPrevDay, toNextDay: p.continuesToNextDay, labelled: i === labelAt,
        },
      }));
    });
    return dates.map((d) => bars.filter((b) => b.date === d).map((b) => b.bar).sort((a, b) => a.startMinute - b.startMinute || b.endMinute - a.endMinute));
  };
  const base = (s: PeopleShift) => ({ shiftId: s.id, name: s.name, start: toMs(s.startUtc), end: toMs(s.endUtc) });

  return {
    dates,
    open: byDay(
      shifts.flatMap((s) => {
        const spots = s.headcount - s.assignments.filter((a) => a.status === 'ASSIGNED').length;
        return spots > 0 ? [{ ...base(s), key: s.id, kind: 'open' as const, spots }] : [];
      }),
    ),
    rows: rows.map((r) => {
      const cells = new Map(r.days.flatMap((d) => d.shifts).map((c) => [c.assignmentId, c]));
      const entries = shifts.flatMap((s) =>
        s.assignments.filter((a) => a.workerId === r.worker.id).flatMap((a): Entry[] => {
          const cell = cells.get(a.id);
          const main: Entry = {
            ...base(s), key: a.id, kind: 'person', calledOut: a.status !== 'ASSIGNED', doubleBooked: !!cell?.doubleBooked, duringTimeOff: !!cell?.duringTimeOff,
          };
          const from = a.status === 'ASSIGNED' && a.actualStartUtc != null ? toMs(a.actualStartUtc) : main.start;
          return from < main.start ? [main, { ...base(s), key: `early-${a.id}`, kind: 'early', start: from, end: main.start }] : [main];
        }),
      );
      return { ...r, bars: byDay(entries) };
    }),
  };
}

export interface CoveragePart {
  startMinute: number;
  endMinute: number;
  kind: 'on' | 'gap' | 'closed';
  /** People on site. */
  count: number;
}

/** Coverage as seven 24-hour lines: how many people are on site, where the gaps are, and closed hours. */
export function coverageDays(coverage: Pick<CoverageResult, 'segments' | 'gaps' | 'closed'>, weekStart: string, tz = SITE_TZ): CoveragePart[][] {
  const pieces = (start: number, end: number, kind: CoveragePart['kind'], count = 0) =>
    splitByLocalDay(start, end, tz).map((p) => ({ date: p.localDate, startMinute: p.startMinute, endMinute: p.endMinute, kind, count }));
  const all = [
    ...coverage.segments.filter((s) => s.count > 0).flatMap((s) => pieces(s.start, s.end, 'on', s.count)),
    ...coverage.gaps.flatMap((g) => pieces(g.start, g.end, 'gap')),
    // People can work during closed hours too; only the empty part is drawn as closed.
    ...coverage.segments
      .filter((s) => s.count === 0)
      .flatMap((s) => (coverage.closed ?? []).flatMap((c) => (Math.max(s.start, c.start) < Math.min(s.end, c.end) ? pieces(Math.max(s.start, c.start), Math.min(s.end, c.end), 'closed') : []))),
  ];
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(weekStart, i, tz);
    const day: CoveragePart[] = [];
    for (const { date: _date, ...p } of all.filter((x) => x.date === date).sort((a, b) => a.startMinute - b.startMinute)) {
      const last = day[day.length - 1];
      if (last && last.endMinute === p.startMinute && last.kind === p.kind && last.count === p.count) last.endMinute = p.endMinute;
      else day.push(p);
    }
    return day;
  });
}

/**
 * A day with nothing left to fill: people are on site, there are no gaps, and no shift touching the
 * day still needs someone. Closed hours don't count against it, but a day nobody works isn't filled.
 */
export function dayFilled(parts: CoveragePart[], open: TimelineBar[]): boolean {
  return open.length === 0 && parts.some((p) => p.kind === 'on') && !parts.some((p) => p.kind === 'gap');
}

export interface BarPlace {
  /** Line within the row (0 = first). */
  lane: number;
  /** Where the hours are written. */
  side: 'inside' | 'left' | 'right';
  /** The bar together with its hours, in minutes from midnight. */
  from: number;
  to: number;
}

/**
 * Place one row's bars on a day that is `width` pixels wide. Hours go inside a bar when they fit,
 * otherwise beside it. A bar moves to another line only if it, or its hours, would run into one
 * already there. Output keeps the input order.
 */
export function placeBars(bars: { startMinute: number; endMinute: number; label: string }[], width: number, textWidth: (label: string) => number): BarPlace[] {
  const lanes: { from: number; to: number }[][] = [];
  return bars.map(({ startMinute, endMinute, label }) => {
    const need = label ? (textWidth(label) / width) * DAY : 0;
    let place: Omit<BarPlace, 'lane'> = { side: 'inside', from: startMinute, to: endMinute };
    if (need > endMinute - startMinute) {
      const right = DAY - endMinute;
      const side = right >= need || right >= startMinute ? 'right' : 'left';
      place = side === 'right' ? { side, from: startMinute, to: Math.min(DAY, endMinute + need) } : { side, from: Math.max(0, startMinute - need), to: endMinute };
    }
    let lane = lanes.findIndex((l) => l.every((o) => place.to <= o.from || o.to <= place.from));
    if (lane === -1) lane = lanes.push([]) - 1;
    lanes[lane].push(place);
    return { lane, ...place };
  });
}
