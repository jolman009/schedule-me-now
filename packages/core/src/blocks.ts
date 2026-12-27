import { DateTime } from 'luxon';

/**
 * Blocks of time for the schedule: every shift with exactly the same hours shares one card,
 * with a row for each person on it. The shifts themselves stay separate (each keeps its own
 * job, break and pay); this only decides how they're shown.
 */

export interface BlockShift {
  id: string;
  name: string;
  startUtc: string | Date;
  endUtc: string | Date;
  headcount: number;
  position?: { name: string } | null;
  assignments: { id: string; status: string; worker: { id: string; name: string; color: string } }[];
}

export type BlockRow =
  | { kind: 'person'; key: string; shiftId: string; job: string; name: string; color: string }
  | { kind: 'open'; key: string; shiftId: string; job: string; spots: number };

export interface ShiftBlock<T> {
  key: string;
  /** Milliseconds, UTC. */
  start: number;
  end: number;
  shifts: T[];
  rows: BlockRow[];
  /** People on (call-outs don't count). */
  working: number;
  openSpots: number;
}

const toMs = (d: string | Date) => new Date(d).getTime();

/**
 * What each shift in a block is called: its position, or its name when it has none. Two shifts
 * with the same position also get their names, so they can be told apart.
 */
export function jobNames(shifts: BlockShift[]): Map<string, string> {
  const plain = (s: BlockShift) => s.position?.name ?? s.name;
  return new Map(
    shifts.map((s) => {
      const shared = shifts.some((o) => o !== s && plain(o) === plain(s) && o.name !== s.name);
      return [s.id, shared && s.name !== plain(s) ? `${plain(s)} (${s.name})` : plain(s)];
    }),
  );
}

function rowsFor(s: BlockShift, job: string): BlockRow[] {
  const people = s.assignments.filter((a) => a.status === 'ASSIGNED');
  const rows: BlockRow[] = people.map((a) => ({ kind: 'person', key: a.id, shiftId: s.id, job, name: a.worker.name, color: a.worker.color }));
  const spots = s.headcount - people.length;
  if (spots > 0) rows.push({ kind: 'open', key: `open-${s.id}`, shiftId: s.id, job, spots });
  return rows;
}

/** Group shifts with the same start and end, in time order. */
export function groupShiftBlocks<T extends BlockShift>(shifts: T[]): ShiftBlock<T>[] {
  const blocks = new Map<string, ShiftBlock<T>>();
  for (const s of shifts) {
    const start = toMs(s.startUtc);
    const end = toMs(s.endUtc);
    const key = `${start}-${end}`;
    let b = blocks.get(key);
    if (!b) blocks.set(key, (b = { key, start, end, shifts: [], rows: [], working: 0, openSpots: 0 }));
    b.shifts.push(s);
  }
  for (const b of blocks.values()) {
    const jobs = jobNames(b.shifts);
    b.rows = b.shifts.flatMap((s) => rowsFor(s, jobs.get(s.id)!));
    for (const row of b.rows) {
      if (row.kind === 'person') b.working += 1;
      else b.openSpots += row.spots;
    }
  }
  return [...blocks.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** The shift a new person joins unless told otherwise: the first with an open spot, else the first. */
export function defaultAddTarget(block: ShiftBlock<BlockShift>): string {
  return block.rows.find((r) => r.kind === 'open')?.shiftId ?? block.shifts[0].id;
}

/**
 * Short names for a block's rows, in order: first names, or full names for people who share a
 * first name with someone else. Pass everyone on screen to compare across blocks.
 */
export function rowNames(rows: BlockRow[], everyone: BlockRow[] = rows): string[] {
  const first = (name: string) => name.split(' ')[0];
  const names = [...new Set(everyone.flatMap((r) => (r.kind === 'person' ? [r.name] : [])))];
  return rows.map((r) => {
    if (r.kind === 'open') return 'OPEN';
    return names.filter((n) => first(n) === first(r.name)).length > 1 ? r.name : first(r.name);
  });
}

/** Hours in a few characters: "1–5p", "9a–5p", "9:30–11a". */
export function compactRange(start: number, end: number, tz: string): string {
  const [a, b] = [start, end].map((ms) => DateTime.fromMillis(ms, { zone: tz }));
  const clock = (d: DateTime) => d.toFormat(d.minute ? 'h:mm' : 'h');
  const half = (d: DateTime) => (d.hour < 12 ? 'a' : 'p');
  const sameHalf = half(a) === half(b) && a.hasSame(b, 'day');
  return `${clock(a)}${sameHalf ? '' : half(a)}–${clock(b)}${half(b)}`;
}
