import { DateTime } from 'luxon';
import {
  SITE_TZ,
  MINUTES_PER_DAY,
  MINUTES_PER_WEEK,
  addDays,
  addWallMinutes,
  formatHHMM,
  localWallToUtc,
  minutesBetween,
  parseHHMM,
} from './time';

/** ISO weekday: 1 = Monday … 7 = Sunday. */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export const WEEKDAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** A configurable shift template record (mirrors the ShiftTemplate DB table). */
export interface ShiftTemplateDef {
  id: string;
  name?: string;
  dayOfWeek: number; // ISO weekday the shift STARTS on (a shift belongs to its start day)
  startTime: string; // "HH:mm" local wall time
  durationMinutes: number; // nominal wall-clock duration (8h = 480, 12h = 720)
  crossesMidnight: boolean;
  earlyStartAllowed?: boolean;
  maxEarlyStartMinutes?: number;
  active?: boolean;
  /** Optional role/position the shift is for. */
  positionId?: string | null;
  /** How many people the shift needs (default 1). */
  headcount?: number;
  /** Unpaid break minutes: deducted from paid hours, not from coverage. */
  breakMinutes?: number;
}

/** A concrete shift for a specific week, with UTC instants. */
export interface ShiftInstance {
  templateId: string;
  name: string;
  localDate: string; // local start date (the day the shift belongs to)
  startUtc: Date;
  endUtc: Date;
  /** Real elapsed minutes (DST-aware). */
  durationMinutes: number;
  /** Nominal minutes from the template. */
  nominalMinutes: number;
  crossesMidnight: boolean;
}

/**
 * Default templates for the site. Used ONLY to seed the database — the app reads
 * templates from the ShiftTemplate table, so supervisors can change them.
 */
export const DEFAULT_SHIFT_TEMPLATES: ShiftTemplateDef[] = [
  { id: 'mon-day', name: 'Mon Day', dayOfWeek: 1, startTime: '08:00', durationMinutes: 480, crossesMidnight: false },
  { id: 'mon-eve', name: 'Mon Evening', dayOfWeek: 1, startTime: '16:00', durationMinutes: 480, crossesMidnight: false },
  ...[2, 3, 4, 5].flatMap((d) => {
    const n = ['', '', 'Tue', 'Wed', 'Thu', 'Fri'][d];
    return [
      { id: `${n.toLowerCase()}-night`, name: `${n} Overnight`, dayOfWeek: d, startTime: '00:00', durationMinutes: 480, crossesMidnight: false, earlyStartAllowed: true, maxEarlyStartMinutes: 240 },
      { id: `${n.toLowerCase()}-day`, name: `${n} Day`, dayOfWeek: d, startTime: '08:00', durationMinutes: 480, crossesMidnight: false },
      { id: `${n.toLowerCase()}-eve`, name: `${n} Evening`, dayOfWeek: d, startTime: '16:00', durationMinutes: 480, crossesMidnight: false },
    ];
  }),
  { id: 'sat-night', name: 'Sat Overnight', dayOfWeek: 6, startTime: '00:00', durationMinutes: 480, crossesMidnight: false, earlyStartAllowed: true, maxEarlyStartMinutes: 240 },
  { id: 'sat-day', name: 'Sat Day (12h)', dayOfWeek: 6, startTime: '08:00', durationMinutes: 720, crossesMidnight: false },
  { id: 'sat-overnight', name: 'Sat Night (12h)', dayOfWeek: 6, startTime: '20:00', durationMinutes: 720, crossesMidnight: true },
  { id: 'sun-day', name: 'Sun Day (12h)', dayOfWeek: 7, startTime: '08:00', durationMinutes: 720, crossesMidnight: false },
  { id: 'sun-overnight', name: 'Sun Night (12h)', dayOfWeek: 7, startTime: '20:00', durationMinutes: 720, crossesMidnight: true },
];

/** Does a shift starting at `startMin` for `duration` wall minutes end on a later calendar day? */
export function computeCrossesMidnight(startMin: number, duration: number): boolean {
  // Ending exactly at 24:00 (e.g. 4pm–12am) does NOT cross midnight: no time is spent on the next day.
  return startMin + duration > MINUTES_PER_DAY;
}

