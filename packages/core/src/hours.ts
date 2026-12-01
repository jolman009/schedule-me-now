import { mergeAdjacent, subtractIntervals } from './coverage';
import {
  MINUTES_PER_DAY,
  MINUTES_PER_WEEK,
  SITE_TZ,
  addDays,
  addWallMinutes,
  formatHHMM,
  localDateOf,
  localWallToUtc,
  parseHHMM,
  toLocal,
  toMs,
} from './time';
import { ChainProblem, ShiftTemplateDef, WEEKDAY_NAMES, computeCrossesMidnight } from './templates';

/**
 * When a business needs someone on site. Coverage (GAP alerts, coverage %) only
 * counts minutes inside these hours.
 *
 * Custom windows use the same rules as worker availability:
 *  - endTime <= startTime means the window runs past midnight (Fri 22:00–02:00)
 *  - "24:00" means end of day
 *  - a weekday with no window is a closed day
 */
export type CoverageHours =
  | { mode: '24/7' }
  | { mode: 'custom'; windows: CoverageWindow[] };

export interface CoverageWindow {
  dayOfWeek: number; // ISO 1 = Mon … 7 = Sun
  startTime: string; // "HH:mm"
  endTime: string; // "HH:mm" or "24:00"
}

export const COVERAGE_24_7: CoverageHours = { mode: '24/7' };

const weekdays = (days: number[], startTime: string, endTime: string): CoverageWindow[] =>
  days.map((dayOfWeek) => ({ dayOfWeek, startTime, endTime }));

/** Ready-made coverage hours offered in the UI. */
export const COVERAGE_PRESETS: { id: string; label: string; hours: CoverageHours }[] = [
  { id: '24-7', label: 'Open 24/7', hours: COVERAGE_24_7 },
  { id: 'mon-fri-9-5', label: 'Mon–Fri 9–5', hours: { mode: 'custom', windows: weekdays([1, 2, 3, 4, 5], '09:00', '17:00') } },
  { id: 'mon-sat-9-6', label: 'Mon–Sat 9–6', hours: { mode: 'custom', windows: weekdays([1, 2, 3, 4, 5, 6], '09:00', '18:00') } },
];

/** A simple 9–5 weekday template set (one 8-hour shift per weekday). */
export const PRESET_TEMPLATES_9_TO_5: ShiftTemplateDef[] = [1, 2, 3, 4, 5].map((d) => ({
  id: `${WEEKDAY_NAMES[d].slice(0, 3).toLowerCase()}-9to5`,
  name: `${WEEKDAY_NAMES[d].slice(0, 3)} 9–5`,
  dayOfWeek: d,
  startTime: '09:00',
  durationMinutes: 480,
  crossesMidnight: false,
}));

/** Wall-clock length of a window in minutes (wraps past midnight when end <= start). */
export function windowLengthMinutes(w: { startTime: string; endTime: string }): number {
  let len = parseHHMM(w.endTime) - parseHHMM(w.startTime);
  if (len <= 0) len += MINUTES_PER_DAY;
  return len;
}

/** Throws with a readable message when coverage hours are malformed. */
export function assertValidCoverageHours(hours: CoverageHours): void {
  if (hours.mode === '24/7') return;
  for (const w of hours.windows) {
    if (!Number.isInteger(w.dayOfWeek) || w.dayOfWeek < 1 || w.dayOfWeek > 7) throw new Error('Day of week must be 1–7');
    if (parseHHMM(w.startTime) >= MINUTES_PER_DAY) throw new Error(`Opening time ${w.startTime} must be before 24:00`);
    parseHHMM(w.endTime);
  }
}

/**
 * Real (UTC) intervals inside [from, to) when someone must be on site.
 * Each window is built from local wall time, so a 9–5 window is 9–5 local even
 * on a daylight-saving day. 24/7 returns the whole range.
 */
export function requiredIntervals(
  hours: CoverageHours,
  from: number | Date,
  to: number | Date,
  tz = SITE_TZ,
): { start: number; end: number }[] {
  const f = toMs(from);
  const t = toMs(to);
  if (t <= f) return [];
  if (hours.mode === '24/7') return [{ start: f, end: t }];
  const out: { start: number; end: number }[] = [];
  // Start a day early so a window that wraps past midnight into `from` is included.
  let date = addDays(localDateOf(f, tz), -1, tz);
  const last = localDateOf(t, tz);
  while (date <= last) {
    const weekday = toLocal(localWallToUtc(date, 0, tz), tz).weekday;
    for (const w of hours.windows.filter((x) => x.dayOfWeek === weekday)) {
      const start = localWallToUtc(date, parseHHMM(w.startTime), tz);
      const end = addWallMinutes(start, windowLengthMinutes(w), tz);
      const s = Math.max(start.getTime(), f);
      const e = Math.min(end.getTime(), t);
      if (e > s) out.push({ start: s, end: e });
    }
    date = addDays(date, 1, tz);
  }
  return mergeAdjacent(out);
}

// ---------- template check against coverage hours ----------

type Span = { start: number; end: number };

/** Split a minute-of-week span into pieces inside [0, 10080), wrapping Sunday → Monday. */
function wrapSpan(start: number, end: number): Span[] {
  const s = ((start % MINUTES_PER_WEEK) + MINUTES_PER_WEEK) % MINUTES_PER_WEEK;
  const e = s + (end - start);
  if (e <= MINUTES_PER_WEEK) return [{ start: s, end: e }];
  return [
    { start: s, end: MINUTES_PER_WEEK },
    { start: 0, end: Math.min(e - MINUTES_PER_WEEK, MINUTES_PER_WEEK) },
  ];
}

