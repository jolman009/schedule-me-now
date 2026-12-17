import { AssignmentTimes, isActive } from './assignments';
import { RankedCandidate, rankCandidates } from './replacements';
import { SITE_TZ, toMs } from './time';
import { DEFAULT_RULES, RulesConfig, WorkerProfile } from './validation';

/** A shift the fill can put people on. */
export interface FillShift {
  id: string;
  name: string;
  start: number | Date;
  end: number | Date;
  headcount: number;
  breakMinutes?: number;
}

export interface FillPick {
  shiftId: string;
  workerId: string;
  workerName: string;
  /** Plain-words reason shown in the preview. */
  reason: string;
}

export interface FillGap {
  shiftId: string;
  /** People still needed after the fill. */
  missing: number;
  reason: string;
}

export interface FillInput {
  /** Shifts to fill. Shifts that have started by `now` are skipped. */
  shifts: FillShift[];
  /** Active workers only. */
  workers: WorkerProfile[];
  /** Every assignment near these shifts (at least a week either side), any status. */
  assignments: AssignmentTimes[];
  rules?: RulesConfig;
  tz?: string;
  now?: number;
}

export interface FillResult {
  picks: FillPick[];
  unfilled: FillGap[];
}

interface Spot {
  shift: FillShift;
  /** How many people could take it before the fill starts: fewer means harder to staff. */
  choices: number;
}

const names = (xs: RankedCandidate[]) => {
  const shown = xs.slice(0, 3).map((x) => x.workerName);
  return xs.length > 3 ? `${shown.join(', ')} and ${xs.length - 3} more` : shown.join(', ');
};

/**
 * Fill every open spot it safely can, one spot at a time, hardest to staff first.
 *
 * - A person is only picked when putting them on the shift breaks no rule and raises no
 *   warning (overtime, over their max hours, too many nights in a row). Spots where the only
 *   people left would get a warning stay open, with the reason, for the owner to decide.
 * - Each pick counts towards that person's hours and rest for the later picks, so the batch
 *   as a whole never pushes anyone over a limit.
 * - Among the people who can take a spot, the same ranking as the replacement list is used:
 *   fewest hours already that week, then the most rest either side.
 */
export function autoFill({
  shifts,
  workers,
  assignments,
  rules = DEFAULT_RULES,
  tz = SITE_TZ,
  now = Date.now(),
}: FillInput): FillResult {
  const planned: AssignmentTimes[] = assignments.slice();
  const rank = (s: FillShift, exclude: string[]) =>
    rankCandidates({ id: s.id, start: s.start, end: s.end }, workers, planned, rules, tz, exclude);
  const onShift = (s: FillShift) => planned.filter((a) => a.shiftId === s.id && isActive(a)).map((a) => a.workerId);
  const clean = (r: RankedCandidate) => r.eligible && r.issues.length === 0;

  // One entry per missing person, ordered hardest first, then by start time.
  const spots: Spot[] = [];
  for (const s of shifts) {
    if (toMs(s.start) <= now) continue;
    const missing = s.headcount - onShift(s).length;
    if (missing <= 0) continue;
    const choices = rank(s, onShift(s)).filter(clean).length;
    for (let i = 0; i < missing; i++) spots.push({ shift: s, choices });
  }
  spots.sort((a, b) => a.choices - b.choices || toMs(a.shift.start) - toMs(b.shift.start) || a.shift.id.localeCompare(b.shift.id));

  const picks: FillPick[] = [];
  const gaps = new Map<string, FillGap>();
  for (const { shift } of spots) {
    const ranked = rank(shift, onShift(shift));
    const ok = ranked.filter(clean);
    const best = ok[0];
    if (!best) {
      const prev = gaps.get(shift.id);
      if (prev) prev.missing += 1;
      else gaps.set(shift.id, { shiftId: shift.id, missing: 1, reason: whyOpen(ranked) });
      continue;
    }
    const others = ok.length - 1;
    picks.push({
      shiftId: shift.id,
      workerId: best.workerId,
      workerName: best.workerName,
      reason:
        `${fmtHours(best.weeklyHours)} that week before this shift` +
        (others ? `; ${others} other${others === 1 ? '' : 's'} could also take it` : '; the only person free'),
    });
    planned.push({
      id: `fill-${picks.length}`,
      shiftId: shift.id,
      workerId: best.workerId,
      workerName: best.workerName,
      status: 'ASSIGNED',
      officialStart: shift.start,
      officialEnd: shift.end,
      breakMinutes: shift.breakMinutes ?? 0,
    });
  }
  return { picks, unfilled: [...gaps.values()] };
}

const fmtHours = (h: number) => `${Number.isInteger(h) ? h : h.toFixed(1)}h`;

/** Why nobody could be picked: the people who were closest, and what stopped them. */
function whyOpen(ranked: RankedCandidate[]): string {
  if (!ranked.length) return 'Nobody else is active';
  const warned = ranked.filter((r) => r.eligible);
  if (warned.length) {
    const what = [...new Set(warned.flatMap((r) => r.issues.map((i) => LABELS[i.code] ?? i.message)))].join(', ');
    return `Only people who would get a warning (${what}): ${names(warned)}`;
  }
  const counts = new Map<string, number>();
  for (const r of ranked) for (const code of new Set(r.issues.filter((i) => i.severity === 'error').map((i) => i.code))) {
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([code, n]) => `${n} ${LABELS[code] ?? code.toLowerCase()}`);
  return `Nobody free: ${top.join(', ')}`;
}

const LABELS: Record<string, string> = {
  DOUBLE_BOOKED: 'already working then',
  TIME_OFF: 'on time off',
  UNAVAILABLE: 'not available then',
  MIN_REST: 'too little rest',
  OVERTIME: 'overtime',
  MAX_HOURS: 'over max hours',
  CONSECUTIVE_NIGHTS: 'too many nights in a row',
  INACTIVE: 'inactive',
  ALREADY_ASSIGNED: 'already on it',
};