/** Generate concrete shifts for the week whose Monday is `mondayLocalDate`. */
export function generateWeek(
  templates: ShiftTemplateDef[],
  firstDayLocalDate: string,
  tz = SITE_TZ,
  /** ISO weekday the business's week starts on (1 = Monday, 7 = Sunday). */
  startsOn: number = 1,
): ShiftInstance[] {
  const first = DateTime.fromISO(firstDayLocalDate, { zone: tz });
  if (!first.isValid || first.weekday !== startsOn) {
    throw new Error(`generateWeek expects a week starting on ISO weekday ${startsOn}, got ${firstDayLocalDate}`);
  }
  return templates
    .filter((t) => t.active !== false)
    .map((t) => {
      const localDate = addDays(firstDayLocalDate, (t.dayOfWeek - startsOn + 7) % 7, tz);
      const startUtc = localWallToUtc(localDate, parseHHMM(t.startTime), tz);
      const endUtc = addWallMinutes(startUtc, t.durationMinutes, tz);
      return {
        templateId: t.id,
        name: t.name ?? `${t.startTime} shift`,
        localDate,
        startUtc,
        endUtc,
        durationMinutes: minutesBetween(startUtc, endUtc),
        nominalMinutes: t.durationMinutes,
        crossesMidnight: t.crossesMidnight,
      };
    })
    .sort((a, b) => a.startUtc.getTime() - b.startUtc.getTime());
}

export interface ChainProblem {
  kind: 'gap' | 'overlap' | 'flag-mismatch' | 'invalid' | 'outside-hours';
  /** Errors make the templates "not ok"; warnings are informational. Absent = error. */
  severity?: 'error' | 'warning';
  message: string;
  templateIds: string[];
}

/**
 * Validate that the templates form ONE continuous weekly chain covering all
 * 10,080 nominal minutes with no gaps and no overlaps (wrapping Sunday → Monday).
 */
export function validateTemplateChain(templates: ShiftTemplateDef[]): { ok: boolean; problems: ChainProblem[] } {
  const problems: ChainProblem[] = [];
  const active = templates.filter((t) => t.active !== false);
  const spans = active.map((t) => {
    let start = 0;
    try {
      start = (t.dayOfWeek - 1) * MINUTES_PER_DAY + parseHHMM(t.startTime);
    } catch (e) {
      problems.push({ kind: 'invalid', message: (e as Error).message, templateIds: [t.id] });
    }
    if (t.dayOfWeek < 1 || t.dayOfWeek > 7) {
      problems.push({ kind: 'invalid', message: `Day of week must be 1–7`, templateIds: [t.id] });
    }
    if (t.durationMinutes <= 0) {
      problems.push({ kind: 'invalid', message: `Duration must be positive`, templateIds: [t.id] });
    }
    const expected = computeCrossesMidnight(start % MINUTES_PER_DAY, t.durationMinutes);
    if (expected !== t.crossesMidnight) {
      problems.push({
        kind: 'flag-mismatch',
        message: `${t.name ?? t.id}: crossesMidnight should be ${expected}`,
        templateIds: [t.id],
      });
    }
    return { t, start, end: start + t.durationMinutes };
  });
  spans.sort((a, b) => a.start - b.start);

  const describe = (m: number) => {
    const wrapped = ((m % MINUTES_PER_WEEK) + MINUTES_PER_WEEK) % MINUTES_PER_WEEK;
    return `${WEEKDAY_NAMES[Math.floor(wrapped / MINUTES_PER_DAY) + 1]} ${formatHHMM(wrapped % MINUTES_PER_DAY)}`;
  };

  if (spans.length === 0) {
    problems.push({ kind: 'gap', message: 'No active templates: the whole week is uncovered', templateIds: [] });
  }
  for (let i = 0; i < spans.length; i++) {
    const cur = spans[i];
    const next = spans[(i + 1) % spans.length];
    const nextStart = i + 1 < spans.length ? next.start : next.start + MINUTES_PER_WEEK;
    if (cur.end < nextStart) {
      problems.push({
        kind: 'gap',
        message: `Gap from ${describe(cur.end)} to ${describe(nextStart)}`,
        templateIds: [cur.t.id, next.t.id],
      });
    } else if (cur.end > nextStart) {
      problems.push({
        kind: 'overlap',
        message: `${cur.t.name ?? cur.t.id} overlaps ${next.t.name ?? next.t.id} from ${describe(nextStart)} to ${describe(cur.end)}`,
        templateIds: [cur.t.id, next.t.id],
      });
    }
  }
  const total = spans.reduce((s, x) => s + (x.end - x.start), 0);
  if (spans.length > 0 && total !== MINUTES_PER_WEEK && !problems.some((p) => p.kind !== 'flag-mismatch')) {
    problems.push({ kind: 'invalid', message: `Templates total ${total / 60}h, expected 168h`, templateIds: [] });
  }
  return { ok: problems.length === 0, problems };
}

/** The schedule week window: from the first shift start to the last shift end (real instants). */
export function weekWindow(instances: ShiftInstance[]): { start: number; end: number } | null {
  if (!instances.length) return null;
  return {
    start: Math.min(...instances.map((s) => s.startUtc.getTime())),
    end: Math.max(...instances.map((s) => s.endUtc.getTime())),
  };
}
