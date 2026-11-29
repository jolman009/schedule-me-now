import { MINUTE, toMs } from './time';

/** Anything that puts a person on site for [start, end). Times are UTC epoch ms or Dates. */
export interface CoverageInterval {
  id: string;
  start: number | Date;
  end: number | Date;
  workerId?: string;
  label?: string;
}

export interface CoverageSegment {
  start: number;
  end: number;
  /** Number of people on site during this segment. */
  count: number;
  ids: string[];
}

export interface Gap {
  start: number;
  end: number;
  minutes: number;
}

export interface CoverageResult {
  windowStart: number;
  windowEnd: number;
  segments: CoverageSegment[];
  gaps: Gap[];
  /** Segments with 2+ people (e.g. planned handoff overlap from an early start). */
  overlaps: CoverageSegment[];
  coveredMinutes: number;
  totalMinutes: number;
  /** Floored to 2 decimals, so 100 is shown ONLY when there are zero uncovered minutes. */
  coveragePct: number;
  fullyCovered: boolean;
}

/**
 * Sweep-line coverage over a window.
 *
 * 1. Clip every interval to [windowStart, windowEnd).
 * 2. Collect every start/end as a boundary, sort, de-duplicate.
 * 3. Between each pair of adjacent boundaries the headcount is constant, so
 *    evaluate it once per elementary segment.
 * 4. Segments with headcount 0 are gaps; adjacent gaps are merged.
 *
 * Because it works on real UTC instants, 23h/25h DST days need no special casing.
 * Complexity: O(n log n + n·k) where k = intervals per segment (tiny in practice).
 */
export function computeCoverage(
  intervals: CoverageInterval[],
  windowStart: number | Date,
  windowEnd: number | Date,
): CoverageResult {
  const ws = toMs(windowStart);
  const we = toMs(windowEnd);
  if (we <= ws) throw new Error('Coverage window end must be after start');

  const clipped = intervals
    .map((iv) => ({ ...iv, s: Math.max(toMs(iv.start), ws), e: Math.min(toMs(iv.end), we) }))
    .filter((iv) => iv.e > iv.s);

  const boundarySet = new Set<number>([ws, we]);
  for (const iv of clipped) {
    boundarySet.add(iv.s);
    boundarySet.add(iv.e);
  }
  const boundaries = [...boundarySet].sort((a, b) => a - b);

  const segments: CoverageSegment[] = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const s = boundaries[i];
    const e = boundaries[i + 1];
    const on = clipped.filter((iv) => iv.s <= s && iv.e >= e);
    const ids = on.map((iv) => iv.id);
    const last = segments[segments.length - 1];
    // Merge adjacent segments with identical occupants to keep output compact.
    if (last && last.end === s && last.count === on.length && sameIds(last.ids, ids)) {
      last.end = e;
    } else {
      segments.push({ start: s, end: e, count: on.length, ids });
    }
  }

  const gaps = mergeAdjacent(
    segments.filter((seg) => seg.count === 0).map((seg) => ({ start: seg.start, end: seg.end })),
  ).map((g) => ({ ...g, minutes: Math.round((g.end - g.start) / MINUTE) }));

  const totalMinutes = (we - ws) / MINUTE;
  const gapMinutes = gaps.reduce((sum, g) => sum + (g.end - g.start) / MINUTE, 0);
  const coveredMinutes = totalMinutes - gapMinutes;
  const pct = Math.floor((coveredMinutes / totalMinutes) * 10000) / 100;

  return {
    windowStart: ws,
    windowEnd: we,
    segments,
    gaps,
    overlaps: segments.filter((s) => s.count >= 2),
    coveredMinutes,
    totalMinutes,
    coveragePct: pct,
    fullyCovered: gaps.length === 0,
  };
}

function sameIds(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

export function mergeAdjacent<T extends { start: number; end: number }>(list: T[]): { start: number; end: number }[] {
  const sorted = [...list].sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end);
    else out.push({ start: iv.start, end: iv.end });
  }
  return out;
}

/** a minus b, for sorted, merged interval lists. */
export function subtractIntervals(
  a: { start: number; end: number }[],
  b: { start: number; end: number }[],
): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (const iv of a) {
    let pieces = [{ start: iv.start, end: iv.end }];
    for (const cut of b) {
      pieces = pieces.flatMap((p) => {
        if (cut.end <= p.start || cut.start >= p.end) return [p];
        const res: { start: number; end: number }[] = [];
        if (cut.start > p.start) res.push({ start: p.start, end: cut.start });
        if (cut.end < p.end) res.push({ start: cut.end, end: p.end });
        return res;
      });
    }
    out.push(...pieces);
  }
  return out;
}

/**
 * Gaps that exist AFTER a proposed change but did not exist BEFORE it.
 * Used to warn about / block edits that would leave the site unattended.
 */
export function newGapsIntroduced(
  before: CoverageInterval[],
  after: CoverageInterval[],
  windowStart: number | Date,
  windowEnd: number | Date,
): Gap[] {
  const b = computeCoverage(before, windowStart, windowEnd);
  const a = computeCoverage(after, windowStart, windowEnd);
  return subtractIntervals(a.gaps, b.gaps)
    .filter((g) => g.end > g.start)
    .map((g) => ({ ...g, minutes: Math.round((g.end - g.start) / MINUTE) }));
}
