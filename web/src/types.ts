import type { AssignmentPay, CoverageResult, CoverageHours, EarlyStartInfo, RankedCandidate, RulesConfig, ChainProblem } from '@shift/core';
import type { GapWithLabel } from './api';

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'SUPERVISOR' | 'WORKER';
  workerId: string | null;
  /** Created the business; can't be removed by other admins. */
  isOwner: boolean;
  /** Runs Schedule Me Now itself: shows the System link (the server checks access again). */
  isSystemAdmin?: boolean;
  organizationId: string;
  organizationName: string;
  /** The business's time zone; everything is shown in it. */
  tz: string;
  /** ISO weekday the business's week starts on (1 = Monday … 7 = Sunday). */
  weekStartsOn: number;
}

export interface Worker {
  id: string;
  name: string;
  phone: string;
  email: string;
  maxWeeklyHours: number;
  color: string;
  active: boolean;
  notes: string;
  availability: { id?: string; dayOfWeek: number; startTime: string; endTime: string }[];
  timeOff: { id: string; startUtc: string; endUtc: string; reason: string }[];
  /** The worker's sign-in (invited by email), if they have one. */
  user?: { email: string } | null;
  /** Hourly wage in effect today (admins only). */
  wage?: WageRate | null;
  /** Every wage with its start date, newest first. */
  wageHistory?: WageRate[];
}

export interface WageRate {
  id: string;
  cents: number;
  effectiveFrom: string;
}

export interface Holiday {
  id: string;
  date: string;
  name: string;
}

export interface Template {
  id: string;
  name: string;
  dayOfWeek: number;
  startTime: string;
  durationMinutes: number;
  crossesMidnight: boolean;
  earlyStartAllowed: boolean;
  maxEarlyStartMinutes: number;
  active: boolean;
  positionId: string | null;
  headcount: number;
  breakMinutes: number;
}

export interface Position {
  id: string;
  name: string;
  color: string;
  active: boolean;
}

export interface UnderstaffedShift {
  shiftId: string;
  name: string;
  position: string | null;
  start: number;
  end: number;
  headcount: number;
  assigned: number;
  label: string;
}

export interface Assignment {
  id: string;
  shiftId: string;
  workerId: string;
  status: 'ASSIGNED' | 'CALLED_OUT';
  actualStartUtc: string | null;
  actualEndUtc: string | null;
  earlyStartReason: string;
  calloutReason: string;
  worker: Worker;
  /** Earnings for this person on this shift (admins only; null when not working it). */
  pay?: AssignmentPay | null;
}

export interface Shift {
  id: string;
  templateId: string | null;
  template: Template | null;
  name: string;
  weekStart: string;
  localDate: string;
  startUtc: string;
  endUtc: string;
  notes: string;
  positionId: string | null;
  position?: Position | null;
  headcount: number;
  breakMinutes: number;
  assignments: Assignment[];
  /** Earnings of everyone on the shift, in cents (null when nobody on it has a wage). */
  payCents?: number | null;
  /** Someone on the shift has no wage set. */
  missingWage?: boolean;
}

export type Coverage = Omit<CoverageResult, 'gaps'> & {
  gaps: GapWithLabel[];
  earlyStarts: EarlyStartInfo[];
  coverageMode: CoverageHours['mode'];
  understaffed: UnderstaffedShift[];
};

export type { RankedCandidate, RulesConfig, ChainProblem, EarlyStartInfo, CoverageHours };