/** Nominal minute-of-week spans when the business must be staffed. */
export function requiredWeekSpans(hours: CoverageHours): Span[] {
  if (hours.mode === '24/7') return [{ start: 0, end: MINUTES_PER_WEEK }];
  return mergeAdjacent(
    hours.windows.flatMap((w) => {
      const s = (w.dayOfWeek - 1) * MINUTES_PER_DAY + parseHHMM(w.startTime);
      return wrapSpan(s, s + windowLengthMinutes(w));
    }),
  );
}

const describe = (m: number) => {
  const wrapped = ((m % MINUTES_PER_WEEK) + MINUTES_PER_WEEK) % MINUTES_PER_WEEK;
  return `${WEEKDAY_NAMES[Math.floor(wrapped / MINUTES_PER_DAY) + 1]} ${formatHHMM(wrapped % MINUTES_PER_DAY)}`;
};

const label = (t: ShiftTemplateDef) => t.name ?? t.id;

/**
 * Check templates against a business's coverage hours.
 *
 *  - error  `gap`:          part of the coverage hours that no active template covers
 *  - error  `invalid` / `flag-mismatch`: a malformed template
 *  - warning `overlap`:     two templates overlap (normal with several roles or handoffs)
 *  - warning `outside-hours`: a template runs entirely while the business is closed
 *
 * `ok` is true when there are no errors. For 24/7 the gap rule is "every minute of
 * the week", so the original continuous chain still passes with no problems.
 */
export function validateTemplates(
  templates: ShiftTemplateDef[],
  hours: CoverageHours = COVERAGE_24_7,
): { ok: boolean; problems: ChainProblem[] } {
  const problems: ChainProblem[] = [];
  const active = templates.filter((t) => t.active !== false);

  const spans = active.map((t) => {
    let start = 0;
    try {
      start = (t.dayOfWeek - 1) * MINUTES_PER_DAY + parseHHMM(t.startTime);
    } catch (e) {
      problems.push({ kind: 'invalid', severity: 'error', message: (e as Error).message, templateIds: [t.id] });
    }
    if (t.dayOfWeek < 1 || t.dayOfWeek > 7) {
      problems.push({ kind: 'invalid', severity: 'error', message: 'Day of week must be 1–7', templateIds: [t.id] });
    }
    if (t.durationMinutes <= 0) {
      problems.push({ kind: 'invalid', severity: 'error', message: 'Duration must be positive', templateIds: [t.id] });
    }
    const expected = computeCrossesMidnight(start % MINUTES_PER_DAY, t.durationMinutes);
    if (expected !== t.crossesMidnight) {
      problems.push({
        kind: 'flag-mismatch',
        severity: 'error',
        message: `${label(t)}: crossesMidnight should be ${expected}`,
        templateIds: [t.id],
      });
    }
    return { t, start, end: start + Math.max(0, t.durationMinutes), pieces: wrapSpan(start, start + Math.max(0, t.durationMinutes)) };
  });
  spans.sort((a, b) => a.start - b.start);

  // Gaps: required hours minus everything the templates cover.
  const required = requiredWeekSpans(hours);
  const covered = mergeAdjacent(spans.flatMap((s) => s.pieces));
  const uncovered = subtractIntervals(required, covered).filter((g) => g.end > g.start);
  // Join a gap that runs across the Sunday → Monday boundary into one.
  if (uncovered.length > 1 && uncovered[0].start === 0 && uncovered[uncovered.length - 1].end === MINUTES_PER_WEEK) {
    const head = uncovered.shift()!;
    uncovered[uncovered.length - 1].end = MINUTES_PER_WEEK + head.end;
  }
  if (!active.length && required.length) {
    problems.push({ kind: 'gap', severity: 'error', message: 'No active templates: the open hours are uncovered', templateIds: [] });
  } else {
    for (const g of uncovered) {
      if (g.start === 0 && g.end === MINUTES_PER_WEEK) continue;
      const around = spans.filter((s) => s.pieces.some((p) => p.end === g.start % MINUTES_PER_WEEK || p.start === g.end % MINUTES_PER_WEEK));
      problems.push({
        kind: 'gap',
        severity: 'error',
        message: `Gap from ${describe(g.start)} to ${describe(g.end)}`,
        templateIds: around.map((s) => s.t.id),
      });
    }
  }

  // Overlaps between any two templates (informational).
  for (let i = 0; i < spans.length; i++) {
    for (let j = i + 1; j < spans.length; j++) {
      const a = spans[i];
      const b = spans[j];
      const shared = mergeAdjacent(
        a.pieces.flatMap((p) =>
          b.pieces
            .map((q) => ({ start: Math.max(p.start, q.start), end: Math.min(p.end, q.end) }))
            .filter((x) => x.end > x.start),
        ),
      );
      for (const o of shared) {
        const samePosition = (a.t.positionId ?? null) === (b.t.positionId ?? null);
        problems.push({
          kind: 'overlap',
          severity: 'warning',
          message:
            `${label(a.t)} overlaps ${label(b.t)} from ${describe(o.start)} to ${describe(o.end)}` +
            (samePosition ? ' (if you need 2 people, use headcount instead)' : ''),
          templateIds: [a.t.id, b.t.id],
        });
      }
    }
  }

  // Templates that run entirely while the business is closed.
  if (hours.mode === 'custom') {
    for (const s of spans) {
      if (s.end <= s.start) continue;
      const inside = subtractIntervals(s.pieces, required).reduce((sum, p) => sum + (p.end - p.start), 0);
      if (inside === s.end - s.start) {
        problems.push({
          kind: 'outside-hours',
          severity: 'warning',
          message: `${label(s.t)} runs entirely outside the coverage hours`,
          templateIds: [s.t.id],
        });
      }
    }
  }

  return { ok: !problems.some((p) => (p.severity ?? 'error') === 'error'), problems };
}
