import { AssignmentTimes, effectiveInterval, isActive, earlyStartMinutes } from './assignments';
import { computeCoverage } from './coverage';
import { HOUR, SITE_TZ, toMs } from './time';
import {
  CandidateShift,
  DEFAULT_RULES,
  Issue,
  RulesConfig,
  WorkerProfile,
  hasErrors,
  validateAssignment,
  weeklyHours,
} from './validation';

export interface RankedCandidate {
  workerId: string;
  workerName: string;
  eligible: boolean;
  score: number;
  weeklyHours: number;
  restBeforeHours: number | null;
  restAfterHours: number | null;
  issues: Issue[];
  reasons: string[];
}

const REST_CAP_HOURS = 48;

/**
 * Rank every worker for a shift (used for assignment dropdowns and call-outs).
 *  - Hard errors (time off, unavailable, double-booked, rest violation) => not eligible.
 *  - Score rewards: fewer hours already worked this week, more rest on both sides.
 *  - Each warning (overtime, max hours, consecutive nights) costs points.
 */
export function rankCandidates(
  shift: CandidateShift,
  workers: WorkerProfile[],
  allAssignments: AssignmentTimes[],
  rules: RulesConfig = DEFAULT_RULES,
  tz = SITE_TZ,
  excludeWorkerIds: string[] = [],
): RankedCandidate[] {
  const ss = toMs(shift.start);
  const se = toMs(shift.end);
  return workers
    .filter((w) => !excludeWorkerIds.includes(w.id))
    .map((w) => {
      const mine = allAssignments.filter((a) => a.workerId === w.id && isActive(a));
      const issues = validateAssignment({ worker: w, shift, workerAssignments: mine, rules, tz });
      const others = mine.filter((a) => a.shiftId !== shift.id);
      const hrs = weeklyHours(others, ss, tz, rules.weekStartsOn);
      let restBefore: number | null = null;
      let restAfter: number | null = null;
      for (const o of others) {
        const oi = effectiveInterval(o);
        if (oi.end <= ss) restBefore = Math.min(restBefore ?? Infinity, (ss - oi.end) / HOUR);
        if (oi.start >= se) restAfter = Math.min(restAfter ?? Infinity, (oi.start - se) / HOUR);
      }
      const rb = Math.min(restBefore ?? REST_CAP_HOURS, REST_CAP_HOURS);
      const ra = Math.min(restAfter ?? REST_CAP_HOURS, REST_CAP_HOURS);
      const warnings = issues.filter((i) => i.severity === 'warning').length;
      const score = Math.round((100 - hrs * 1.5 + (rb + ra) * 0.5 - warnings * 15) * 10) / 10;
      const reasons = [
        `${hrs.toFixed(1)}h already this week`,
        `rest before: ${restBefore == null ? '48h+' : restBefore.toFixed(1) + 'h'}`,
        `rest after: ${restAfter == null ? '48h+' : restAfter.toFixed(1) + 'h'}`,
      ];
      return {
        workerId: w.id,
        workerName: w.name,
        eligible: !hasErrors(issues),
        score,
        weeklyHours: Math.round(hrs * 100) / 100,
        restBeforeHours: restBefore == null ? null : Math.round(restBefore * 10) / 10,
        restAfterHours: restAfter == null ? null : Math.round(restAfter * 10) / 10,
        issues,
        reasons,
      };
    })
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.score - a.score);
}

export interface WorkerWeekReport {
  workerId: string;
  workerName: string;
  shifts: number;
  hours: number;
  overtimeHours: number;
  earlyStartHours: number;
  maxWeeklyHours: number;
  risk: 'ok' | 'at-risk' | 'overtime';
}

/** Weekly hours per worker, overtime risk, early-start hours. */
export function weeklyReport(
  workers: WorkerProfile[],
  assignments: AssignmentTimes[],
  weekAnyInstant: number | Date,
  rules: RulesConfig = DEFAULT_RULES,
  tz = SITE_TZ,
): WorkerWeekReport[] {
  return workers.map((w) => {
    const mine = assignments.filter((a) => a.workerId === w.id && isActive(a));
    const hrs = weeklyHours(mine, weekAnyInstant, tz, rules.weekStartsOn);
    const inWeek = mine.filter((a) => weeklyHours([a], weekAnyInstant, tz, rules.weekStartsOn) > 0);
    const early = inWeek.reduce((s, a) => s + earlyStartMinutes(a), 0) / 60;
    const limit = Math.min(rules.overtimeWeeklyHours, w.maxWeeklyHours);
    return {
      workerId: w.id,
      workerName: w.name,
      shifts: inWeek.length,
      hours: Math.round(hrs * 100) / 100,
      overtimeHours: Math.round(Math.max(0, hrs - rules.overtimeWeeklyHours) * 100) / 100,
      earlyStartHours: Math.round(early * 100) / 100,
      maxWeeklyHours: w.maxWeeklyHours,
      risk: hrs > limit ? 'overtime' : hrs >= limit * 0.9 ? 'at-risk' : 'ok',
    };
  });
}

export function coveragePercent(assignments: AssignmentTimes[], start: number | Date, end: number | Date): number {
  return computeCoverage(
    assignments.filter(isActive).map((a) => ({ id: a.id, ...effectiveInterval(a) })),
    start,
    end,
  ).coveragePct;
}
