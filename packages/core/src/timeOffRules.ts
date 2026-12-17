/**
 * Time-off rules for a business: yearly allowances per type, the notice needed, and dates
 * when time off isn't normally given. The rules only warn: an admin can still approve.
 *
 * Dates are business-local calendar dates (YYYY-MM-DD). A request counts against the year
 * each of its days falls in, so a Dec 30 to Jan 2 request uses days from both years.
 */

export const LEAVE_TYPES = ['VACATION', 'SICK', 'PERSONAL', 'BEREAVEMENT', 'OTHER'] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];

export const LEAVE_LABEL: Record<LeaveType, string> = {
  VACATION: 'Vacation',
  SICK: 'Sick',
  PERSONAL: 'Personal',
  BEREAVEMENT: 'Bereavement',
  OTHER: 'Other',
};

export interface Blackout {
  /** First and last local date, inclusive. */
  start: string;
  end: string;
  label: string;
}

export interface TimeOffRules {
  /** Days per calendar year for each type. null = no limit. */
  allowances: Record<LeaveType, number | null>;
  /** Days of notice needed before the first day off. 0 = none. */
  noticeDays: Record<LeaveType, number>;
  /** Which days count against an allowance: every day, or Monday to Friday only. */
  countDays: 'all' | 'weekdays';
  /** Dates when time off is not normally given. Sick and bereavement leave are never warned about. */
  blackouts: Blackout[];
}

export const DEFAULT_TIME_OFF_RULES: TimeOffRules = {
  allowances: { VACATION: null, SICK: null, PERSONAL: null, BEREAVEMENT: null, OTHER: null },
  noticeDays: { VACATION: 0, SICK: 0, PERSONAL: 0, BEREAVEMENT: 0, OTHER: 0 },
  countDays: 'all',
  blackouts: [],
};

/** Saved rules merged over the defaults, so a rule added later still has a value. */
export function withDefaults(saved: Partial<TimeOffRules> | null | undefined): TimeOffRules {
  return {
    allowances: { ...DEFAULT_TIME_OFF_RULES.allowances, ...(saved?.allowances ?? {}) },
    noticeDays: { ...DEFAULT_TIME_OFF_RULES.noticeDays, ...(saved?.noticeDays ?? {}) },
    countDays: saved?.countDays ?? 'all',
    blackouts: saved?.blackouts ?? [],
  };
}

/** Leave types that are never refused for being on short notice or during a blackout. */
const UNPLANNED: LeaveType[] = ['SICK', 'BEREAVEMENT'];

// ---------- dates (UTC math on plain dates, so no time zone or DST surprises) ----------
const toDay = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000;
const fromDay = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);

/** Every date from start to end, inclusive. */
export function datesBetween(start: string, end: string): string[] {
  const out: string[] = [];
  for (let n = toDay(start); n <= toDay(end); n++) out.push(fromDay(n));
  return out;
}

const isWeekday = (d: string) => {
  const dow = new Date(toDay(d) * 86_400_000).getUTCDay();
  return dow !== 0 && dow !== 6;
};

/** The dates in a request that count against an allowance. */
export function countedDates(start: string, end: string, rules: Pick<TimeOffRules, 'countDays'>): string[] {
  const all = datesBetween(start, end);
  return rules.countDays === 'weekdays' ? all.filter(isWeekday) : all;
}

export const daysBetween = (from: string, to: string) => toDay(to) - toDay(from);

// ---------- balances ----------
export interface LeaveRecord {
  id?: string;
  type: string;
  status: string;
  startDate: string;
  endDate: string;
}

export interface LeaveBalance {
  type: LeaveType;
  /** null = no limit. */
  allowance: number | null;
  /** Approved days in the year. */
  used: number;
  /** Days in requests still waiting for a decision. */
  pending: number;
  /** allowance - used - pending, or null when there's no limit. Can go below 0. */
  left: number | null;
}

/** Days per type in one calendar year, from approved and pending time off. */
export function leaveBalances(rules: TimeOffRules, records: LeaveRecord[], year: number): LeaveBalance[] {
  const prefix = `${year}-`;
  return LEAVE_TYPES.map((type) => {
    let used = 0;
    let pending = 0;
    for (const r of records) {
      if (r.type !== type || (r.status !== 'APPROVED' && r.status !== 'PENDING')) continue;
      const n = countedDates(r.startDate, r.endDate, rules).filter((d) => d.startsWith(prefix)).length;
      if (r.status === 'APPROVED') used += n;
      else pending += n;
    }
    const allowance = rules.allowances[type];
    return { type, allowance, used, pending, left: allowance == null ? null : allowance - used - pending };
  });
}

// ---------- warnings ----------
export type LeaveWarningCode = 'OVER_ALLOWANCE' | 'SHORT_NOTICE' | 'BLACKOUT';
export interface LeaveWarning {
  code: LeaveWarningCode;
  message: string;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const fmtDate = (d: string) =>
  new Date(toDay(d) * 86_400_000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * What a request breaks, if anything. `others` is all the worker's time off; the request
 * itself (same id) is left out so a pending request isn't counted twice. `today` is the
 * business-local date. `who` words the messages: "you" for the worker, a name for admins.
 */
export function checkTimeOff(
  rules: TimeOffRules,
  request: { id?: string; type: string; startDate: string; endDate: string },
  others: LeaveRecord[],
  today: string,
  who: { you: boolean; name?: string } = { you: true },
): LeaveWarning[] {
  const type = (LEAVE_TYPES as readonly string[]).includes(request.type) ? (request.type as LeaveType) : 'OTHER';
  const label = LEAVE_LABEL[type].toLowerCase();
  const subject = who.you ? 'You' : who.name ?? 'They';
  const have = who.you ? 'have' : 'has';
  const warnings: LeaveWarning[] = [];

  const allowance = rules.allowances[type];
  if (allowance != null) {
    const rest = others.filter((o) => o.id == null || o.id !== request.id);
    const mine = countedDates(request.startDate, request.endDate, rules);
    for (const year of [...new Set(mine.map((d) => Number(d.slice(0, 4))))]) {
      const b = leaveBalances(rules, rest, year).find((x) => x.type === type)!;
      const asked = mine.filter((d) => d.startsWith(`${year}-`)).length;
      const left = Math.max(0, allowance - b.used - b.pending);
      if (asked > left) {
        warnings.push({
          code: 'OVER_ALLOWANCE',
          message: `${subject} ${have} ${plural(left, `${label} day`)} left for ${year} and this asks for ${asked}.`,
        });
      }
    }
  }

  if (!UNPLANNED.includes(type)) {
    const notice = rules.noticeDays[type];
    const ahead = daysBetween(today, request.startDate);
    if (notice > 0 && ahead < notice && ahead >= 0) {
      warnings.push({
        code: 'SHORT_NOTICE',
        message: `${LEAVE_LABEL[type]} needs ${plural(notice, 'day')}’ notice; this starts in ${plural(ahead, 'day')}.`,
      });
    }
    for (const b of rules.blackouts) {
      if (b.start <= request.endDate && b.end >= request.startDate) {
        const range = b.start === b.end ? fmtDate(b.start) : `${fmtDate(b.start)} to ${fmtDate(b.end)}`;
        warnings.push({ code: 'BLACKOUT', message: `It overlaps ${b.label || 'a no-time-off period'} (${range}).` });
      }
    }
  }
  return warnings;
}
