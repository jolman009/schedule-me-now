import type { CoverageResult, CoverageHours, EarlyStartInfo, RankedCandidate, RulesConfig, ChainProblem } from '@shift/core';
import type { GapWithLabel } from './api';

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'SUPERVISOR' | 'WORKER';
  workerId: string | null;
  /** Created the business; can't be removed by other admins. */
  isOwner: boolean;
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
  headcount: number;
  breakMinutes: number;
  assignments: Assignment[];
}

export type Coverage = Omit<CoverageResult, 'gaps'> & {
  gaps: GapWithLabel[];
  earlyStarts: EarlyStartInfo[];
  coverageMode: CoverageHours['mode'];
  understaffed: UnderstaffedShift[];
};

export type { RankedCandidate, RulesConfig, ChainProblem, EarlyStartInfo, CoverageHours };
