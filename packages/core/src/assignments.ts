import { CoverageInterval } from './coverage';
import { MINUTE, toMs } from './time';

export const EARLY_START_LABEL = 'early start (pay/overtime review)';

export type AssignmentStatus = 'ASSIGNED' | 'CALLED_OUT';

/** The scheduling view of an assignment: official shift times + optional actuals. */
export interface AssignmentTimes {
  id: string;
  shiftId: string;
  workerId: string;
  workerName?: string;
  status?: AssignmentStatus;
  officialStart: number | Date;
  officialEnd: number | Date;
  actualStart?: number | Date | null;
  actualEnd?: number | Date | null;
  /** Unpaid break minutes on the shift: reduces paid hours, never coverage. */
  breakMinutes?: number;
}

/** Paid minutes for an assignment: time on site minus the unpaid break. */
export function paidMinutes(a: AssignmentTimes): number {
  const iv = effectiveInterval(a);
  const onSite = (iv.end - iv.start) / MINUTE;
  return Math.max(0, onSite - Math.max(0, a.breakMinutes ?? 0));
}

/**
 * The interval the worker is actually on site.
 * Coverage uses ACTUAL times when present, otherwise the official ones.
 * An early start (actualStart < officialStart) therefore only ever ADDS coverage;
 * a late arrival or early departure shrinks it, and the coverage engine will show the gap.
 */
export function effectiveInterval(a: AssignmentTimes): { start: number; end: number } {
  const start = a.actualStart != null ? toMs(a.actualStart) : toMs(a.officialStart);
  const end = a.actualEnd != null ? toMs(a.actualEnd) : toMs(a.officialEnd);
  return { start, end: Math.max(start, end) };
}

export function isActive(a: AssignmentTimes): boolean {
  return (a.status ?? 'ASSIGNED') === 'ASSIGNED';
}

/** Minutes worked before the official start. 0 if none. */
export function earlyStartMinutes(a: AssignmentTimes): number {
  if (a.actualStart == null) return 0;
  return Math.max(0, Math.round((toMs(a.officialStart) - toMs(a.actualStart)) / MINUTE));
}

export function toCoverageIntervals(assignments: AssignmentTimes[]): CoverageInterval[] {
  return assignments.filter(isActive).map((a) => {
    const iv = effectiveInterval(a);
    return { id: a.id, start: iv.start, end: iv.end, workerId: a.workerId, label: a.workerName };
  });
}

export interface HandoffOverlap {
  /** The early-starting assignment. */
  assignmentId: string;
  /** The previous worker still on site. */
  withAssignmentId: string;
  withWorkerId: string;
  withWorkerName?: string;
  start: number;
  end: number;
  minutes: number;
  /** Always true: planned handoff overlap is informational, never a conflict. */
  planned: true;
}

export interface EarlyStartInfo {
  assignmentId: string;
  workerId: string;
  workerName?: string;
  /** Early portion: [actualStart, officialStart). */
  start: number;
  end: number;
  minutes: number;
  label: typeof EARLY_START_LABEL;
  handoffs: HandoffOverlap[];
}

/**
 * Describe every early start and the handoff overlap it creates with other
 * workers on site. Overlap between DIFFERENT workers is never a conflict.
 */
export function analyzeEarlyStarts(assignments: AssignmentTimes[]): EarlyStartInfo[] {
  const active = assignments.filter(isActive);
  const out: EarlyStartInfo[] = [];
  for (const a of active) {
    const mins = earlyStartMinutes(a);
    if (mins <= 0) continue;
    const start = toMs(a.actualStart!);
    const end = toMs(a.officialStart);
    const handoffs: HandoffOverlap[] = [];
    for (const other of active) {
      if (other.id === a.id || other.workerId === a.workerId) continue;
      const o = effectiveInterval(other);
      const s = Math.max(start, o.start);
      const e = Math.min(end, o.end);
      if (e > s) {
        handoffs.push({
          assignmentId: a.id,
          withAssignmentId: other.id,
          withWorkerId: other.workerId,
          withWorkerName: other.workerName,
          start: s,
          end: e,
          minutes: Math.round((e - s) / MINUTE),
          planned: true,
        });
      }
    }
    out.push({
      assignmentId: a.id,
      workerId: a.workerId,
      workerName: a.workerName,
      start,
      end,
      minutes: mins,
      label: EARLY_START_LABEL,
      handoffs,
    });
  }
  return out;
}
